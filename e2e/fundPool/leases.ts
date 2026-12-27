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
import type { Budget } from './budget'
import type { AssetConfig, ChainConfig } from './config'
import {
  type Clock,
  type CurrencyWallets,
  type EngineClient,
  EngineRefused,
  EngineUnavailable
} from './engineClient'
import {
  dayOf,
  type IntentLine,
  type LeaseLine,
  type LeaseState,
  type Ledger,
  type RetirementState,
  sameAddress
} from './ledger'
import {
  checkSameBody,
  type Payment,
  paymentOf,
  type Requests
} from './requests'
import { Refusal } from './server'
import { messageOf, type Spender, SpendRefused } from './spend'
import type { Stopping } from './stopping'
import type { Upkeep } from './upkeep'
import { WalletMaker } from './walletMaker'

const MINUTES = 60 * 1000
const DAYS = 24 * 60 * MINUTES

/** A wallet with more transactions than this is due for retirement. */
const MAX_TRANSACTIONS = 200
/** And so is one that has been this many days in service. */
const MAX_DAYS = 90
/** Longer than an order on the XRP exchange lives. */
const ARCHIVE_AFTER_MS = 10 * MINUTES

/** The engine's and the spender's words for a balance that cannot pay. */
const CANNOT_PAY = new Set([
  'DUST_SPEND',
  'INSUFFICIENT_FUNDS',
  'nothing to send'
])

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
  /** Out of service, with a token that its coin cannot pay to send home. */
  stranded: boolean
}

/** All that a wallet holds, on its way to the funding wallet. */
interface HomeWork {
  chainName: string
  walletId: string
  leaseId: string | null
  run: IntentLine['run']
  /** Whether no earlier view of the wallet will do. */
  afresh?: true
}

export class Leases {
  private readonly maker: WalletMaker
  /** The returns under way, by lease. */
  private readonly returns = new Map<string, Promise<void>>()
  /** Each wallet's transactions, as last counted. */
  private readonly counts = new Map<string, number>()
  private readonly stranded = new Set<string>()

  constructor(
    private readonly parts: {
      chains: Map<string, ChainConfig>
      engine: EngineClient
      ledger: Ledger
      budget: Budget
      requests: Requests
      spender: Spender
      clock: Clock
      stopping: Stopping
      log: (line: string) => void
    }
  ) {
    this.maker = new WalletMaker(parts)
  }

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

  // -------------------------------------------------------------------------
  // The wallets

  private now(): number {
    return this.parts.clock.now().getTime()
  }

  private chainOf(name: string): ChainConfig {
    const chain = this.parts.chains.get(name)
    if (chain == null) throw new Error('The pool has no such chain')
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
          ([id, { chain }]) => chain === chainName && this.stranded.has(id)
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

    let lease = ledger.state.leaseFor(key)
    let opened: { address: string; importText: string }
    do {
      const walletId = lease?.line.walletId ?? this.pick(chainName)
      opened = await stopping.whileRunning(
        async () => await this.open(chain, walletId)
      )
      // From here to the top-up's place in the queue nothing else can run:
      lease ??= this.claim(key, body, walletId)
    } while (lease == null)
    this.refuseOver(lease)

    const { id: leaseId, expiresAt } = lease.line
    let topUp: Payment | null = null
    if (currency != null && nativeAmount != null) {
      const { runId, lane, scenario, surface } = body
      try {
        topUp = await spender.pay({
          purpose: 'topUp',
          key: `topUp:${leaseId}`,
          leaseId,
          chain: chainName,
          currency,
          address: opened.address,
          nativeAmount,
          run: { runId, lane, scenario, surface }
        })
      } catch (error) {
        // After a stop this begins nothing, so a repeat can go on with it:
        this.returnSoon(leaseId)
        throw error
      }
      this.refuseOver(lease)
    }
    const { walletType } = chain
    return { leaseId, walletType, ...opened, expiresAt, topUp }
  }

  /** A lane has a wallet until its return begins, and no longer. */
  private refuseOver({ line, stage }: LeaseState): void {
    if (stage !== 'held' || Date.parse(line.expiresAt) <= this.now()) {
      throw new Refusal('lease over', 'This lease has begun its return')
    }
  }

  private pick(chainName: string): string {
    for (const walletId of this.live(chainName).keys()) {
      if (this.isFree(chainName, walletId) && !this.isDue(chainName, walletId))
        return walletId
    }
    throw new Refusal(
      'blocked: no free spend wallet',
      `Every spend wallet on ${chainName} is in use or due to be replaced`
    )
  }

