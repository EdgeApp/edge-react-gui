// The one path that money takes out of a wallet, whatever asked for it:
//
//   queue -> build -> price -> reserve -> sign -> intent -> broadcast -> sent
//   -> save -> saved
//
//   - The intent is on disk before the broadcast, which is the only call that
//     moves money. Until a payment is known to be sent and saved, its source is
//     on hold and no other payment leaves it, so none is ever made twice.
//   - The engine's view of a wallet lags the chain, and so do the sequence, the
//     nonce or the block a plugin signs with. Nothing is broadcast until each
//     of them is seen to be current: `makeCurrent` for balances, `NotYet` for
//     the rest.

import { randomUUID } from 'node:crypto'

import type { Budget, Reservation } from './budget'
import type { ChainConfig } from './config'
import {
  type Clock,
  type EngineClient,
  EngineRefused,
  type EngineTx,
  EngineUnavailable,
  type EngineWallet,
  sleep,
  type SpendInfo,
  type StagedTx,
  type WalletSummary
} from './engineClient'
import {
  COUNTING_PLUGINS,
  type IntentLine,
  type IntentState,
  type Ledger,
  sameAddress,
  sameTxid
} from './ledger'
import { asNativeAmount, feeMicros } from './money'
import { multiplierOf, NoPrice, type Prices } from './prices'
import {
  type Payment,
  type PaymentBody,
  paymentOf,
  replayPayment,
  type Requests
} from './requests'
import { COIN_PLUGINS, signedCoins, signedNumber } from './signedWith'
import type { Stopping } from './stopping'

const SECONDS = 1000
const MINUTES = 60 * SECONDS

/** Between two looks at a wallet that is not ready. */
const POLL_MS = 5 * SECONDS
/** The most it takes to make a view current. */
const VIEW_MS = 3 * MINUTES
/** No try of a turn starts later than this into it, but the first. */
const TRIES_MS = 3 * MINUTES
const QUEUE_MS = 5 * MINUTES

const BROADCAST_TRIES = 3
const BROADCAST_PAUSE_MS = 10 * SECONDS
const BROADCAST_TRY_MS = 60 * SECONDS
/** All the tries together, inside the five minutes a handle lives. */
const BROADCAST_MS = 4 * MINUTES

/** How long a number past the next one must stay the same to be believed. */
const JUMP_MS = 1 * MINUTES
/** A send signed on a lane's phone can still land this long after. */
const QUIET_MS = 2 * MINUTES
/** A payment sent this lately must be confirmed before a view is current. */
const RECENT_MS = 10 * MINUTES
/** A transaction's own date can be before its intent. */
const EARLIER_MS = 180 * MINUTES

/**
 * Plugins that sign with a block they poll apart from everything else, and go
 * on showing the last height after they forgot it. Only a rise is a new read.
 */
const BLOCK_PLUGINS = new Set(['cardano', 'ripple', 'tron'])

/** Plugins that learn a txid only at the broadcast. */
const LATE_TXID_PLUGINS = new Set([
  'algorand',
  'cardano',
  'cosmoshub',
  'osmosis',
  'solana',
  'stellar',
  'thorchainrune',
  'tron'
])

/**
 * Plugins whose payments have no sequence and no fresh block of their own, so
 * two equal ones made together would be one transaction. A memo parts them.
 */
const MEMO_PLUGINS = new Set(['algorand'])

/** The errors by which a plugin says that it has not read the chain yet. */
const UNREAD: Record<string, (message: string) => boolean> = {
  algorand: message =>
    /The object contains empty or 0 values\b.*: lv$/.test(message),
  cardano: message => message === 'No network params',
  cosmoshub: message => message.includes('account sequence mismatch'),
  osmosis: message => message.includes('account sequence mismatch')
}

/** The broadcast's handle is no more: no other try can send the same bytes. */
const HANDLE_GONE = new Set([
  'OBJECT_EXPIRED',
  'OBJECT_NOT_FOUND',
  'OBJECT_SESSION_MISMATCH'
])

export type SpendRefusal =
  /** Waited too long in the queue, or came out as another payment's bytes. */
  | 'busy'
  /** A wallet's whole balance was asked for, and it has none to send. */
  | 'nothing to send'
  /** It was broadcast, and its end is not known. */
  | 'unresolved'
  /** An earlier payment out of the source is not closed. */
  | 'wallet on hold'
  /** The engine has not read the chain, or not lately enough. */
  | 'wallets loading'

/** A spend that was not made or, when `unresolved`, may have been. */
export class SpendRefused extends Error {
  constructor(
    readonly code: SpendRefusal,
    message: string,
    /** The spend's own intent, when it is `unresolved`. */
    readonly intentId?: string
  ) {
    super(message)
  }
}

/** The codes of a balance that cannot pay, the engine's and this file's. */
const CANNOT_PAY = new Set([
  'DUST_SPEND',
  'INSUFFICIENT_FUNDS',
  'nothing to send'
])

/** Whether a spend failed because its wallet's balance cannot pay for it. */
export const cannotPay = (error: unknown): boolean =>
  CANNOT_PAY.has(
    error instanceof EngineRefused
      ? error.engineCode
      : error instanceof SpendRefused
      ? error.code
      : ''
  )

/** What a spend is signed with may be old. The same spend is tried again. */
class NotYet extends Error {
  constructor(
    reason: string,
    /** The payments that may be the cause, when the wait never ends. */
    readonly suspects: (
      payments: readonly IntentState[]
    ) => IntentState[] = () => []
  ) {
    super(reason)
  }
}

