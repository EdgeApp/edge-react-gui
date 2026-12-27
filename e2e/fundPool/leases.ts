// The spend wallets: each is lent to one lane at a time, comes back with all
// it holds, and is replaced when its history is long or old.
//
//   - A wallet goes from free to held to returning to free, and each step is
//     one ledger line, written in the same tick as the check that allows it.
//     So two lanes never have one wallet, and one lease has one return.
//   - A return or a retirement that stops anywhere is picked up by its chain's
//     upkeep job. Every step finds what an earlier try did: a payment by its
//     request key, a replacement by its name, a balance by reading it again.
//   - The import text is a private key. It goes into the lease's answer and
//     nowhere else.

import { remember } from '../runner/redact'
import { type Budget, BudgetRefused } from './budget'
import type { ChainConfig } from './config'
import {
  type Clock,
  type CurrencyWallets,
  type EngineClient,
  EngineUnavailable
} from './engineClient'
import { OwnError, wordsOf } from './errors'
import { currencyOf, type Holdings, isRest } from './holdings'
import {
  dayOf,
  type IntentLine,
  type IntentState,
  type LeaseLine,
  type LeaseState,
  type Ledger,
  LedgerUnavailable,
  type RetirementState,
  sameAddress
} from './ledger'
import {
  checkSameBody,
  type Payment,
  paymentMade,
  paymentOf,
  type Requests
} from './requests'
import { Refusal } from './server'
import { cannotPay, messageOf, type Spender, SpendRefused } from './spend'
import type { Stopping } from './stopping'
import type { Upkeep } from './upkeep'
import { importTextOf, type WalletMaker, type WalletOrder } from './walletMaker'

const MINUTES = 60 * 1000
const DAYS = 24 * 60 * MINUTES

/**
 * A lane imports its wallet on a phone, which must then read the wallet's whole
 * history from the chain. So a wallet with more transactions than this is due
 * for retirement, and so is one that has been this many days in service.
 */
const MAX_TRANSACTIONS = 200
const MAX_DAYS = 90
/** Longer than an order on the XRP exchange lives. */
const ARCHIVE_AFTER_MS = 10 * MINUTES

export interface Lease {
  leaseId: string
  walletType: string
  address: string
  /** The wallet's private key. */
  importText: string
  expiresAt: string
  topUp: Payment | null
}

export interface Returned {
  currency: string
  nativeAmount: string
  txid: string
  feeMicros: number
}

export interface SpendWalletReport {
  chain: string
  walletId: string
  /** Of its coin and its chain's tokens; null while it is not known. */
  transactions: number | null
  leased: boolean
  /**
   * It holds a token that cannot be sent home, since its coin does not pay the
   * fee or the funding wallet does not accept the token. It is not free until
   * a person has mended that.
   */
  stranded: boolean
}

/** All that a wallet holds, on its way to the funding wallet. */
interface HomeWork {
  chainName: string
  walletId: string
  leaseId: string | null
  run: IntentLine['run']
  /** No view of the wallet that was begun before this will do. */
  since?: number
}

/** What became of a wallet's tokens in one try to empty it. */
interface TokensHome {
  sent: Set<string>
  /** Sent, and back as next to nothing, which stays. */
  rests: Set<string>
}

/** What a lane needs to use a wallet. */
type Opened = Pick<Lease, 'address' | 'importText'>

export class Leases {
  /** The returns under way, by lease. */
  private readonly returns = new Map<string, Promise<void>>()
  /** Each wallet's transactions, as last counted. */
  private readonly counts = new Map<string, number>()
  private readonly stranded = new Set<string>()
  /** What takes back each lease's timer, by lease. */
  private readonly timers = new Map<string, () => void>()

  constructor(
    private readonly parts: {
      chains: Map<string, ChainConfig>
      engine: EngineClient
      ledger: Ledger
      budget: Budget
      requests: Requests
      spender: Spender
      /** The one of the whole service. */
      maker: WalletMaker
      clock: Clock
      stopping: Stopping
      log: (line: string) => void
    }
  ) {}

