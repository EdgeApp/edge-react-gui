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
  ENGINE_ROUTES,
  type EngineClient,
  EngineLate,
  EngineRefused,
  type EngineTx,
  EngineUnavailable,
  type EngineWallet,
  sleep,
  type SpendInfo,
  type StagedTx,
  type WalletSummary
} from './engineClient'
import { OwnError, wordsOf } from './errors'
import {
  type IntentLine,
  type IntentState,
  type Ledger,
  sameAddress,
  sameTxid
} from './ledger'
import { asNativeAmount, feeMicros } from './money'
import { leastOutput, leastPaid, rulesOf, signedNumber } from './plugins'
import { multiplierOf, NoPrice, type Prices } from './prices'
import {
  type Payment,
  type PaymentBody,
  paymentOf,
  replayPayment,
  type Requests
} from './requests'
import { signedCoins, signedOutputs } from './signedWith'
import type { Stopping } from './stopping'

const SECONDS = 1000
const MINUTES = 60 * SECONDS

/** Between two looks at a wallet that is not ready. */
const POLL_MS = 5 * SECONDS
/** The longest wait for a view to be current. */
const VIEW_MS = 3 * MINUTES
/** How long a wallet has to read the chain, also when nobody waits any more. */
export const READ_MS = 45 * MINUTES
/** After a resync that failed, since it may be under way all the same. */
const RESYNC_AGAIN_MS = 5 * MINUTES
/**
 * How old a view can be that was read to its end after everybody had stopped
 * waiting, for the next one to ask for it. It covers a slow read and the hour
 * between two looks of the upkeep at a spend wallet.
 */
const KEPT_MS = 2 * READ_MS
/** No try of a turn starts later than this into it, but the first. */
const TRIES_MS = 3 * MINUTES
const QUEUE_MS = 5 * MINUTES

const BROADCAST_TRIES = 3
const BROADCAST_PAUSE_MS = 10 * SECONDS
/** All the tries together, inside the five minutes a handle lives. */
const BROADCAST_MS = 4 * MINUTES

/** How long a number past the next one must stay the same to be believed. */
const JUMP_MS = 1 * MINUTES
/** A send signed on a lane's phone can still land this long after. */
const QUIET_MS = 2 * MINUTES
/** A payment sent this lately must be confirmed before a view is current. */
const RECENT_MS = 10 * MINUTES
/** After this long no chain still takes a payment that it did not take. */
const LANDS_MS = 14 * 24 * 60 * MINUTES
/** After this long a payment home has its wallet read again no more. */
const HOME_MS = 24 * 60 * MINUTES
/**
 * Between two resyncs of a funding wallet, also when the first one failed. A
 * wallet whose reading stands still for so long is read again too. The time
 * doubles while that does not help, so that a long history can be read.
 */
const REFRESH_MS = 60 * MINUTES
const REFRESH_MOST_MS = 16 * REFRESH_MS
/**
 * How long no other payment may spend the coins of one that was sent, once the
 * wallet has offered such coins. One that read the chain again does that when its
 * server does not know the payment, and other nodes still may. One that is in no
 * block after that day may be pushed out: then its money stays in the wallet.
 */
const COINS_MS = 24 * 60 * MINUTES
/** A transaction's own date can be before its intent. */
const EARLIER_MS = 180 * MINUTES

/** How near `largestOf` comes to the most a wallet can send, native. */
const NEAR = BigInt(1000)

/** The broadcast's handle is no more: no other try can send the same bytes. */
const HANDLE_GONE = new Set([
  'OBJECT_EXPIRED',
  'OBJECT_NOT_FOUND',
  'OBJECT_SESSION_MISMATCH'
])