type Run = IntentLine['run']

/** A payment from a chain's funding wallet. */
export interface PaymentOrder {
  purpose: 'fund' | 'topUp' | 'activation' | 'feeCoinTopUp'
  /** What it is for: it is made at most once for its key. */
  key: string
  leaseId: string | null
  chain: string
  currency: string
  address: string
  nativeAmount: string
  run: Run
}

/** All of one asset, from a spend or recovery wallet to the funding wallet. */
export interface HomeOrder {
  purpose: 'return' | 'recovery'
  leaseId: string | null
  chain: string
  currency: string
  tokenId: string | null
  walletId: string
  run: Run
}

/** All that a private key holds, to the funding wallet. */
export interface SweepOrder {
  chain: string
  currency: string
  privateKeys: string[]
  keyHash: string
  run: Run
}

interface Order {
  purpose: IntentLine['purpose']
  key: string | null
  leaseId: string | null
  chainName: string
  chain: ChainConfig
  currency: string
  tokenId: string | null
  /** The wallet the money leaves, or the swept key's hash. */
  source: string
  /** The wallet that builds it, and whose transactions show it. */
  walletId: string
  /** Left out for the funding wallet's own. */
  address?: string
  /** Left out for all there is. */
  nativeAmount?: string
  privateKeys?: string[]
  run: Run
}

/** A place in a funding wallet's queue. The first one has its turn. */
interface Place {
  order: Order
  start: () => void
}

/** What one turn remembers from try to try. */
interface Turn {
  order: Order
  /** Its intent is in the ledger, so it is finished even when all else stops. */
  entered?: true
  firstHeight?: number
  /** A number past the next one, and when it was first read. */
  jump?: { number: string; at: number }
  confirmedSends?: number
}

/** How far the sweeps of a key have come. */
export interface Sweeps {
  /** In a block. */
  landed: Payment[]
  /** In no block, and with nothing in one that spent the same coins. */
  waiting: Payment[]
}

/** One reading of a wallet's balances. */
interface View {
  addresses: ReadonlySet<string>
  /** The engine that made it. Another one starts with none. */
  engine: number
  /** When it was begun. */
  at: number
  settled: boolean
  current: boolean
}

/** One wait for a wallet's view. */
interface Reading {
  walletId: string
  /** The wallet was just made, so what it reads first is new. */
  isNew: boolean
  addresses?: ReadonlySet<string>
  view?: View
}

/** Several wallets whose views are made current in one wait. */
export interface ViewsOrder {
  walletIds: Iterable<string>
  /** Those just made. Their first view is new, so it is not read again. */
  made: ReadonlySet<string>
  limitMs: number
  /**
   * Told of each look at a wallet. Answers whether it changed what the wallet
   * has to read, which is then read again.
   */
  prepare: (wallet: WalletSummary) => Promise<boolean>
}

export class Spender {
  private readonly queues = new Map<string, Place[]>()
  private readonly views = new Map<string, View>()
  private readonly making = new Map<string, Promise<void>>()
  /** The intents whose turn is not over: the reconciler leaves them alone. */
  private readonly sending = new Set<string>()
  /** When a payment was last broadcast again, by its intent. */
  private readonly sentAgainAt = new Map<string, number>()
  private readonly waitingForEnd: Array<() => void> = []

  constructor(
    private readonly parts: {
      chains: Map<string, ChainConfig>
      engine: EngineClient
      ledger: Ledger
      budget: Budget
      prices: Prices
      requests: Requests
      clock: Clock
      stopping: Stopping
      log: (line: string) => void
    }
  ) {}

  /** Pays from a funding wallet, once for the order's key. */
  async pay(order: PaymentOrder): Promise<Payment> {
    const {
      key,
      chain: chainName,
      currency,
      address,
      nativeAmount,
      run
    } = order
    const chain = this.chainOf(chainName)
    const asset = chain.assets.get(currency)
    if (asset == null) throw new Error(`${chainName} has no such currency`)
    const body: PaymentBody = {
      chain: chainName,
      currency,
      address,
      nativeAmount
    }
    // Another run's recovery may ask for the same top-up again:
    if (order.purpose !== 'feeCoinTopUp') body.run = run
    return await this.parts.requests.once(key, body, {
      replay: () => replayPayment(this.parts.ledger.state, key, body),
      make: async () =>
        await this.takeTurn({
          ...order,
          chainName,
          chain,
          tokenId: asset.tokenId,
          source: chain.fundingWalletId,
          walletId: chain.fundingWalletId
        })
    })
  }

  /** Sends all of one asset home, once the wallet's view is current. */
  async sendHome(order: HomeOrder): Promise<Payment> {
    const chain = this.chainOf(order.chain)
    this.refuseHold(order.walletId)
    await this.makeCurrent(order.walletId)
    return await this.takeTurn({
      ...order,
      key: null,
      chainName: order.chain,
      chain,
      source: order.walletId
    })
  }

  /**
   * Sends all that a private key holds home. The hold is on the key, and does
   * not keep the open sweep itself from being broadcast again.
   */
  async sweep(order: SweepOrder): Promise<Payment> {
    const chain = this.chainOf(order.chain)
    return await this.takeTurn({
      ...order,
      purpose: 'recovery',
      key: null,
      leaseId: null,
      chainName: order.chain,
      chain,
      tokenId: null,
      source: order.keyHash,
      walletId: chain.fundingWalletId
    })
  }