  /** Times the leases of an earlier service, and starts each chain's job. */
  start(upkeep: Upkeep): void {
    for (const lease of this.parts.ledger.state.openLeases()) {
      if (lease.stage === 'held') this.time(lease)
    }
    for (const chainName of this.parts.chains.keys()) {
      upkeep.start(`Spend wallets on ${chainName}`, async () => {
        await this.tend(chainName)
      })
    }
  }

  /** Takes back every timer. What stops the service ends the work itself. */
  stop(): void {
    for (const cancel of this.timers.values()) cancel()
    this.timers.clear()
  }

  // -------------------------------------------------------------------------
  // The wallets

  private now(): number {
    return this.parts.clock.now().getTime()
  }

  private chainOf(name: string): ChainConfig {
    const chain = this.parts.chains.get(name)
    if (chain == null) throw new OwnError('The pool has no such chain')
    return chain
  }

  /** A chain's wallets in service, with the day each one's began. */
  private live(chainName: string): Map<string, string> {
    const { retirements } = this.parts.ledger.state
    const live = new Map<string, string>()
    for (const wallet of this.chainOf(chainName).spendWallets ?? []) {
      live.set(wallet.walletId, wallet.inServiceSince)
    }
    for (const { chain, replacement } of retirements.values()) {
      if (chain !== chainName || replacement == null) continue
      live.set(replacement.walletId, replacement.inServiceSince)
    }
    for (const walletId of retirements.keys()) live.delete(walletId)
    return live
  }

  private isFree(chainName: string, walletId: string): boolean {
    return (
      this.live(chainName).has(walletId) &&
      this.parts.ledger.state.leaseOf(walletId) == null
    )
  }

  /** Whether a wallet in service is to be retired, as last counted. */
  private isDue(chainName: string, walletId: string): boolean {
    const since = this.live(chainName).get(walletId)
    if (since == null) return false
    const today = Date.parse(dayOf(this.parts.clock.now()))
    return (
      (this.counts.get(walletId) ?? 0) > MAX_TRANSACTIONS ||
      today - Date.parse(since) >= MAX_DAYS * DAYS
    )
  }

  /** The transactions of a wallet's coin and its chain's tokens. */
  private async sumOf(chain: ChainConfig, walletId: string): Promise<number> {
    const counts = await Promise.all(
      [...chain.assets.values()].map(
        async ({ tokenId }) =>
          await this.parts.engine.countTransactions(walletId, tokenId)
      )
    )
    return counts.reduce((sum, count) => sum + count, 0)
  }

  /** Counts a wallet again. One that is not synced shows too few. */
  private async count(chain: ChainConfig, walletId: string): Promise<void> {
    const sum = await this.sumOf(chain, walletId)
    const { syncStatus } = await this.parts.engine.wallet(walletId)
    if (syncStatus.totalRatio === 1) this.counts.set(walletId, sum)
  }

  /** For `budget`: the wallets in service, and those that cannot leave it. */
  async report(wallets?: CurrencyWallets): Promise<SpendWalletReport[]> {
    const { chains, ledger } = this.parts
    const synced = new Set(
      wallets?.currencyWallets
        .filter(({ syncStatus }) => syncStatus.totalRatio === 1)
        .map(({ walletId }) => walletId)
    )
    const listed = [...chains].flatMap(([chainName, chain]) => {
      const stranded = [...ledger.state.retirements]
        .filter(
          ([id, retirement]) =>
            retirement.chain === chainName && this.stranded.has(id)
        )
        .map(([walletId]) => walletId)
      return [...this.live(chainName).keys(), ...stranded].map(walletId => ({
        chainName,
        chain,
        walletId
      }))
    })
    return await Promise.all(
      listed.map(async ({ chainName, chain, walletId }) => ({
        chain: chainName,
        walletId,
        transactions: synced.has(walletId)
          ? await this.sumOf(chain, walletId).catch(() => null)
          : null,
        leased: ledger.state.leaseOf(walletId) != null,
        stranded: this.stranded.has(walletId)
      }))
    )
  }

  // -------------------------------------------------------------------------
  // The lease