export type SpendRefusedCode =
  /** The funding wallet holds too little. */
  | 'blocked: pool funds'
  /**
   * It spends the same coins as another payment and is the same transaction, or
   * it leaves change that no node takes. Another amount may not.
   */
  | 'blocked: payment amount'
  /**
   * Waited too long in the queue, or was the same transaction as another one
   * on a chain where a repeat is not.
   */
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
export class SpendRefused extends OwnError {
  constructor(
    readonly code: SpendRefusedCode,
    message: string,
    /** The spend's own intent, when it is `unresolved`. */
    readonly intentId?: string,
    /** What was sent, when only its entry in the ledger failed. */
    readonly sent?: Payment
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

const engineCodeOf = (error: unknown): string =>
  error instanceof EngineRefused ? error.engineCode : ''

/** Whether a spend failed because its wallet's balance cannot pay for it. */
export const cannotPay = (error: unknown): boolean =>
  CANNOT_PAY.has(
    error instanceof SpendRefused ? error.code : engineCodeOf(error)
  )

/**
 * Whether it says that its wallet holds nothing to send. A coin whose maximum
 * the engine named and then refused is no such thing.
 */
export const hasNothing = (error: unknown): boolean =>
  error instanceof SpendRefused && error.code === 'nothing to send'

/** Whether a chain said that the receiver does not accept a token. */
export const isNotAccepted = (pluginId: string, error: unknown): boolean =>
  error instanceof EngineRefused &&
  rulesOf(pluginId).isNotAccepted?.(error.engineMessage) === true

/** What a spend is signed with may be old. The same spend is tried again. */
class NotYet extends OwnError {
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
  /** Left out where it pays nothing. */
  order?: Order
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

/** What another build of the same payment is told. */
interface Rebuild {
  nativeAmount?: string
  /** The fee for each byte, with which the change goes into the fee. */
  feeRate: string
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
  /** The engine that made it. Another one starts with none. */
  engine: number
  /** When it was begun. */
  at: number
  /** Every payment was confirmed, and the wallet was then told to read. */
  settled: boolean
  /** How many addresses it had by then. */
  addressCount: number
  /** The tokens that it had by then. It shows no other one's balance. */
  tokens: string
  current: boolean
  /**
   * When its reading ended: the last moment at which the wallet was not known
   * to have read all of the chain. An answer can come long after the engine's
   * nodes went away, so its own time would make the view look newer than it is.
   * Not known for a new wallet that the first look finds read.
   */
  endedAt?: number
  /** It became current with nobody waiting, and nobody was given it since. */
  kept: boolean
  /** No resync before this, when the last one failed. */
  resyncAt: number
}

/** How far a funding wallet had read, and since when it says so. */
interface Look {
  firstAt: number
  height: number
  heightAt: number
  ratio: number
  ratioAt: number
  /** The late payments home that it showed in a block, or was read again for. */
  done: ReadonlySet<string>
}

interface Refresh {
  at: number
  /** No other one for so long after it. */
  waitMs: number
  /** Whether the wallet has read a new block since. */
  helped: boolean
}

/** Tokens as one text, whatever their order. */
const textOf = (tokenIds: readonly string[]): string =>
  JSON.stringify([...tokenIds].sort())

/** How a try to broadcast a payment ended. */
type Broadcast = { txid: string } | { txid: null; error: unknown }

/** A wallet that is reading the chain. `awaitViews` has the rule. */
interface Reading {
  walletId: string
  /** Whether what the wallet reads first is new. */
  isNew?: boolean
  prepare?: ViewsOrder['prepare']
  view?: View
  /** When it began, or began again with a new view. */
  at: number
  /** How many wait for it. */
  waiting: number
  /** Whether its view is just being begun, which can take minutes. */
  isBeginning?: boolean
  /** Why the last look at it failed. */
  error?: unknown
  /** The last failure that was logged. */
  logged?: string
  /** Resolves when it is over, whether the view is current or not. */
  over: Promise<void>
  end: () => void
}

/** Several wallets whose views are made current in one wait. */
export interface ViewsOrder {
  walletIds: Iterable<string>
  /** Those just made. Their first view is new, and not read again. */
  made: ReadonlySet<string>
  /**
   * No view whose reading ended before this will do. Left out where a kept one
   * will.
   */
  endedSince?: number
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
  /** The readings under way, by wallet. */
  private readonly readings = new Map<string, Reading>()
  /** Why a wallet's last reading ended unread, until a caller is told. */
  private readonly unread = new Map<string, SpendRefused>()

  /** Every address that a wallet is known to have had, by its id. */
  private readonly addresses = new Map<string, Set<string>>()
  /** The intents whose turn is not over: the reconciler leaves them alone. */
  private readonly sending = new Set<string>()
  /** When each funding wallet was last told to read the chain again. */
  private readonly refreshes = new Map<string, Refresh>()
  /** What each funding wallet showed at the last look at its view. */
  private readonly looks = new Map<string, Look>()
  /**
   * When a payment was first refused for the coins of earlier ones, by the
   * intent of each earlier one. A new service begins the wait anew, which only
   * makes it longer.
   */
  private readonly offeredAt = new Map<string, number>()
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
    if (asset == null) throw new OwnError(`${chainName} has no such currency`)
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
        }).catch((error: unknown) => {
          if (
            error instanceof EngineRefused &&
            error.engineCode === 'INSUFFICIENT_FUNDS'
          ) {
            throw new SpendRefused(
              'blocked: pool funds',
              'The funding wallet holds too little'
            )
          }
          throw error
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

  /** Whether a payment's turn is not over, so its end is not known yet. */
  isSending(intentId: string): boolean {
    return this.sending.has(intentId)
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
    if (chain == null) throw new OwnError('The pool has no such chain')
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

  private async takeTurn(order: Order): Promise<Payment> {
    return await this.inQueue(
      order.chain.fundingWalletId,
      async () => await this.turn(order),
      order
    )
  }

  /**
   * Waits for the funding wallet's queue and holds it for the whole work. One
   * that waited too long leaves with nothing done.
   */
  private async inQueue<T>(
    fundingWalletId: string,
    work: () => Promise<T>,
    order?: Order
  ): Promise<T> {
    const { clock, stopping } = this.parts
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
      return await work()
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
   * One try. A payment of Bitcoin's kind whose change is too small for the
   * nodes is built once more, so that the change goes into its fee.
   */
  private async enter(
    turn: Turn
  ): Promise<{ line: IntentLine; objectId: string }> {
    const { order } = turn
    const { engine } = this.parts
    const wallet = await engine.wallet(order.walletId)
    if (order.privateKeys == null) this.checkWallet(turn, wallet)
    const address =
      order.address ?? (await engine.addresses(order.chain.fundingWalletId))[0]
    if (address == null) throw new NotYet('the wallet has no address yet')

    const first = await this.enterBuilt(turn, wallet, address)
    if ('line' in first) return first
    const second = await this.enterBuilt(turn, wallet, address, first)
    if ('line' in second) return second
    throw new SpendRefused(
      'blocked: payment amount',
      'The payment leaves change that the chain does not take. Another amount may not'
    )
  }

  /**
   * Builds, prices, reserves and signs the spend, and enters its intent.
   * Whatever ends it before the intent gives the reservation back.
   */
  private async enterBuilt(
    turn: Turn,
    wallet: EngineWallet,
    address: string,
    rebuild?: Rebuild
  ): Promise<{ line: IntentLine; objectId: string } | Rebuild> {
    const { order } = turn
    const { chain, chainName } = order
    const { pluginId } = chain
    const { engine, ledger, stopping } = this.parts
    const rules = rulesOf(pluginId)

    const id = randomUUID()
    const { staged, nativeAmount } = await this.build(
      order,
      address,
      id,
      rebuild
    )
    const feeNative = feeOf(staged.transaction, order.tokenId)
    const micros = await this.price(pluginId, wallet, feeNative)
    const reservation = this.reserve(order, micros)
    try {
      const { transaction } = await engine.sign(staged.objectId)
      const signedWith =
        rules.readNumber != null
          ? await this.checkNumber(turn, signedNumber(pluginId, transaction))
          : null

      // From here to the end of the intent's line nothing else can run:
      const txid =
        rules.lateTxid === true || transaction.txid === ''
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
          order.privateKeys != null || rules.isBitcoinLike === true
        if (
          !spendsCoins ||
          order.key != null ||
          line?.source !== order.source
        ) {
          throw sameBytes(spendsCoins ? 'blocked: payment amount' : 'busy')
        }
        stopping.check()
        turn.entered = true
        this.sending.add(line.id)
        this.dropViews(order.source, address)
        return { line, objectId: staged.objectId }
      }
      if (order.privateKeys == null && rules.isBitcoinLike === true) {
        const { signedTx } = transaction
        const feeRate = rateWithNoChange(pluginId, signedTx, feeNative)
        if (feeRate != null) return { nativeAmount, feeRate }
      }
      const coins =
        order.privateKeys != null || rules.isBitcoinLike === true
          ? this.checkCoins(order, transaction.signedTx)
          : null
      stopping.check()
      const amount = nativeAmount ?? sweptAmount(transaction, feeNative)
      const least =
        order.address == null ? rules.least ?? '1' : leastPaid(pluginId)
      if (order.tokenId == null && BigInt(amount) < BigInt(least)) {
        // Every node would refuse it, which looks like a lost answer:
        throw new SpendRefused(
          'nothing to send',
          'The chain takes no payment as small as this'
        )
      }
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
        nativeAmount: amount,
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

  /**
   * The coins that a new payment spends. A sweep is refused while an earlier
   * one of its key is open. A payment to somebody else is refused when it would
   * push out an earlier one that the chain may still take.
   * What goes home may do that, since the money stays the pool's.
   */
  private checkCoins(order: Order, signedTx: string): string[] {
    const coins = signedCoins(signedTx)
    if (order.privateKeys != null) this.refuseHold(order.source)
    if (coins == null) {
      throw new EngineUnavailable(
        'The engine gave a payment whose coins cannot be read'
      )
    }
    if (order.address == null) return coins
    const now = this.now()
    const earlier = this.parts.ledger.state
      .paymentsFrom(order.source)
      .filter(payment => !payment.void && now - this.sentAt(payment) < LANDS_MS)
    const shared = earlier.filter(
      ({ line }) => line.coins?.some(coin => coins.includes(coin)) === true
    )
    if (shared.length === 0) return coins
    // The wallet takes its largest coins first, so this one tells nothing of the
    // others. Their days begin with it, and do not come one after another:
    for (const { line } of earlier) {
      if (!this.offeredAt.has(line.id)) this.offeredAt.set(line.id, now)
    }
    const id = shared
      .map(({ line }) => line.id)
      .find(id => now - (this.offeredAt.get(id) ?? now) < COINS_MS)
    if (id != null) {
      this.parts.log(
        `A ${order.purpose} on ${order.chainName} was not sent: it would spend the coins of ${id}. The chain may have dropped ${id}`
      )
      throw new SpendRefused(
        'wallets loading',
        'The wallet offers the coins of an earlier payment'
      )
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
    if (rulesOf(chain.pluginId).signsWithBlock === true) {
      turn.firstHeight ??= wallet.blockHeight
      if (wallet.blockHeight <= turn.firstHeight) {
        throw new NotYet('the wallet has read no new block')
      }
    }
  }

  private async build(
    order: Order,
    address: string,
    id: string,
    rebuild?: Rebuild
  ): Promise<{ staged: StagedTx; nativeAmount?: string }> {
    const { engine } = this.parts
    const { walletId, tokenId, privateKeys } = order
    const { needsMemo, isUnread } = rulesOf(order.chain.pluginId)
    try {
      if (privateKeys != null) {
        return { staged: await engine.sweep(walletId, privateKeys) }
      }
      const spendInfo = (nativeAmount?: string): SpendInfo => ({
        tokenId,
        spendTargets: [{ publicAddress: address, nativeAmount }],
        memos: needsMemo === true ? [{ type: 'text', value: id }] : undefined
      })
      const nativeAmount =
        rebuild?.nativeAmount ??
        order.nativeAmount ??
        (await this.largestOf(order, spendInfo))
      const staged = await engine.makeSpend(walletId, {
        ...spendInfo(nativeAmount),
        ...(rebuild == null
          ? {}
          : {
              networkFeeOption: 'custom',
              customNetworkFee: { satPerByte: rebuild.feeRate }
            })
      })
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
        isUnread?.(engineMessage) === true
      ) {
        throw new NotYet('the wallet has not read what it signs with')
      }
      throw error
    }
  }

  /**
   * All that a wallet can send of an asset. Where a plugin has no maximum of
   * its own, core tries amounts and takes any error for too much, so its
   * answer can be too low, or zero, for a node that did not reply. So the
   * engine must also say that the wallet cannot pay more than that. No wallet
   * is taken for empty before it says that of the least payment.
   */
  private async largestOf(
    { walletId, tokenId, chain }: Order,
    spendInfo: (nativeAmount?: string) => SpendInfo
  ): Promise<string> {
    const { engine } = this.parts
    const rules = rulesOf(chain.pluginId)
    const least = BigInt(tokenId == null ? rules.least ?? '1' : '1')
    const maximum = async (): Promise<string> => {
      try {
        return await engine.maxSpendable(walletId, spendInfo())
      } catch (error) {
        const isBelowFee =
          error instanceof EngineRefused &&
          error.engineCode === 'INTERNAL_ERROR' &&
          rules.isBelowFee?.(error.engineMessage) === true
        if (isBelowFee || cannotPay(error)) return '0'
        throw error
      }
    }
    const most = BigInt(await maximum())
    const canPay = async (amount: bigint): Promise<boolean> => {
      try {
        await engine.makeSpend(walletId, spendInfo(amount.toString()))
        return true
      } catch (error) {
        if (cannotPay(error)) return false
        throw error
      }
    }
    if (most >= least && rules.hasMaximum === true) return most.toString()
    const more = most >= least ? most + BigInt(1) : least
    if (!(await canPay(more))) {
      if (most >= least) return most.toString()
      throw new SpendRefused('nothing to send', 'The wallet can send nothing')
    }
    if (rules.needsSearch !== true || tokenId != null || most >= least) {
      throw new NotYet('the wallet can send more than it says')
    }
    let low = least
    let high = await this.balanceOf(walletId, tokenId)
    while (high - low > NEAR) {
      const middle = (low + high) / BigInt(2)
      if (await canPay(middle)) low = middle
      else high = middle
    }
    return low.toString()
  }

  private async balanceOf(
    walletId: string,
    tokenId: string | null
  ): Promise<bigint> {
    const balances = await this.parts.engine.balances(walletId)
    const balance = balances.find(item => item.tokenId === tokenId)
    return BigInt(balance?.nativeAmount ?? 0)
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
    // Looked up anew after every wait, since it can be closed meanwhile. One
    // that is broadcast again is sent already, and it may be saved:
    const known = (): Partial<IntentState> => ledger.state.intents.get(id) ?? {}
    if (known().sentTxid != null) this.sentAgainAt.set(id, this.now())
    let sent: Payment | undefined
    try {
      const answer = await this.broadcast(line, objectId)
      if (answer.txid == null) {
        // As when a node has it already. What became of it, the chain shows:
        const { sentTxid } = known()
        if (sentTxid != null) return paymentOf(line, sentTxid)
        const txid = await this.shownTxid(line, answer.error)
        sent = paymentOf(line, txid)
        return this.close(line, txid)
      }
      const { txid } = answer
      const owner = ledger.state.ownerOfTxid(pluginId, txid)
      if (owner != null && owner !== id) {
        ledger.append({ kind: 'void', intent: id, reason: 'repeated txid' })
        throw sameBytes('busy')
      }
      sent = paymentOf(line, txid)
      if (known().sentTxid == null) {
        ledger.append({ kind: 'sent', intent: id, txid })
      }
      if (known().saved === true) return sent

      // The money moved, so nothing after this can fail the payment:
      try {
        await engine.save(objectId)
        if (known().saved !== true) ledger.append({ kind: 'saved', intent: id })
      } catch (error) {
        log(`Payment ${id} was sent and not saved: ${wordsOf(error)}`)
      }
      return sent
    } catch (error) {
      if (error instanceof SpendRefused) throw error
      if (sent != null) {
        // The log is then the only place that has the txid:
        const words = `was sent as ${sent.txid}, and the ledger does not have it`
        log(`Payment ${id} ${words}: ${wordsOf(error)}`)
        throw new SpendRefused('unresolved', `The payment ${words}`, id, sent)
      }
      log(`Payment ${id} is unresolved: ${wordsOf(error)}`)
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

  /**
   * The txid, or the last try's error when no try is known to have worked. It
   * can have worked all the same.
   */
  private async broadcast(
    line: IntentLine,
    objectId: string
  ): Promise<Broadcast> {
    const until = this.now() + BROADCAST_MS
    let tries = 0
    let last: unknown
    for (;;) {
      try {
        const { transaction } = await this.parts.engine.broadcast(
          objectId,
          Math.min(ENGINE_ROUTES.broadcastTx.limitMs, until - this.now())
        )
        const txid = transaction.txid === '' ? line.txid : transaction.txid
        if (txid != null) return { txid }
        const error = new OwnError('the broadcast was answered with no txid')
        return { txid, error }
      } catch (error) {
        const engineCode = engineCodeOf(error)
        const isOver =
          (error instanceof EngineUnavailable && error.sessionGone) ||
          HANDLE_GONE.has(engineCode)
        // The first refusal of the chain says more than what follows it, and
        // any error says more than that there can be no other try:
        if (
          last == null ||
          (!isOver && engineCodeOf(last) !== 'BROADCAST_FAILED')
        ) {
          last = error
        }
        if (isOver) return { txid: null, error: last }
        // An earlier try that still runs in the engine is no try of its own:
        if (engineCode !== 'OBJECT_IN_USE') tries += 1
      }
      if (
        tries === BROADCAST_TRIES ||
        this.now() + BROADCAST_PAUSE_MS >= until
      ) {
        return { txid: null, error: last }
      }
      await sleep(this.parts.clock, BROADCAST_PAUSE_MS)
    }
  }

  /**
   * The txid of a payment that was refused, when its wallet shows it all the
   * same. Throws the refusal when it does not, or cannot be read.
   */
  private async shownTxid(line: IntentLine, refusal: unknown): Promise<string> {
    const { walletId, tokenId, txid, at } = line
    if (txid == null) throw refusal
    const shown = await this.findTxs(walletId, tokenId, [{ txid, at }]).catch(
      (error: unknown) => {
        throw new OwnError(
          `${wordsOf(refusal)}, and then its wallet was not read: ${wordsOf(
            error
          )}`
        )
      }
    )
    if (shown.size === 0) throw refusal
    return txid
  }

  /** Enters that a wallet shows a payment: it is sent, and saved. */
  private close(line: IntentLine, txid: string | null): Payment {
    const { ledger } = this.parts
    const { sentTxid, saved } = ledger.state.intents.get(line.id) ?? {}
    const known = sentTxid ?? txid
    if (known == null) throw new OwnError('The payment has no txid')
    if (sentTxid == null) {
      ledger.append({ kind: 'sent', intent: line.id, txid: known })
    }
    if (saved !== true) ledger.append({ kind: 'saved', intent: line.id })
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
            // It can be closed, or under way again, since the read began:
            const isWaiting =
              ledger.state.open.has(line.id) && !this.sending.has(line.id)
            if (isWaiting && found.has(sameTxid(txid))) this.close(line, txid)
          }
        } catch (error) {
          log(`Open payments on ${chain} were not read: ${wordsOf(error)}`)
        }
      })
    )
  }

  /**
   * Refuses a wallet that a payment may still leave or come to, whatever it
   * shows. Cardano's plugin does not show a coin that a dropped payment spent,
   * until the engine restarts. So the last payment out of the wallet must be
   * in a block, and so must each one to it that can still land.
   */
  async checkLanded(walletId: string): Promise<void> {
    const { state } = this.parts.ledger
    const since = this.now() - LANDS_MS
    const last = state
      .paymentsFrom(walletId)
      .filter(payment => !payment.void)
      .slice(-1)
    const paidIn = this.paymentsTo(walletId).filter(
      ({ line }) => Date.parse(line.at) > since
    )
    const [left] = await this.parts.stopping.whileRunning(
      async () => await this.findUnlanded(walletId, [...last, ...paidIn])
    )
    if (left == null) return
    const what = last.includes(left) ? 'Its last payment' : 'A payment to it'
    throw new SpendRefused(
      'wallets loading',
      `${what} is in no block. The chain may have dropped ${left.line.id}`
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
  // The funding wallets' own views

  /**
   * Has a funding wallet read the chain again when its view is old. The plugins
   * of Bitcoin's kind are told of blocks and payments by their servers. One that
   * is told no more goes on showing what it had, and says that it is synced: a
   * sweep that landed is waited for without end, and money that came home is not
   * in the balance.
   *
   * The other plugins ask for all that again and again, and a resync takes away
   * the number that some of them sign with. So those wallets are left alone.
   */
  async refreshFunding(): Promise<void> {
    const { chains, log } = this.parts
    await Promise.all(
      [...chains].map(async ([chainName, chain]) => {
        const { staleMs } = rulesOf(chain.pluginId)
        if (staleMs == null) return
        await this.refresh(chainName, chain.fundingWalletId, staleMs).catch(
          (error: unknown) => {
            log(
              `The funding wallet on ${chainName} was not read again: ${wordsOf(
                error
              )}`
            )
          }
        )
      })
    )
  }

  private async refresh(
    chainName: string,
    walletId: string,
    staleMs: number
  ): Promise<void> {
    const { engine, log, stopping } = this.parts
    const isSoon = (): boolean => {
      const last = this.refreshes.get(walletId)
      return last != null && this.now() - last.at < last.waitMs
    }
    const stale = await stopping.whileRunning(
      async () => await this.whyStale(chainName, walletId, staleMs)
    )
    if (stale == null || isSoon()) return

    // A resync forgets which coins are spent, until the wallet has read that.
    // So none is made while a payment is signed, sent or saved, nor while one
    // out of the wallet may be news to the nodes:
    await this.inQueue(walletId, async () => {
      if (isSoon() || !this.isQuiet(walletId)) return
      stopping.check()
      const before = this.refreshes.get(walletId)
      const waitMs =
        before == null || before.helped
          ? REFRESH_MS
          : Math.min(2 * before.waitMs, REFRESH_MOST_MS)
      this.refreshes.set(walletId, { at: this.now(), waitMs, helped: false })
      log(
        `The funding wallet on ${chainName} reads the chain again: ${stale.why}`
      )
      const look = this.looks.get(walletId)
      try {
        await engine.resync(walletId)
      } catch (error) {
        if (!(error instanceof EngineLate)) throw error
        log(
          `The funding wallet on ${chainName} may read the chain again: ${wordsOf(
            error
          )}`
        )
      }
      if (look != null) look.done = new Set([...look.done, ...stale.homeIds])
    })
  }

  /** Why a funding wallet's view is old, if it is. Notes what it shows now. */
  private async whyStale(
    chainName: string,
    walletId: string,
    staleMs: number
  ): Promise<{ why: string; homeIds: string[] } | undefined> {
    const { engine } = this.parts
    const { blockHeight: height, syncStatus } = await engine.wallet(walletId)
    const ratio = syncStatus.totalRatio
    const now = this.now()
    const last = this.looks.get(walletId)
    const look: Look = {
      firstAt: last?.firstAt ?? now,
      height,
      heightAt: last?.height === height ? last.heightAt : now,
      ratio,
      ratioAt: last?.ratio === ratio ? last.ratioAt : now,
      done: last?.done ?? new Set()
    }
    this.looks.set(walletId, look)

    const { waitMs = REFRESH_MS } = this.refreshes.get(walletId) ?? {}
    if (ratio !== 1) {
      // A resync can fail half way, and leave the wallet's engine stopped:
      return now - look.ratioAt < waitMs
        ? undefined
        : { why: 'its reading stands still', homeIds: [] }
    }
    if (last?.ratio === 1 && last.height !== height) {
      const refresh = this.refreshes.get(walletId)
      if (refresh != null) {
        refresh.helped = true
        refresh.waitMs = REFRESH_MS
      }
    }
    // A height of 0 is not known:
    if (height > 0 && now - look.heightAt >= staleMs) {
      const since = new Date(look.heightAt).toISOString()
      return { why: `it shows no new block since ${since}`, homeIds: [] }
    }
    if (now - look.firstAt < staleMs) return
    const late = this.lateHome(chainName, staleMs)
    const unlanded = await this.findUnlanded(
      walletId,
      late.filter(({ line }) => !look.done.has(line.id))
    )
    look.done = new Set(
      late
        .filter(payment => !unlanded.includes(payment))
        .map(({ line }) => line.id)
    )
    if (unlanded.length === 0) return
    const homeIds = unlanded.map(({ line }) => line.id)
    return { why: `it shows no block for ${homeIds.join(', ')}`, homeIds }
  }

  /** The payments home on a chain that should be in a block by now. */
  private lateHome(chainName: string, staleMs: number): IntentState[] {
    return [...this.parts.ledger.state.intents.values()].filter(payment => {
      const { chain, purpose } = payment.line
      const age = this.now() - this.sentAt(payment)
      return (
        chain === chainName &&
        (purpose === 'return' || purpose === 'recovery') &&
        !payment.void &&
        age >= staleMs &&
        age < HOME_MS
      )
    })
  }

  /** Whether each payment out of a wallet is closed, and not just sent. */
  private isQuiet(walletId: string): boolean {
    return this.parts.ledger.state
      .paymentsFrom(walletId)
      .every(
        payment =>
          payment.void ||
          (payment.saved && this.now() - this.sentAt(payment) >= QUIET_MS)
      )
  }

  /** When a payment was last sent or, when that is not known, entered. */
  private sentAt({ line, sentAt }: IntentState): number {
    return this.sentAgainAt.get(line.id) ?? Date.parse(sentAt ?? line.at)
  }

  // -------------------------------------------------------------------------
  // A current view

  /**
   * Has a spend or recovery wallet's balances read again, after every payment
   * out of it and to it is confirmed. Every max-spend, and every decision that
   * a wallet is empty, comes after this. The view stays current until the
   * next payment, until the wallet has other tokens, or until the engine or
   * the service restarts. One begun before `since` is not good enough.
   *
   * It waits three minutes and no more.
   */
  async makeCurrent(walletId: string, since = 0): Promise<void> {
    const { clock, engine, ledger, stopping } = this.parts
    await stopping.whileRunning(async () => {
      // A lane can spend from a wallet it holds, and for a while after:
      const lease = ledger.state.leaseOf(walletId)
      const quietAt =
        lease == null
          ? since
          : lease.returningAt == null
          ? this.now()
          : Math.max(since, Date.parse(lease.returningAt) + QUIET_MS)
      // A real timer can end a little before its time:
      while (quietAt > this.now()) await sleep(clock, quietAt - this.now())
      if (
        this.isSince(walletId, quietAt) &&
        this.showsAll(await engine.wallet(walletId))
      ) {
        const view = this.views.get(walletId)
        if (view != null) view.kept = false
        return
      }
      const late = await this.awaitViews(
        [walletId],
        view => view.at >= quietAt,
        { limitMs: VIEW_MS }
      )
      if (late.has(walletId)) throw late.get(walletId)
    })
  }

  /**
   * `makeCurrent` for several wallets, with one look at all of them every five
   * seconds. A view that an earlier caller was given will not do for this one.
   * Answers why each wallet that is not read by the limit is not.
   */
  async makeAllCurrent(order: ViewsOrder): Promise<Map<string, unknown>> {
    const { walletIds, endedSince } = order
    const keptSince = this.now() - KEPT_MS
    const isNewEnough = (view: View): boolean =>
      endedSince == null
        ? view.at >= keptSince
        : view.endedAt != null && view.endedAt >= endedSince
    return await this.parts.stopping.whileRunning(
      async () => await this.awaitViews(walletIds, isNewEnough, order)
    )
  }

  /**
   * The one rule for reading a wallet:
   *
   *   - A reading goes on for up to its 45 minutes, whoever stopped waiting. A
   *     long history that is read from its start for each caller would never
   *     come to its end.
   *   - A later caller joins the reading while it runs. What it read with
   *     nobody waiting is kept for the next caller, if it is new enough for
   *     that one. In all other cases a new reading begins, with a
   *     resync: an engine whose nodes are gone goes on showing an old view.
   *     None begins once the service stops.
   *   - A look that fails does not end it, and is made again. A new engine has
   *     read nothing, so its start does: the reading begins again for those
   *     who wait for it, and is over when nobody does.
   *   - What holds it up is logged when nobody waits, and is told to a caller
   *     whose wait runs out. What ended it is logged, and told to the next one.
   */
  private async awaitViews(
    walletIds: Iterable<string>,
    isNewEnough: (view: View) => boolean,
    order: Pick<ViewsOrder, 'limitMs'> & Partial<ViewsOrder>
  ): Promise<Map<string, unknown>> {
    const { clock, stopping } = this.parts
    const all = [...new Set(walletIds)]
    const late = new Map<string, unknown>()
    let isLate = false
    let cancel = (): void => {}
    const limit = new Promise<void>(resolve => {
      cancel = clock.after(order.limitMs, () => {
        isLate = true
        resolve()
      })
    })
    this.beginReadings(all, isNewEnough, order)
    await Promise.all(
      all.map(async walletId => {
        let error: unknown
        for (;;) {
          this.beginReadings([walletId], isNewEnough, order)
          const reading = this.readings.get(walletId)
          if (reading == null) break
          reading.waiting += 1
          await Promise.race([reading.over, limit])
          reading.waiting -= 1
          const view = this.views.get(walletId)
          if (view != null && this.isCurrent(walletId) && isNewEnough(view)) {
            return
          }
          error = reading.error
          if (isLate || stopping.begun) break
        }
        late.set(walletId, error ?? this.unread.get(walletId) ?? tooSlow())
        if (error == null) this.unread.delete(walletId)
      })
    )
    cancel()
    return late
  }

  /** Begins a reading of each wallet that has none under way, but in a stop. */
  private beginReadings(
    walletIds: string[],
    isNewEnough: (view: View) => boolean,
    { made, prepare }: Partial<ViewsOrder>
  ): void {
    if (this.parts.stopping.begun) return
    const begun: Reading[] = []
    for (const walletId of walletIds) {
      const underWay = this.readings.get(walletId)
      if (underWay != null) {
        underWay.prepare ??= prepare
        continue
      }
      const view = this.views.get(walletId)
      const isKept =
        view?.kept === true && this.isCurrent(walletId) && isNewEnough(view)
      // Until a look has confirmed that the wallet is still synced:
      if (isKept) view.current = false
      let end = (): void => {}
      const over = new Promise<void>(resolve => {
        end = resolve
      })
      const reading: Reading = {
        walletId,
        isNew: made?.has(walletId),
        prepare,
        view: isKept ? view : undefined,
        at: this.now(),
        waiting: 0,
        over,
        end
      }
      this.readings.set(walletId, reading)
      begun.push(reading)
    }
    if (begun.length > 0) this.poll(new Set(begun)).catch(() => {})
  }

  private endReading(reading: Reading): void {
    this.readings.delete(reading.walletId)
    reading.end()
  }

  /**
   * Every address that a wallet has had, as far as is known. A wallet of
   * Bitcoin's kind gives another address once one is used, and a payment to
   * the old one still comes in. Its own transactions name them all.
   */
  async addressesOf(wallet: {
    walletId: string
    pluginId: string
  }): Promise<ReadonlySet<string>> {
    const { engine } = this.parts
    const { walletId, pluginId } = wallet
    const [given, history] = await Promise.all([
      engine.addresses(walletId),
      rulesOf(pluginId).isBitcoinLike === true
        ? engine.transactions({ walletId, tokenId: null })
        : []
    ])
    const known = this.addresses.get(walletId) ?? new Set()
    this.addresses.set(walletId, known)
    for (const address of [
      ...given,
      ...history.flatMap(tx => tx.ourReceiveAddresses)
    ]) {
      known.add(sameAddress(address))
    }
    return known
  }

  /** Whether what the wallet shows is still what `makeCurrent` made it read. */
  isCurrent(walletId: string): boolean {
    const view = this.views.get(walletId)
    return view?.current === true && view.engine === this.parts.engine.restarts
  }

  /**
   * Whether a wallet's view is current, and has the balance of every token
   * that the wallet has now. The engine shows zero for one that was enabled
   * since then, and goes on saying that the wallet is synced.
   */
  showsAll(wallet: WalletSummary): boolean {
    const { walletId, syncStatus, enabledTokenIds } = wallet
    return (
      syncStatus.totalRatio === 1 &&
      this.isCurrent(walletId) &&
      this.views.get(walletId)?.tokens === textOf(enabledTokenIds)
    )
  }

  /** Whether a wallet's last view was not begun before a time. */
  isSince(walletId: string, since: number): boolean {
    const view = this.views.get(walletId)
    return view != null && view.at >= since
  }

  /**
   * Whether a wallet's view is current, and the reading that made it ended no
   * earlier than a time.
   */
  isReadSince(walletId: string, since: number): boolean {
    const endedAt = this.views.get(walletId)?.endedAt
    return this.isCurrent(walletId) && endedAt != null && endedAt >= since
  }

  /** A payment leaves a wallet or goes to an address: both views are old. */
  private dropViews(source: string, address: string): void {
    for (const walletId of this.views.keys()) {
      if (
        walletId === source ||
        this.addresses.get(walletId)?.has(sameAddress(address)) === true
      ) {
        this.views.delete(walletId)
      }
    }
  }

  /** Looks at wallets every five seconds until each one's reading is over. */
  private async poll(readings: Set<Reading>): Promise<void> {
    // One that fails is tried again, and holds up no other:
    const each = async (
      work: (reading: Reading) => Promise<void>
    ): Promise<void> => {
      await Promise.all(
        [...readings].map(async reading => {
          await work(reading).catch((error: unknown) => {
            reading.error = error
            if (reading.waiting === 0) this.logReading(reading, error)
          })
        })
      )
    }
    for (;;) {
      for (const reading of readings) {
        if (reading.isBeginning === true || !this.isToEnd(reading)) continue
        readings.delete(reading)
        this.endReading(reading)
      }
      if (readings.size === 0) return
      // One that is slow to begin holds up no other:
      const begins = each(async reading => {
        if (reading.isBeginning === true) return
        reading.isBeginning = true
        await this.beginView(reading).finally(() => {
          reading.isBeginning = false
        })
      })
      await Promise.race([begins, sleep(this.parts.clock, POLL_MS)])
      // A look counts only for the wallets that were read again before it:
      const begun = [...readings].filter(reading => this.isBegun(reading))
      if (begun.length > 0) {
        const lookedAt = this.now()
        const look = this.lookAt(begun)
        await each(async reading => {
          if (!begun.includes(reading)) return
          const wallet = (await look).get(reading.walletId)
          // Its tokens change only after its view has them written down, so a
          // change is seen whatever its call was answered:
          if (wallet == null || this.isOver(reading)) return
          if (
            (await reading.prepare?.(wallet)) !== true &&
            (await this.finishView(reading, wallet, lookedAt))
          ) {
            readings.delete(reading)
            this.endReading(reading)
          }
          reading.error = undefined
        })
      }
      if (readings.size > 0) await sleep(this.parts.clock, POLL_MS)
    }
  }

  /** Whether a reading ends with its view not current. Notes why. */
  private isToEnd(reading: Reading): boolean {
    const { engine, stopping } = this.parts
    const { walletId, view, waiting, error } = reading
    if (stopping.begun) return true
    if (this.isOver(reading)) {
      const unread = new SpendRefused(
        'wallets loading',
        'The wallet did not read the chain in 45 minutes' +
          (error == null ? '' : `: ${wordsOf(error)}`)
      )
      this.unread.set(walletId, unread)
      this.logReading(reading, unread)
      return true
    }
    return waiting === 0 && view != null && view.engine !== engine.restarts
  }

  /** One wallet, or with one call the whole list. */
  private async lookAt(
    readings: readonly Reading[]
  ): Promise<Map<string, WalletSummary>> {
    const { engine } = this.parts
    const wallets =
      readings.length === 1
        ? [await engine.wallet(readings[0].walletId)]
        : (await engine.currencyWallets()).currencyWallets
    return new Map(wallets.map(wallet => [wallet.walletId, wallet]))
  }

  /** Logs what holds up a reading or ended it, once while it is the same. */
  private logReading(reading: Reading, error: unknown): void {
    const words = wordsOf(error)
    if (words === reading.logged) return
    reading.logged = words
    this.parts.log(`Wallet ${reading.walletId} is not read: ${words}`)
  }

  /** Whether nothing more may be done for a reading. */
  private isOver({ at }: Reading): boolean {
    return this.parts.stopping.begun || this.now() - at >= READ_MS
  }

  /** Whether nothing happened to a view since it was begun. */
  private isWhole({ walletId, view }: Reading): boolean {
    return (
      view != null &&
      this.views.get(walletId) === view &&
      view.engine === this.parts.engine.restarts
    )
  }

  private isBegun(reading: Reading): boolean {
    return this.isWhole(reading) && reading.view?.settled === true
  }

  /**
   * Begins a view, or begins it again, and has the wallet read the chain once
   * every payment out of it and to it is confirmed.
   */
  private async beginView(reading: Reading): Promise<void> {
    const { engine } = this.parts
    const { walletId } = reading
    if ((this.addresses.get(walletId)?.size ?? 0) === 0) {
      await this.addressesOf(await engine.wallet(walletId))
    }
    if (this.isOver(reading)) return
    if (reading.view == null || !this.isWhole(reading)) {
      reading.at = this.now()
      reading.view = {
        engine: engine.restarts,
        at: reading.at,
        settled: false,
        addressCount: 0,
        tokens: '',
        current: false,
        kept: false,
        resyncAt: 0
      }
      // Entered first, so that a payment made meanwhile drops it:
      this.views.set(walletId, reading.view)
    }
    const { view } = reading
    if (view.settled || this.now() < view.resyncAt) return
    const addressCount = this.addresses.get(walletId)?.size ?? 0
    if (!(await this.isSettled(walletId))) {
      reading.error = undefined
      return
    }
    const { enabledTokenIds } = await engine.wallet(walletId)
    if (this.isOver(reading)) return
    if (reading.isNew !== true) {
      // It can be read long before this call is answered:
      view.endedAt = this.now()
      view.resyncAt = this.now() + RESYNC_AGAIN_MS
      await engine.resync(walletId)
      view.resyncAt = 0
    }
    view.kept = false
    reading.isNew = false
    view.addressCount = addressCount
    view.tokens = textOf(enabledTokenIds)
    view.settled = true
  }

  /** Makes a settled view current, if the wallet has read all of the chain. */
  private async finishView(
    reading: Reading,
    wallet: WalletSummary,
    lookedAt: number
  ): Promise<boolean> {
    const { view, walletId } = reading
    if (view == null) return false
    if (wallet.syncStatus.totalRatio !== 1) {
      // A kept view is no newer for being looked at again:
      if (!view.kept) view.endedAt = lookedAt
      return false
    }
    if (!this.isWhole(reading) || !this.isClosed(walletId)) return false
    if (view.tokens !== textOf(wallet.enabledTokenIds)) {
      this.views.delete(walletId)
      return false
    }
    if (rulesOf(wallet.pluginId).isBitcoinLike === true) {
      // Only now does it show every address that it has had. A payment to one
      // that was not known may not be in what it read:
      const { size } = await this.addressesOf(wallet)
      if (size !== view.addressCount && !(await this.isSettled(walletId))) {
        view.settled = false
        return false
      }
    }
    if (
      this.isOver(reading) ||
      !this.isWhole(reading) ||
      !this.isClosed(walletId)
    ) {
      return false
    }
    view.current = true
    view.kept = reading.waiting === 0
    this.unread.delete(walletId)
    return true
  }

  /** Whether a payment to a wallet has yet to be made. */
  private isAwaited(walletId: string): boolean {
    const addresses = this.addresses.get(walletId)
    return [...this.queues.values()].some(queue =>
      queue.some(
        ({ order }) =>
          order?.address != null &&
          addresses?.has(sameAddress(order.address)) === true
      )
    )
  }

  /** The payments out of a wallet or to its addresses, but void ones. */
  private paymentsOf(walletId: string): IntentState[] {
    return [
      ...this.parts.ledger.state
        .paymentsFrom(walletId)
        .filter(payment => !payment.void),
      ...this.paymentsTo(walletId)
    ]
  }

  /** The payments to a wallet's known addresses, but void ones. */
  private paymentsTo(walletId: string): IntentState[] {
    const { state } = this.parts.ledger
    return [...(this.addresses.get(walletId) ?? [])]
      .flatMap(address => state.paymentsTo(address))
      .filter(payment => !payment.void)
  }

  /** Whether no payment out of a wallet or to it is queued or open. */
  isClosed(walletId: string): boolean {
    return (
      !this.isAwaited(walletId) &&
      this.paymentsOf(walletId).every(({ saved }) => saved)
    )
  }

  /**
   * Whether every payment out of a wallet and to it is closed, and the wallet
   * shows each one sent lately as confirmed.
   */
  private async isSettled(walletId: string): Promise<boolean> {
    if (!this.isClosed(walletId)) return false
    const recent = this.paymentsOf(walletId).filter(
      payment => this.now() - this.sentAt(payment) <= RECENT_MS
    )
    return (await this.findUnlanded(walletId, recent)).length === 0
  }

  /** Those of a wallet's payments that it does not show in a block. */
  private async findUnlanded(
    walletId: string,
    payments: readonly IntentState[]
  ): Promise<IntentState[]> {
    const heights = new Map<string, number>()
    for (const token of new Set(payments.map(({ line }) => line.tokenId))) {
      const sent = payments.flatMap(({ line, sentTxid }) =>
        line.tokenId === token && sentTxid != null
          ? [{ txid: sentTxid, at: line.at }]
          : []
      )
      if (sent.length === 0) continue
      const shown = await this.findTxs(walletId, token, sent)
      for (const [txid, tx] of shown) heights.set(txid, tx.blockHeight)
    }
    return payments.filter(
      ({ sentTxid }) =>
        sentTxid == null || (heights.get(sameTxid(sentTxid)) ?? 0) <= 0
    )
  }
}

const tooSlow = (): SpendRefused =>
  new SpendRefused(
    'wallets loading',
    'The wallet did not read the chain in time'
  )

const sameBytes = (code: SpendRefusedCode): SpendRefused =>
  new SpendRefused(
    code,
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

/**
 * When a signed payment's change is too small for the nodes, the fee rate at
 * which its plugin gives that change to the fee. The plugin has change only
 * where it is worth more than its own bytes at that rate, and this one is half
 * way between that and the rate that the coins cannot pay.
 */
function rateWithNoChange(
  pluginId: string,
  signedTx: string,
  feeNative: string
): string | undefined {
  const signed = signedOutputs(signedTx)
  if (signed == null) {
    throw new EngineUnavailable('The engine gave a payment that cannot be read')
  }
  const { outputs, vbytes } = signed
  if (outputs.length < 2) return
  // What is paid is never as small, whatever address it goes to:
  const change = outputs.find(
    ({ amount, script }) => amount < leastOutput(pluginId, script)
  )
  if (change == null) return
  return (Number(BigInt(feeNative) + change.amount) / vbytes).toFixed(3)
}

/** What a sweep brings in: its whole amount, less the fee. */
function sweptAmount(
  transaction: StagedTx['transaction'],
  feeNative: string
): string {
  const whole = asNativeAmount(transaction.nativeAmount.replace(/^-/, ''))
  return (BigInt(whole) - BigInt(feeNative)).toString()
}