  /**
   * Resolves when no payment that has an intent is under way. It comes after
   * the stop, which lets no other one have an intent.
   */
  async finish(): Promise<void> {
    if (this.sending.size === 0) return
    await new Promise<void>(resolve => {
      this.waitingForEnd.push(resolve)
    })
  }

  private chainOf(name: string): ChainConfig {
    const chain = this.parts.chains.get(name)
    if (chain == null) throw new Error('The pool has no such chain')
    return chain
  }

  private now(): number {
    return this.parts.clock.now().getTime()
  }

  private refuseHold(source: string): void {
    if (this.parts.ledger.state.holdOn(source) != null) {
      throw new SpendRefused(
        'wallet on hold',
        'An earlier payment out of the wallet is not closed'
      )
    }
  }

  // -------------------------------------------------------------------------
  // The queue

  /**
   * Waits for the funding wallet's queue and holds it for the whole turn. One
   * that waited too long leaves with nothing sent.
   */
  private async takeTurn(order: Order): Promise<Payment> {
    const { clock, stopping } = this.parts
    const { fundingWalletId } = order.chain
    const queue = this.queues.get(fundingWalletId) ?? []
    this.queues.set(fundingWalletId, queue)
    const place: Place = { order, start: () => {} }
    queue.push(place)
    const leave = (): void => {
      const at = queue.indexOf(place)
      if (at >= 0) queue.splice(at, 1)
    }
    if (queue.length > 1) {
      const turnCame = async (): Promise<void> => {
        await new Promise<void>((resolve, reject) => {
          const cancel = clock.after(QUEUE_MS, () => {
            leave()
            reject(new SpendRefused('busy', 'The wallet has too much to send'))
          })
          place.start = () => {
            cancel()
            resolve()
          }
        })
      }
      try {
        await stopping.whileRunning(turnCame)
      } catch (error) {
        leave()
        throw error
      }
    }
    try {
      return await this.turn(order)
    } finally {
      queue.shift()
      queue[0]?.start()
    }
  }

  private async turn(order: Order): Promise<Payment> {
    const { clock, stopping } = this.parts
    // A sweep may be the held payment itself, which only its bytes can tell:
    if (order.privateKeys == null) this.refuseHold(order.source)
    const turn: Turn = { order }
    // A sweep reads its key's coins afresh, so waiting would change nothing:
    const lastStart = this.now() + (order.privateKeys == null ? TRIES_MS : 0)
    for (;;) {
      try {
        const { line, objectId } = await stopping.whileRunning(
          async () => await this.enter(turn),
          () => turn.entered === true
        )
        return await this.send(line, objectId)
      } catch (error) {
        if (!(error instanceof NotYet)) throw error
        if (this.now() + POLL_MS > lastStart) {
          this.logWait(order, error)
          throw new SpendRefused('wallets loading', error.message)
        }
      }
      await stopping.whileRunning(async () => {
        await sleep(clock, POLL_MS)
      })
    }
  }

  private logWait(order: Order, wait: NotYet): void {
    const payments = this.parts.ledger.state
      .paymentsFrom(order.source)
      .filter(payment => !payment.void)
    const suspects = wait.suspects(payments).map(({ line }) => line.id)
    this.parts.log(
      `A ${order.purpose} on ${order.chainName} was not signed: ${wait.message}` +
        (suspects.length > 0
          ? `. The chain may have dropped ${suspects.join(', ')}`
          : '')
    )
  }

  // -------------------------------------------------------------------------
  // Up to the intent

  /**
   * One try: builds, prices, reserves and signs the spend, and enters its
   * intent. Whatever ends it before the intent gives the reservation back.
   */
  private async enter(
    turn: Turn
  ): Promise<{ line: IntentLine; objectId: string }> {
    const { order } = turn
    const { chain, chainName } = order
    const { pluginId, fundingWalletId } = chain
    const { engine, ledger, stopping } = this.parts

    const wallet = await engine.wallet(order.walletId)
    if (order.privateKeys == null) this.checkWallet(turn, wallet)
    const address =
      order.address ?? (await engine.addresses(fundingWalletId))[0]
    if (address == null) throw new NotYet('the wallet has no address yet')

    const id = randomUUID()
    const { staged, nativeAmount } = await this.build(order, address, id)
    const feeNative = feeOf(staged.transaction, order.tokenId)
    const micros = await this.price(pluginId, wallet, feeNative)
    const reservation = this.reserve(order, micros)
    try {
      const { transaction } = await engine.sign(staged.objectId)
      const signedWith = COUNTING_PLUGINS.has(pluginId)
        ? await this.checkNumber(turn, signedNumber(pluginId, transaction))
        : null

      // From here to the end of the intent's line nothing else can run:
      const txid =
        LATE_TXID_PLUGINS.has(pluginId) || transaction.txid === ''
          ? null
          : transaction.txid
      const owner =
        txid == null ? undefined : ledger.state.ownerOfTxid(pluginId, txid)
      if (owner != null) {
        // One that spends the same coins again is the very payment that the
        // chain dropped or never took: it is broadcast again, with no other
        // entry and no other fee. One with a key belongs to its own request.
        const line = ledger.state.intents.get(owner)?.line
        const spendsCoins =
          order.privateKeys != null || COIN_PLUGINS.has(pluginId)
        if (
          !spendsCoins ||
          order.key != null ||
          line?.source !== order.source
        ) {
          throw sameBytes()
        }
        stopping.check()
        turn.entered = true
        this.sending.add(line.id)
        this.dropViews(order.source, address)
        return { line, objectId: staged.objectId }
      }
      const coins =
        order.privateKeys == null
          ? null
          : this.checkSweep(order, transaction.signedTx)
      stopping.check()
      const line = reservation.enter({
        id,
        purpose: order.purpose,
        key: order.key,
        leaseId: order.leaseId,
        chain: chainName,
        pluginId,
        source: order.source,
        walletId: order.walletId,
        address,
        currency: order.currency,
        tokenId: order.tokenId,
        nativeAmount: nativeAmount ?? sweptAmount(transaction, feeNative),
        feeNative,
        run: order.run,
        txid,
        signedWith,
        coins
      })
      turn.entered = true
      this.sending.add(id)
      this.dropViews(order.source, address)
      return { line, objectId: staged.objectId }
    } finally {
      reservation.release()
    }
  }