  /**
   * Lends a free wallet, once for the request. A repeat has the same lease and
   * the same top-up, for as long as the lease is held.
   */
  async lease(body: LeaseLine['body']): Promise<Lease> {
    const key = `lease:${body.requestId}`
    const { ledger, requests } = this.parts
    return await requests.once<Lease>(key, body, {
      replay: () => {
        const known = ledger.state.leaseFor(key)
        if (known == null) return undefined
        checkSameBody(known.line.body, body)
        this.refuseOver(known)
        return undefined
      },
      make: async () => await this.lend(key, body)
    })
  }

  private async lend(key: string, body: LeaseLine['body']): Promise<Lease> {
    const { ledger, spender, stopping } = this.parts
    const { chain: chainName, currency, nativeAmount } = body
    const chain = this.chainOf(chainName)

    const known = ledger.state.leaseFor(key)
    const { lease, opened } =
      known == null
        ? await this.openFree(key, body)
        : {
            lease: known,
            opened: await stopping.whileRunning(
              async () => await this.open(chain, known.line.walletId)
            )
          }
    this.refuseOver(lease)

    const { id: leaseId, expiresAt } = lease.line
    let topUp: Payment | null = null
    if (currency != null && nativeAmount != null) {
      const { runId, lane, scenario, surface } = body
      const key = `topUp:${leaseId}`
      try {
        // Its key alone tells it: the lease has the rest of the request, and
        // the wallet can have another address since.
        topUp =
          paymentMade(ledger.state, key) ??
          (await spender.pay({
            purpose: 'topUp',
            key,
            leaseId,
            chain: chainName,
            currency,
            address: opened.address,
            nativeAmount,
            run: { runId, lane, scenario, surface }
          }))
      } catch (error) {
        // After a stop or a failure of the ledger this begins nothing, so a
        // repeat can go on with it:
        this.returnSoon(leaseId)
        throw error
      }
      this.refuseOver(lease)
    }
    // A wallet of Bitcoin's kind has another one now, and a repeat has the same:
    const { address = opened.address } =
      ledger.state.paymentFor(`topUp:${leaseId}`)?.line ?? {}
    const { walletType } = chain
    return { leaseId, walletType, ...opened, address, expiresAt, topUp }
  }

  /**
   * Enters a lease of the first free wallet that can be opened. One that cannot
   * must not keep the others from being lent.
   */
  private async openFree(
    key: string,
    body: LeaseLine['body']
  ): Promise<{ lease: LeaseState; opened: Opened }> {
    const { log, stopping } = this.parts
    const chain = this.chainOf(body.chain)
    const tokenId = chain.assets.get(body.currency ?? '')?.tokenId ?? null
    const failures = new Map<string, unknown>()
    for (;;) {
      const walletId = this.pick(body.chain, failures)
      try {
        const opened = await stopping.whileRunning(async () => {
          if (tokenId != null) await this.checkAccepts(walletId, body, tokenId)
          return await this.open(chain, walletId)
        })
        // From here to the top-up's place in the queue nothing else can run:
        const lease = this.claim(key, body, walletId)
        if (lease != null) return { lease, opened }
      } catch (error) {
        if (error instanceof Stopped) throw error
        // A refusal of the claim is about the pool, and not this wallet:
        if (error instanceof BudgetRefused) throw error
        if (error instanceof LedgerUnavailable) throw error
        failures.set(walletId, error)
        log(`Wallet ${walletId} cannot be lent: ${wordsOf(error)}`)
      }
    }
  }

  /** On some chains a wallet must say on the chain that it takes a token. */
  private async checkAccepts(
    walletId: string,
    { chain, currency }: LeaseLine['body'],
    tokenId: string
  ): Promise<void> {
    const wallet = await this.parts.engine.wallet(walletId)
    if (!wallet.unactivatedTokenIds.includes(tokenId)) return
    throw new Refusal(
      'blocked: no free spend wallet',
      `A free spend wallet on ${chain} does not accept ${currency} yet. A person must activate the token in it`
    )
  }

  /** A lane has a wallet until its return begins, and no longer. */
  private refuseOver({ line, stage }: LeaseState): void {
    if (stage !== 'held' || Date.parse(line.expiresAt) <= this.now()) {
      throw new Refusal('lease over', 'This lease has begun its return')
    }
  }