  /** Reads what a lane needs to use a wallet, and counts the wallet. */
  private async open(
    chain: ChainConfig,
    walletId: string
  ): Promise<{ address: string; importText: string }> {
    const { engine } = this.parts
    const [addresses, keys] = await Promise.all([
      engine.addresses(walletId),
      engine.rawPrivateKey(walletId),
      this.count(chain, walletId)
    ])
    const { pluginId } = chain
    const importText = keys[`${pluginId}Mnemonic`] ?? keys[`${pluginId}Key`]
    if (typeof importText !== 'string' || importText === '') {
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
    this.parts.clock.after(Math.min(left, DAYS), () => {
      const lease = this.parts.ledger.state.leases.get(line.id)
      if (lease?.stage === 'held') this.time(lease)
    })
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
    this.parts.log(`${what} stopped: ${messageOf(error)}`)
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
   * answers how many payments that took. `done` runs in the same tick as the
   * check that nothing is on its way out of the wallet or to it.
   */
  private async bringHome(work: HomeWork, done?: () => void): Promise<number> {
    const { engine, ledger, spender, stopping } = this.parts
    const { chainName, walletId } = work
    const chain = this.chainOf(chainName)
    const { state } = ledger
    if (state.holdOn(walletId) != null) {
      throw new SpendRefused(
        'wallet on hold',
        'An earlier payment out of the wallet is not closed'
      )
    }
    const { addresses, enabled } = await stopping.whileRunning(async () => ({
      enabled: await this.enableTokens(chain, walletId),
      addresses: new Set((await engine.addresses(walletId)).map(sameAddress))
    }))
    if (enabled || work.afresh === true) {
      await spender.makeCurrent(walletId, this.now())
    }
    const paidIn = (): number =>
      [...addresses].reduce((sum, to) => sum + state.paymentsTo(to).length, 0)

    // The coin last, since it pays for the tokens:
    const assets = [...chain.assets].sort(
      ([, a], [, b]) => Number(a.tokenId == null) - Number(b.tokenId == null)
    )
    let sent = 0
    for (;;) {
      const before = paidIn()
      for (const [currency, asset] of assets) {
        if (await this.sendHome(work, currency, asset)) sent += 1
      }
      this.stranded.delete(walletId)
      // The upkeep counts it too, so this may fail:
      await this.count(chain, walletId).catch(() => {})
      // A payment that came in since may have been missed, so look again:
      if (spender.isClosed(walletId, addresses) && paidIn() === before) {
        done?.()
        return sent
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
      const code =
        error instanceof EngineRefused
          ? error.engineCode
          : error instanceof SpendRefused
          ? error.code
          : ''
      if (!CANNOT_PAY.has(code)) throw error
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
   * Enables the chain's tokens, since one that is not has no balance to see.
   * Answers whether there were any to enable.
   */
  private async enableTokens(
    chain: ChainConfig,
    walletId: string
  ): Promise<boolean> {
    const { engine } = this.parts
    const { enabledTokenIds } = await engine.wallet(walletId)
    const missing = [...chain.assets.values()].flatMap(({ tokenId }) =>
      tokenId == null || enabledTokenIds.includes(tokenId) ? [] : [tokenId]
    )
    if (missing.length === 0) return false
    await engine.enableTokens(walletId, [...enabledTokenIds, ...missing])
    return true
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
        await this.count(this.chainOf(chainName), walletId).catch(() => {})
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
    } else if (this.now() - Date.parse(replacement.at) >= ARCHIVE_AFTER_MS) {
      await this.archive(chainName, walletId)
    }
  }

  private async replace(chainName: string, walletId: string): Promise<void> {
    const { engine, ledger, spender, stopping } = this.parts
    const chain = this.chainOf(chainName)
    const { activation, walletType } = chain
    const coin = [...chain.assets].find(([, { tokenId }]) => tokenId == null)
    if (activation == null || coin == null) {
      throw new Error('The settings have no activation for its replacement')
    }
    await this.bringHome({ chainName, walletId, leaseId: null, run: null })

    // The name and the key come from the old wallet, so both are found again:
    const replacement = await this.maker.make({
      walletType,
      name: `spend-after-${walletId}`
    })
    const [address] = await stopping.whileRunning(async () => {
      await this.enableTokens(chain, replacement)
      return await engine.addresses(replacement)
    })
    if (address == null) throw loading('The replacement has no address yet')
    await spender.pay({
      purpose: 'activation',
      key: `activation:${walletId}`,
      leaseId: null,
      chain: chainName,
      currency: coin[0],
      address,
      nativeAmount: activation,
      run: null
    })
    ledger.append({
      kind: 'replaced',
      walletId,
      replacement,
      reserve: activation
    })
  }

  /** Archives a replaced wallet, once a fresh look finds nothing to send. */
  private async archive(chainName: string, walletId: string): Promise<void> {
    const { engine, ledger, stopping } = this.parts
    if (!(await this.isArchived(chainName, walletId))) {
      // A lane's money can come in unseen, so no earlier view will do:
      const sent = await this.bringHome({
        chainName,
        walletId,
        leaseId: null,
        run: null,
        afresh: true
      })
      if (sent > 0) return
      stopping.check()
      await engine.setArchived(walletId, true)
    }
    ledger.append({ kind: 'archived', walletId })
  }

  /**
   * Whether the engine archived a wallet before its entry was written. The
   * list holds every wallet that is not, once the account is the pool's.
   */
  private async isArchived(
    chainName: string,
    walletId: string
  ): Promise<boolean> {
    const { currencyWallets, unloadedWallets } =
      await this.parts.engine.currencyWallets()
    const loaded = currencyWallets.map(wallet => wallet.walletId)
    return (
      loaded.includes(this.chainOf(chainName).fundingWalletId) &&
      !loaded.includes(walletId) &&
      unloadedWallets.every(wallet => wallet.walletId !== walletId)
    )
  }
}

const loading = (message: string): SpendRefused =>
  new SpendRefused('wallets loading', message)