  /** The coins of a sweep that no earlier one was. */
  private checkSweep(order: Order, signedTx: string): string[] {
    this.refuseHold(order.source)
    const coins = signedCoins(signedTx)
    if (coins == null) {
      throw new EngineUnavailable('The engine gave a sweep that cannot be read')
    }
    return coins
  }

  /** The wallet itself: its balances, and the block it signs with. */
  private checkWallet(turn: Turn, wallet: EngineWallet): void {
    const { chain, walletId } = turn.order
    if (walletId !== chain.fundingWalletId && !this.isCurrent(walletId)) {
      throw new SpendRefused(
        'wallets loading',
        "The wallet's balances are not current any more"
      )
    }
    if (wallet.syncStatus.totalRatio !== 1) {
      throw new NotYet('the wallet is not synced')
    }
    if (BLOCK_PLUGINS.has(chain.pluginId)) {
      turn.firstHeight ??= wallet.blockHeight
      if (wallet.blockHeight <= turn.firstHeight) {
        throw new NotYet('the wallet has read no new block')
      }
    }
  }

  private async build(
    order: Order,
    address: string,
    id: string
  ): Promise<{ staged: StagedTx; nativeAmount?: string }> {
    const { engine } = this.parts
    const { walletId, tokenId, privateKeys } = order
    const { pluginId } = order.chain
    try {
      if (privateKeys != null) {
        return { staged: await engine.sweep(walletId, privateKeys) }
      }
      const spendInfo = (nativeAmount?: string): SpendInfo => ({
        tokenId,
        spendTargets: [{ publicAddress: address, nativeAmount }],
        memos: MEMO_PLUGINS.has(pluginId)
          ? [{ type: 'text', value: id }]
          : undefined
      })
      const nativeAmount =
        order.nativeAmount ?? (await engine.maxSpendable(walletId, spendInfo()))
      if (nativeAmount === '0') {
        if (order.purpose === 'recovery') {
          await this.checkNothing(walletId, spendInfo('1'))
        }
        throw new SpendRefused('nothing to send', 'The wallet can send nothing')
      }
      const staged = await engine.makeSpend(walletId, spendInfo(nativeAmount))
      return { staged, nativeAmount }
    } catch (error) {
      if (!(error instanceof EngineRefused)) throw error
      const { engineCode, engineMessage } = error
      if (engineCode === 'PENDING_FUNDS') {
        throw new NotYet(
          "the wallet's last payment is not confirmed",
          payments => payments.slice(-1)
        )
      }
      if (
        engineCode === 'INTERNAL_ERROR' &&
        UNREAD[pluginId]?.(engineMessage)
      ) {
        throw new NotYet('the wallet has not read what it signs with')
      }
      throw error
    }
  }

  /**
   * Has the engine say why a wallet can send nothing. Where a plugin has no
   * maximum of its own, core tries amounts and takes any error for too much,
   * so its zero can also be a node that did not answer.
   */
  private async checkNothing(
    walletId: string,
    least: SpendInfo
  ): Promise<void> {
    try {
      await this.parts.engine.makeSpend(walletId, least)
    } catch (error) {
      if (cannotPay(error)) return
      throw error
    }
    throw new NotYet('the wallet can send more than it says')
  }

  private async price(
    pluginId: string,
    wallet: EngineWallet,
    nativeAmount: string
  ): Promise<number> {
    const rate = await this.parts.prices.rate({ pluginId, tokenId: null })
    const multiplier = multiplierOf(wallet)
    try {
      if (multiplier != null) {
        return feeMicros({ nativeAmount, multiplier, rate })
      }
    } catch {}
    throw new NoPrice(`The fee on ${pluginId} cannot be priced`)
  }

  private reserve(order: Order, micros: number): Reservation {
    const { purpose, currency } = order
    const limit =
      purpose === 'fund' || purpose === 'topUp'
        ? order.chain.assets.get(currency)?.dailyFunds
        : undefined
    return this.parts.budget.reserve({
      feeMicros: micros,
      capped: purpose !== 'return' && purpose !== 'recovery',
      ration: limit == null ? undefined : { currency, limit }
    })
  }