  /** The first free wallet but for those that failed, whose first error it is. */
  private pick(chainName: string, failures: Map<string, unknown>): string {
    for (const walletId of this.live(chainName).keys()) {
      if (
        !failures.has(walletId) &&
        this.isFree(chainName, walletId) &&
        !this.isDue(chainName, walletId)
      ) {
        return walletId
      }
    }
    const [failure]: unknown[] = [...failures.values()]
    if (failures.size > 0) throw failure
    throw new Refusal(
      'blocked: no free spend wallet',
      `Every spend wallet on ${chainName} is in use or due to be replaced`
    )
  }

  /** Reads what a lane needs to use a wallet, and counts the wallet. */
  private async open(chain: ChainConfig, walletId: string): Promise<Opened> {
    const { engine } = this.parts
    const [addresses, keys] = await Promise.all([
      engine.addresses(walletId),
      engine.rawPrivateKey(walletId),
      this.count(chain, walletId)
    ])
    const importText = importTextOf(chain.pluginId, keys)
    if (importText == null) {
      throw new EngineUnavailable('The engine gave no key to import')
    }
    remember(importText)
    if (addresses.length === 0) throw loading('The wallet has no address yet')
    return { address: addresses[0], importText }
  }

  /** Enters the lease, unless the wallet was taken or fell due meanwhile. */
  private claim(
    key: string,
    body: LeaseLine['body'],
    walletId: string
  ): LeaseState | undefined {
    const { budget, ledger } = this.parts
    if (!this.isFree(body.chain, walletId) || this.isDue(body.chain, walletId))
      return
    budget.checkCaps(0)
    ledger.append({
      kind: 'lease',
      key,
      body,
      walletId,
      expiresAt: new Date(this.now() + body.ttlMinutes * MINUTES).toISOString()
    })
    const lease = ledger.state.leaseFor(key)
    if (lease != null) this.time(lease)
    return lease
  }

  /** Has the return begin when the lease's time is over. */
  private time({ line }: LeaseState): void {
    const left = Date.parse(line.expiresAt) - this.now()
    if (left <= 0) {
      this.returnSoon(line.id)
      return
    }
    // A day at most, since a timer cannot count a month:
    const cancel = this.parts.clock.after(Math.min(left, DAYS), () => {
      this.timers.delete(line.id)
      const lease = this.parts.ledger.state.leases.get(line.id)
      if (lease?.stage === 'held') this.time(lease)
    })
    this.timers.set(line.id, cancel)
  }

  // -------------------------------------------------------------------------
  // The return

  /** Ends a lease, and answers what came home once all of it has. */
  async release(leaseId: string): Promise<Returned[]> {
    const { state } = this.parts.ledger
    const lease = state.leases.get(leaseId)
    if (lease == null) {
      throw new Refusal('unknown lease', 'There was never such a lease')
    }
    await this.giveBack(lease)
    return state
      .paymentsFrom(lease.line.walletId)
      .flatMap(({ line, sentTxid, void: gone }) => {
        if (line.leaseId !== leaseId || gone || sentTxid == null) return []
        const { nativeAmount, txid, feeMicros } = paymentOf(line, sentTxid)
        return [{ currency: line.currency, nativeAmount, txid, feeMicros }]
      })
  }

  /** The same, with nobody waiting. What stops it is left to the upkeep. */
  private returnSoon(leaseId: string): void {
    const lease = this.parts.ledger.state.leases.get(leaseId)
    if (lease == null) return
    this.giveBack(lease).catch((error: unknown) => {
      this.logStop(`The return of lease ${leaseId}`, error)
    })
  }

  private logStop(what: string, error: unknown): void {
    this.parts.log(`${what} stopped: ${wordsOf(error)}`)
  }

  /** Begins a lease's return, goes on with it, or joins the one under way. */
  private async giveBack(lease: LeaseState): Promise<void> {
    const { ledger, stopping } = this.parts
    const { id } = lease.line
    if (lease.stage === 'released') return
    let work = this.returns.get(id)
    if (work == null) {
      stopping.check()
      if (lease.stage === 'held') {
        ledger.append({ kind: 'returning', lease: id })
      }
      work = this.bringLeaseHome(lease.line).finally(() => {
        this.returns.delete(id)
      })
      this.returns.set(id, work)
    }
    await work
  }