  /**
   * Checks that the number a payment was signed with is the wallet's next one,
   * as the ledger's last payment and the wallet's own history tell it.
   */
  private async checkNumber(
    turn: Turn,
    number: string | undefined
  ): Promise<string> {
    const { source, walletId } = turn.order
    const jump = turn.jump
    turn.jump = undefined
    if (number == null) {
      throw new NotYet('the number it was signed with cannot be read')
    }
    const last = this.parts.ledger.state
      .paymentsFrom(source)
      .filter(payment => !payment.void)
      .pop()?.line.signedWith

    if (last == null) {
      turn.confirmedSends ??= await this.countSends(walletId)
      if (BigInt(number) < BigInt(turn.confirmedSends)) {
        throw new NotYet('its number is below the count of its payments')
      }
      return number
    }

    const ahead = BigInt(number) - BigInt(last)
    if (ahead < BigInt(1)) {
      // An old read, or the chain dropped the payment that has this number:
      throw new NotYet('its number is one that a payment has', payments =>
        payments.filter(
          ({ line }) =>
            line.signedWith != null && BigInt(line.signedWith) >= BigInt(number)
        )
      )
    }
    if (ahead > BigInt(1)) {
      // Somebody else spent from the wallet, or one payment is counted twice:
      const at = jump?.number === number ? jump.at : this.now()
      turn.jump = { number, at }
      if (this.now() - at < JUMP_MS) {
        throw new NotYet('its number is past the next one')
      }
    }
    return number
  }

  /** A wallet's own confirmed sends, each of which used up a number. */
  private async countSends(walletId: string): Promise<number> {
    const read = await this.parts.engine.transactions({
      walletId,
      tokenId: null
    })
    return new Set(
      read.filter(tx => tx.isSend && tx.blockHeight > 0).map(tx => tx.txid)
    ).size
  }

  // -------------------------------------------------------------------------
  // From the intent on

  /** Broadcasts a payment that has its intent, and closes the intent. */
  private async send(line: IntentLine, objectId: string): Promise<Payment> {
    const { engine, ledger, log } = this.parts
    const { id, pluginId } = line
    // Both are there already for a payment that is broadcast again:
    const { sentTxid, saved } = ledger.state.intents.get(id) ?? {}
    if (sentTxid != null) this.sentAgainAt.set(id, this.now())
    try {
      const txid = await this.broadcast(line, objectId)
      if (txid == null) {
        // As when a node has it already. What became of it, the chain shows:
        if (sentTxid != null) return paymentOf(line, sentTxid)
        if (await this.isShown(line)) return this.close(line, line.txid)
        throw new Error('no try was answered')
      }
      const owner = ledger.state.ownerOfTxid(pluginId, txid)
      if (owner != null && owner !== id) {
        ledger.append({ kind: 'void', intent: id, reason: 'repeated txid' })
        throw sameBytes()
      }
      if (sentTxid == null) ledger.append({ kind: 'sent', intent: id, txid })
      if (saved === true) return paymentOf(line, txid)

      // The money moved, so nothing after this can fail the payment:
      try {
        if (!(await engine.save(objectId))) throw new Error('it was refused')
        ledger.append({ kind: 'saved', intent: id })
      } catch (error) {
        log(`Payment ${id} was sent and not saved: ${messageOf(error)}`)
      }
      return paymentOf(line, txid)
    } catch (error) {
      if (error instanceof SpendRefused) throw error
      log(`Payment ${id} is unresolved: ${messageOf(error)}`)
      throw new SpendRefused(
        'unresolved',
        'The payment was broadcast, and it is not known whether it was sent',
        id
      )
    } finally {
      this.sending.delete(id)
      if (this.sending.size === 0) {
        for (const end of this.waitingForEnd.splice(0)) end()
      }
    }
  }

  /** The txid, or undefined when no try was answered. */
  private async broadcast(
    line: IntentLine,
    objectId: string
  ): Promise<string | undefined> {
    const until = this.now() + BROADCAST_MS
    let tries = 0
    for (;;) {
      try {
        const { transaction } = await this.parts.engine.broadcast(
          objectId,
          Math.min(BROADCAST_TRY_MS, until - this.now())
        )
        return transaction.txid === ''
          ? line.txid ?? undefined
          : transaction.txid
      } catch (error) {
        if (error instanceof EngineUnavailable && error.sessionGone) return
        const engineCode =
          error instanceof EngineRefused ? error.engineCode : undefined
        if (engineCode != null && HANDLE_GONE.has(engineCode)) return
        // An earlier try that still runs in the engine is no try of its own:
        if (engineCode !== 'OBJECT_IN_USE') tries += 1
      }
      if (
        tries === BROADCAST_TRIES ||
        this.now() + BROADCAST_PAUSE_MS >= until
      ) {
        return
      }
      await sleep(this.parts.clock, BROADCAST_PAUSE_MS)
    }
  }

  private async isShown(line: IntentLine): Promise<boolean> {
    if (line.txid == null) return false
    const shown = await this.findTxs(line.walletId, line.tokenId, [
      { txid: line.txid, at: line.at }
    ])
    return shown.size > 0
  }

  /** Enters that a wallet shows a payment: it is sent, and saved. */
  private close(line: IntentLine, txid: string | null): Payment {
    const { ledger } = this.parts
    const known = ledger.state.intents.get(line.id)?.sentTxid ?? txid
    if (known == null) throw new Error('The payment has no txid')
    if (ledger.state.intents.get(line.id)?.sentTxid == null) {
      ledger.append({ kind: 'sent', intent: line.id, txid: known })
    }
    ledger.append({ kind: 'saved', intent: line.id })
    return paymentOf(line, known)
  }

  /**
   * Looks for payments in a wallet's transactions of one asset, with one paged
   * read. Answers those it finds by `sameTxid`.
   */
  private async findTxs(
    walletId: string,
    tokenId: string | null,
    payments: Array<{ txid: string; at: string }>
  ): Promise<Map<string, EngineTx>> {
    const wanted = new Set(payments.map(({ txid }) => sameTxid(txid)))
    const oldest = Math.min(...payments.map(({ at }) => Date.parse(at)))
    const pick = (read: readonly EngineTx[]): Map<string, EngineTx> =>
      new Map(
        read
          .map((tx): [string, EngineTx] => [sameTxid(tx.txid), tx])
          .filter(([txid]) => wanted.has(txid))
      )
    return pick(
      await this.parts.engine.transactions({
        walletId,
        tokenId,
        since: new Date(oldest - EARLIER_MS),
        enough: read => pick(read).size === wanted.size
      })
    )
  }

  /**
   * Closes every open intent whose transaction its wallet shows. It makes one
   * read for each wallet and asset, all at the same time, and none when there
   * is nothing to look for. It never broadcasts: an intent with no txid, or
   * one that no wallet shows, waits for a person.
   */
  async reconcile(): Promise<void> {
    const { ledger, log } = this.parts
    const reads = new Map<string, Array<{ line: IntentLine; txid: string }>>()
    for (const { line, sentTxid } of ledger.state.open.values()) {
      const txid = sentTxid ?? line.txid
      if (txid == null || this.sending.has(line.id)) continue
      const asset = JSON.stringify([line.walletId, line.tokenId])
      reads.set(asset, [...(reads.get(asset) ?? []), { line, txid }])
    }
    await Promise.all(
      [...reads.values()].map(async intents => {
        const { walletId, tokenId, chain } = intents[0].line
        try {
          const found = await this.findTxs(
            walletId,
            tokenId,
            intents.map(({ line, txid }) => ({ txid, at: line.at }))
          )
          for (const { line, txid } of intents) {
            if (found.has(sameTxid(txid))) this.close(line, txid)
          }
        } catch (error) {
          log(`Open payments on ${chain} were not read: ${messageOf(error)}`)
        }
      })
    )
  }

  /**
   * Comes before a wallet is archived for being empty. Cardano's plugin does
   * not show a coin that a dropped payment spent, until the engine restarts.
   * So the last payment out of the wallet must be in a block.
   */
  async checkLanded(walletId: string): Promise<void> {
    const { ledger, stopping } = this.parts
    const last = ledger.state
      .paymentsFrom(walletId)
      .filter(payment => !payment.void)
      .pop()
    if (last == null) return
    const { line, sentTxid: txid } = last
    if (txid != null) {
      const shown = await stopping.whileRunning(
        async () =>
          await this.findTxs(walletId, line.tokenId, [{ txid, at: line.at }])
      )
      if ((shown.get(sameTxid(txid))?.blockHeight ?? 0) > 0) return
    }
    throw new SpendRefused(
      'wallets loading',
      `Its last payment is in no block. The chain may have dropped ${line.id}`
    )
  }

  /**
   * Looks in the funding wallet for every sweep of a key. One that shares a
   * coin with a sweep that landed can never land itself: it is not waited
   * for, and an open one is closed as never sent. One that a person closed as
   * never sent can still be taken by the chain. It counts until a later sweep
   * spends its coins, and also after that when the wallet shows it.
   */
  async lookAtSweeps(keyHash: string): Promise<Sweeps> {
    const { ledger, stopping } = this.parts
    const byTxid = new Map<
      string,
      { payment: IntentState; line: IntentLine; txid: string }
    >()
    for (const payment of ledger.state.paymentsFrom(keyHash)) {
      const { line, sentTxid } = payment
      const txid = sentTxid ?? line.txid
      // The last entry of one that was void and is sent again is the live one:
      if (txid != null) byTxid.set(sameTxid(txid), { payment, line, txid })
    }
    const known = [...byTxid.values()]
    const heights = new Map<string, number>()
    for (const walletId of new Set(known.map(({ line }) => line.walletId))) {
      const shown = await stopping.whileRunning(
        async () =>
          await this.findTxs(
            walletId,
            null,
            known
              .filter(({ line }) => line.walletId === walletId)
              .map(({ line, txid }) => ({ txid, at: line.at }))
          )
      )
      for (const [txid, tx] of shown) heights.set(txid, tx.blockHeight)
    }

    const live = new Set(
      known.flatMap(({ payment, line }) =>
        payment.void ? [] : line.coins ?? []
      )
    )
    const sweeps = known.filter(
      ({ payment, line, txid }) =>
        !payment.void ||
        heights.has(sameTxid(txid)) ||
        line.coins?.some(coin => live.has(coin)) !== true
    )
    const spent = new Set<string>()
    const landed = sweeps.filter(({ line, txid }) => {
      if ((heights.get(sameTxid(txid)) ?? 0) <= 0) return false
      for (const coin of line.coins ?? []) spent.add(coin)
      return true
    })
    const waiting = sweeps.filter(sweep => !landed.includes(sweep))
    for (const { payment, line, txid } of sweeps) {
      if (payment.saved || payment.void) continue
      if (heights.has(sameTxid(txid))) this.close(line, txid)
    }
    const isBeaten = ({ line }: (typeof sweeps)[number]): boolean =>
      line.coins?.some(coin => spent.has(coin)) === true
    for (const { payment, line } of waiting.filter(isBeaten)) {
      if (payment.saved || payment.void) continue
      ledger.append({ kind: 'void', intent: line.id, reason: 'coins spent' })
    }
    const paymentsOf = (some: typeof sweeps): Payment[] =>
      some.map(({ line, txid }) => paymentOf(line, txid))
    return {
      landed: paymentsOf(landed),
      waiting: paymentsOf(waiting.filter(sweep => !isBeaten(sweep)))
    }
  }