  private async bringLeaseHome(line: LeaseLine): Promise<void> {
    const { ledger } = this.parts
    const { id: leaseId, walletId, body } = line
    const { chain: chainName, runId, lane, scenario, surface } = body
    const run = { runId, lane, scenario, surface }
    await this.bringHome({ chainName, walletId, leaseId, run }, () => {
      // First, so that no crash can leave a due wallet free:
      if (this.isDue(chainName, walletId)) {
        ledger.append({ kind: 'retiring', chain: chainName, walletId })
      }
      ledger.append({ kind: 'released', lease: leaseId })
    })
  }

  /**
   * Sends every token of a wallet and then its coin to the funding wallet, and
   * looks again until there is nothing to send. A token that the settings do
   * not name goes too, so that no wallet is lent or archived with one. `done`
   * runs in the same tick as the check that nothing is on its way out of the
   * wallet or to it. Answers how much of the coin stays.
   */
  private async bringHome(work: HomeWork, done?: () => void): Promise<string> {
    const { engine, holdings, ledger, spender, stopping } = this.parts
    const { chainName, walletId } = work
    const chain = this.chainOf(chainName)
    const { state } = ledger
    if (state.holdOn(walletId) != null) {
      throw new SpendRefused(
        'wallet on hold',
        'An earlier payment out of the wallet is not closed'
      )
    }
    const addresses = await stopping.whileRunning(async () => {
      const wallet = await engine.wallet(walletId)
      await holdings.enableTokens(chain, wallet)
      return await spender.addressesOf(wallet)
    })
    if (work.since != null) await spender.makeCurrent(walletId, work.since)
    const paidIn = (): number =>
      [...addresses].reduce((sum, to) => sum + state.paymentsTo(to).length, 0)

    const tokens: TokensHome = { sent: new Set(), rests: new Set() }
    for (;;) {
      const before = paidIn()
      const coinLeft = await this.sendTokens(work, tokens)
      // The coin last, since it pays for the tokens. What it leaves is seen
      // only by another look, as its amount can have been too low:
      if (await this.sendCoin(work)) continue
      this.stranded.delete(walletId)
      // The upkeep counts it too, and logs why it cannot:
      await this.count(chain, walletId).catch(() => {})
      // A payment that came in since may have been missed, so look again:
      if (spender.isClosed(walletId) && paidIn() === before) {
        done?.()
        return coinLeft
      }
    }
  }

  /** Sends one asset home. Answers false when there is none to send. */
  private async sendHome(
    { chainName, walletId, leaseId, run }: HomeWork,
    currency: string,
    { tokenId }: AssetConfig
  ): Promise<boolean> {
    const { engine, log, spender } = this.parts
    /** Only a current view can say that there is nothing. */
    const nothing = (): false => {
      if (spender.isCurrent(walletId)) return false
      throw loading("The wallet's balances are not current any more")
    }
    await spender.makeCurrent(walletId)
    if (tokenId != null) {
      const balances = await engine.balances(walletId)
      const balance = balances.find(item => item.tokenId === tokenId)
      if (balance == null) throw loading('The wallet shows no such token yet')
      if (balance.nativeAmount === '0') return nothing()
    }
    try {
      await spender.sendHome({
        purpose: 'return',
        leaseId,
        chain: chainName,
        currency,
        tokenId,
        walletId,
        run
      })
      return true
    } catch (error) {
      if (!cannotPay(error)) throw error
      nothing()
      if (tokenId == null) return false
      this.stranded.add(walletId)
      log(
        `The ${currency} of wallet ${walletId} cannot be sent home: its coin does not pay the fee. Send it some with fund`
      )
      throw new Refusal(
        'blocked: pool funds',
        `The wallet has too little of its coin to send its ${currency} home`
      )
    }
  }

  /**
   * Sends each token of a wallet home, once. One that cannot be sent holds up
   * no other token. It holds up the coin, which has to pay for it later.
   * Answers how much of the coin there is then.
   */
  private async sendTokens(
    work: HomeWork,
    tokens: TokensHome
  ): Promise<string> {
    const { holdings, ledger, log, stopping } = this.parts
    const { chainName, walletId, run } = work
    const chain = this.chainOf(chainName)
    const { sent, rests } = tokens
    const refused = new Map<string, unknown>()
    let coinLeft = '0'
    for (;;) {
      const held = await holdings.read(chain, walletId)
      const coin = held.find(({ tokenId }) => tokenId == null)
      coinLeft = coin?.nativeAmount ?? '0'
      const next = held.find(
        ({ tokenId }) =>
          tokenId != null && !rests.has(tokenId) && !refused.has(tokenId)
      )
      if (next?.tokenId == null) break
      const { tokenId, nativeAmount } = next
      const currency = currencyOf(chainName, chain, tokenId)
      if (sent.has(tokenId)) {
        if (!isRest(ledger.state, walletId, next)) {
          throw loading('The wallet still shows a token that was sent')
        }
        stopping.check()
        ledger.appendDust({
          chain: chainName,
          currency,
          nativeAmount,
          source: walletId,
          run
        })
        rests.add(tokenId)
        continue
      }
      try {
        await this.sendHome(work, tokenId)
        sent.add(tokenId)
      } catch (error) {
        const isFee = cannotPay(error)
        const isRefused = isNotAccepted(chain.pluginId, error)
        if (!isFee && !(error instanceof EngineRefused)) throw error
        // Only a current view can say that a balance cannot pay:
        if (isFee) this.checkCurrent(walletId)
        if (isFee || isRefused) {
          this.stranded.add(walletId)
          log(
            `The ${currency} of wallet ${walletId} cannot be sent home: ${
              isFee
                ? 'its coin does not pay the fee. Send it some with fund'
                : 'the funding wallet does not accept it. Activate the token there'
            }`
          )
        }
        refused.set(
          tokenId,
          isFee
            ? new Refusal(
                'blocked: pool funds',
                `The wallet has too little of its coin to send its ${currency} home`
              )
            : error
        )
      }
    }
    const [refusal]: unknown[] = [...refused.values()]
    if (refused.size > 0) throw refusal
    return coinLeft
  }

  /** Sends a wallet's coin home. Answers false when it has none to send. */
  private async sendCoin(work: HomeWork): Promise<boolean> {
    try {
      await this.sendHome(work, null)
      return true
    } catch (error) {
      if (!hasNothing(error)) throw error
      this.checkCurrent(work.walletId)
      return false
    }
  }

  private checkCurrent(walletId: string): void {
    if (!this.parts.spender.isCurrent(walletId)) {
      throw loading("The wallet's balances are not current any more")
    }
  }

  /** Sends one asset of a wallet home. */
  private async sendHome(
    { chainName, walletId, leaseId, run }: HomeWork,
    tokenId: string | null
  ): Promise<void> {
    await this.parts.spender.sendHome({
      purpose: 'return',
      leaseId,
      chain: chainName,
      currency: currencyOf(chainName, this.chainOf(chainName), tokenId),
      tokenId,
      walletId,
      run
    })
  }

  // -------------------------------------------------------------------------
  // The upkeep

  /**
   * One chain's work: its unfinished returns, then its retirements, one at a
   * time. One that fails is logged, and stops no other.
   */
  private async tend(chainName: string): Promise<void> {
    const { ledger, stopping } = this.parts
    const { state } = ledger
    const attempt = async (
      what: string,
      work: () => Promise<void>
    ): Promise<void> => {
      if (stopping.begun) return
      await work().catch((error: unknown) => {
        this.logStop(what, error)
      })
    }

    for (const lease of state.openLeases()) {
      const { id, body, expiresAt } = lease.line
      if (body.chain !== chainName) continue
      if (lease.stage === 'held' && Date.parse(expiresAt) > this.now()) continue
      await attempt(`The return of lease ${id}`, async () => {
        await this.giveBack(lease)
      })
    }

    for (const walletId of this.live(chainName).keys()) {
      if (!this.isFree(chainName, walletId)) continue
      await attempt(`The check of wallet ${walletId}`, async () => {
        // Its age counts also when its transactions cannot be read:
        await this.count(this.chainOf(chainName), walletId).catch(
          (error: unknown) => {
            this.logStop(`The count of wallet ${walletId}`, error)
          }
        )
        if (this.isFree(chainName, walletId) && this.isDue(chainName, walletId))
          ledger.append({ kind: 'retiring', chain: chainName, walletId })
      })
    }

    for (const [walletId, retirement] of state.retirements) {
      if (retirement.chain !== chainName || state.archived.has(walletId))
        continue
      // Its lease ends first, after a crash between the two entries:
      if (state.leaseOf(walletId) != null) continue
      await attempt(`The retirement of wallet ${walletId}`, async () => {
        await this.retire(chainName, walletId, retirement)
      })
    }
  }