  // -------------------------------------------------------------------------
  // A current view

  /**
   * Has a spend or recovery wallet's balances read again, after every payment
   * out of it and to it is confirmed. Every max-spend, and every decision that
   * a wallet is empty, comes after this. The view stays current until the
   * next payment, or until the engine or the service restarts. One begun
   * before `since` is not good enough.
   */
  async makeCurrent(walletId: string, since = 0): Promise<void> {
    this.parts.stopping.check()
    let making = this.making.get(walletId)
    if (making == null) {
      making = this.readAgain(walletId, since).finally(() => {
        this.making.delete(walletId)
      })
      this.making.set(walletId, making)
    }
    const reading = making
    await this.parts.stopping.whileRunning(async () => {
      await reading
    })
  }

  /**
   * The same for several wallets, with one look at all of them every five
   * seconds. It is over when every view is current, or at the limit: ask
   * `isCurrent` which ones are.
   */
  async makeAllCurrent(order: ViewsOrder): Promise<void> {
    const { clock, stopping } = this.parts
    const limit = { passed: false }
    await stopping.whileRunning(async () => {
      await new Promise<void>((resolve, reject) => {
        const cancel = clock.after(order.limitMs, () => {
          limit.passed = true
          resolve()
        })
        this.pollViews(order, limit).then(resolve, reject).finally(cancel)
      })
    })
  }

  /** Whether what the wallet shows is still what `makeCurrent` made it read. */
  isCurrent(walletId: string): boolean {
    const view = this.views.get(walletId)
    return view?.current === true && view.engine === this.parts.engine.restarts
  }

  /** A payment leaves a wallet or goes to an address: both views are old. */
  private dropViews(source: string, address: string): void {
    for (const [walletId, view] of this.views) {
      if (walletId === source || view.addresses.has(sameAddress(address))) {
        this.views.delete(walletId)
      }
    }
  }

  private async readAgain(walletId: string, since: number): Promise<void> {
    const { clock, engine, ledger } = this.parts
    // A lane can spend from a wallet it holds, and for a while after:
    const lease = ledger.state.leaseOf(walletId)
    const quietAt =
      lease == null
        ? since
        : lease.returningAt == null
        ? Infinity
        : Math.max(since, Date.parse(lease.returningAt) + QUIET_MS)
    if (quietAt !== Infinity && quietAt > this.now()) {
      await sleep(clock, quietAt - this.now())
    }
    if ((this.views.get(walletId)?.at ?? -1) >= quietAt) {
      const { syncStatus } = await engine.wallet(walletId)
      if (syncStatus.totalRatio === 1 && this.isCurrent(walletId)) return
    }

    // The limit is on all of it, a call that hangs included:
    const limit = { passed: false }
    await new Promise<void>((resolve, reject) => {
      const cancel = clock.after(VIEW_MS, () => {
        limit.passed = true
        reject(
          new SpendRefused(
            'wallets loading',
            'The wallet did not read the chain in time'
          )
        )
      })
      this.pollView(walletId, limit).then(resolve, reject).finally(cancel)
    })
  }

  private async pollView(
    walletId: string,
    limit: { passed: boolean }
  ): Promise<void> {
    const { clock, engine } = this.parts
    const reading: Reading = { walletId, isNew: false }
    while (!limit.passed) {
      await this.settle(reading, limit)
      if (this.isSettledIn(reading)) {
        const { syncStatus } = await engine.wallet(walletId)
        if (this.finishView(reading, syncStatus.totalRatio)) return
      }
      await sleep(clock, POLL_MS)
    }
  }

  private async pollViews(
    { walletIds, made, prepare }: ViewsOrder,
    limit: { passed: boolean }
  ): Promise<void> {
    const { clock, engine, stopping } = this.parts
    const readings = new Set<Reading>()
    for (const walletId of walletIds) {
      readings.add({ walletId, isNew: made.has(walletId) })
    }
    while (readings.size > 0 && !limit.passed && !stopping.begun) {
      // One that fails is tried again until the limit, and holds up no other:
      const each = async (
        work: (reading: Reading) => Promise<void>
      ): Promise<void> => {
        await Promise.all(
          [...readings].map(async reading => {
            await work(reading).catch(() => {})
          })
        )
      }
      await each(async reading => {
        await this.settle(reading, limit)
      })
      // A look counts only for the wallets that were read again before it:
      const settled = new Set([...readings].filter(r => this.isSettledIn(r)))
      const list = await engine.currencyWallets().catch(() => undefined)
      const wallets = new Map(
        list?.currencyWallets.map(wallet => [wallet.walletId, wallet])
      )
      await each(async reading => {
        const wallet = wallets.get(reading.walletId)
        if (wallet == null) return
        if (await prepare(wallet)) {
          reading.view = undefined
          reading.isNew = false
        } else if (
          settled.has(reading) &&
          this.finishView(reading, wallet.syncStatus.totalRatio)
        ) {
          readings.delete(reading)
        }
      })
      if (readings.size > 0) await sleep(clock, POLL_MS)
    }
  }