  /** Goes on with a retirement: the replacement first, and later the archive. */
  private async retire(
    chainName: string,
    walletId: string,
    { replacement }: RetirementState
  ): Promise<void> {
    if (replacement == null) {
      await this.replace(chainName, walletId)
      return
    }
    // A lane's money can come in unseen until then, so no look that began
    // earlier will do. Each one reads all of the wallet's history:
    const doneAt = Date.parse(replacement.at) + ARCHIVE_AFTER_MS
    if (this.now() < doneAt) return
    const since = Math.max(doneAt, this.now() - LOOK_AGAIN_MS)
    await this.archive(chainName, walletId, since)
  }

  private async replace(chainName: string, walletId: string): Promise<void> {
    const { engine, ledger, maker, spender, stopping } = this.parts
    const chain = this.chainOf(chainName)
    const { activation, walletType } = chain
    const coin = [...chain.assets].find(([, { tokenId }]) => tokenId == null)
    if (activation == null || coin == null) {
      throw new OwnError('The settings have no activation for its replacement')
    }
    await this.bringHome({ chainName, walletId, leaseId: null, run: null })

    // The name and the key come from the old wallet, so both are found again:
    const order = { walletType, name: `spend-after-${walletId}` }
    const key = `activation:${walletId}`
    const paid = paymentMade(ledger.state, key)
    const { walletId: replacement } =
      paid == null
        ? await maker.make(order)
        : await this.walletPaid(order, ledger.state.paymentFor(key))
    const [address] = await stopping.whileRunning(async () => {
      await holdings.enableTokens(chain, await engine.wallet(replacement))
      return await engine.addresses(replacement)
    })
    if (address == null) throw loading('The replacement has no address yet')
    const { nativeAmount: reserve } =
      paid ??
      (await spender.pay({
        purpose: 'activation',
        key,
        leaseId: null,
        chain: chainName,
        currency: coin[0],
        address,
        nativeAmount: activation,
        run: null
      }))
    ledger.append({ kind: 'replaced', walletId, replacement, reserve })
  }

  /**
   * The replacement that has its activation. A creation that outlives the
   * service can leave two wallets with one name, and only one was paid.
   */
  private async walletPaid(
    order: WalletOrder,
    activation?: IntentState
  ): Promise<WalletSummary> {
    const { maker, spender, stopping } = this.parts
    const address = sameAddress(activation?.line.address ?? '')
    for (const wallet of await maker.named(order)) {
      const addresses = await stopping.whileRunning(
        async () => await spender.addressesOf(wallet)
      )
      if (addresses.has(address)) return wallet
    }
    throw loading(
      `No wallet ${order.name} has the address that its activation went to`
    )
  }

  /** Archives a replaced wallet, once a new look finds nothing to send. */
  private async archive(
    chainName: string,
    walletId: string,
    since: number
  ): Promise<void> {
    const { engine, holdings, ledger } = this.parts
    const chain = this.chainOf(chainName)
    const wallets = await engine.currencyWallets()
    // The engine may have archived it before its entry was written:
    if (isArchivedIn(wallets, walletId, chain.fundingWalletId)) {
      ledger.append({ kind: 'archived', walletId })
      return
    }
    const work = { chainName, walletId, leaseId: null, run: null, since }
    await holdings.archive(chain, walletId, await this.bringHome(work))
  }
}

const loading = (message: string): SpendRefused =>
  new SpendRefused('wallets loading', message)