  /** Whether nothing happened to a view since it was begun. */
  private isWhole({ walletId, view }: Reading): boolean {
    return (
      view != null &&
      this.views.get(walletId) === view &&
      view.engine === this.parts.engine.restarts
    )
  }

  private isSettledIn(reading: Reading): boolean {
    return this.isWhole(reading) && reading.view?.settled === true
  }

  /**
   * Begins a view, or begins it again, and has the wallet read the chain once
   * every payment out of it and to it is confirmed.
   */
  private async settle(
    reading: Reading,
    limit: { passed: boolean }
  ): Promise<void> {
    const { engine } = this.parts
    const { walletId } = reading
    reading.addresses ??= new Set(
      (await engine.addresses(walletId)).map(sameAddress)
    )
    const { addresses } = reading
    if (reading.view == null || !this.isWhole(reading)) {
      reading.view = {
        addresses,
        engine: engine.restarts,
        at: this.now(),
        settled: false,
        current: false
      }
      // Entered first, so that a payment made meanwhile drops it:
      this.views.set(walletId, reading.view)
    }
    const { view } = reading
    if (view.settled || !(await this.isSettled(walletId, addresses))) return
    if (limit.passed) return
    if (!reading.isNew) await engine.resync(walletId)
    reading.isNew = false
    view.settled = true
  }

  /** Makes a settled view current, if the wallet has read all of the chain. */
  private finishView(reading: Reading, totalRatio: number): boolean {
    const { addresses, view } = reading
    if (
      totalRatio !== 1 ||
      view == null ||
      addresses == null ||
      !this.isWhole(reading) ||
      this.isAwaited(addresses)
    ) {
      return false
    }
    view.current = true
    return true
  }

  /** Whether a payment to one of these addresses has yet to be made. */
  private isAwaited(addresses: ReadonlySet<string>): boolean {
    return [...this.queues.values()].some(queue =>
      queue.some(
        ({ order }) =>
          order.address != null && addresses.has(sameAddress(order.address))
      )
    )
  }

  /** The payments out of a wallet or to its addresses, but void ones. */
  private paymentsOf(
    walletId: string,
    addresses: ReadonlySet<string>
  ): IntentState[] {
    const { state } = this.parts.ledger
    return [
      ...state.paymentsFrom(walletId),
      ...[...addresses].flatMap(address => state.paymentsTo(address))
    ].filter(payment => !payment.void)
  }

  /** Whether no payment out of a wallet or to it is queued or open. */
  isClosed(walletId: string, addresses: ReadonlySet<string>): boolean {
    return (
      !this.isAwaited(addresses) &&
      this.paymentsOf(walletId, addresses).every(({ saved }) => saved)
    )
  }

  /**
   * Whether every payment out of a wallet and to it is closed, and the wallet
   * shows each one sent lately as confirmed.
   */
  private async isSettled(
    walletId: string,
    addresses: ReadonlySet<string>
  ): Promise<boolean> {
    if (!this.isClosed(walletId, addresses)) return false
    const recent = new Map<string | null, Array<{ txid: string; at: string }>>()
    for (const payment of this.paymentsOf(walletId, addresses)) {
      const { line, sentTxid, sentAt } = payment
      if (sentTxid == null || sentAt == null) return false
      const lastSentAt = this.sentAgainAt.get(line.id) ?? Date.parse(sentAt)
      if (this.now() - lastSentAt > RECENT_MS) continue
      recent.set(line.tokenId, [
        ...(recent.get(line.tokenId) ?? []),
        { txid: sentTxid, at: line.at }
      ])
    }
    for (const [tokenId, sent] of recent) {
      const shown = await this.findTxs(walletId, tokenId, sent)
      for (const { txid } of sent) {
        const tx = shown.get(sameTxid(txid))
        if (tx == null || tx.blockHeight <= 0) return false
      }
    }
    return true
  }
}

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'unknown'

const sameBytes = (): SpendRefused =>
  new SpendRefused(
    'busy',
    'The payment came out as the same transaction as another one'
  )

/** A transaction's whole fee, in the chain's fee coin. */
function feeOf(
  transaction: StagedTx['transaction'],
  tokenId: string | null
): string {
  const { networkFees, networkFee, parentNetworkFee } = transaction
  const fees = [...networkFees]
  if (fees.length === 0) {
    if (networkFee != null) fees.push({ tokenId, nativeAmount: networkFee })
    if (parentNetworkFee != null) {
      fees.push({ tokenId: null, nativeAmount: parentNetworkFee })
    }
  }
  try {
    const inCoin = fees.filter(fee => fee.tokenId == null)
    const inToken = fees.filter(fee => fee.tokenId != null)
    if (inCoin.length > 0 && inToken.every(fee => fee.nativeAmount === '0')) {
      return inCoin
        .reduce(
          (sum, fee) => sum + BigInt(asNativeAmount(fee.nativeAmount)),
          BigInt(0)
        )
        .toString()
    }
  } catch {}
  throw new EngineUnavailable('The engine gave no fee that can be counted')
}

/** What a sweep brings in: its whole amount, less the fee. */
function sweptAmount(
  transaction: StagedTx['transaction'],
  feeNative: string
): string {
  const whole = asNativeAmount(transaction.nativeAmount.replace(/^-/, ''))
  return (BigInt(whole) - BigInt(feeNative)).toString()
}
