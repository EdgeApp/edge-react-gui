// Brings home what is left on the keys that a run gave up: a folder of them in
// one call.
//
//   - A lone WIF is swept. Every other key becomes a wallet of the pool's own
//     account, is emptied and is archived, so no later recovery syncs it.
//   - The caller deletes a key once it hears `recovered`, `empty` or `dust`. So
//     each of them needs a current view and one of the engine's exact answers.
//     Anything else is `failed`, and the next call goes on with the same key.
//   - A key is a secret. It goes to the engine and nowhere else: the ledger and
//     the wallet's name have only its hash.

import { createHash } from 'node:crypto'

import type { ChainConfig } from './config'
import {
  type Clock,
  type EngineClient,
  EngineRefused,
  type WalletSummary
} from './engineClient'
import { type IntentLine, type Ledger, LedgerUnavailable } from './ledger'
import type { Payment, Requests } from './requests'
import { Refusal, refusalOf } from './server'
import { cannotPay, messageOf, type Spender, SpendRefused } from './spend'
import { Stopped, type Stopping } from './stopping'
import type { Upkeep } from './upkeep'
import { importTextOf, type WalletMaker } from './walletMaker'

const MINUTES = 60 * 1000
const DAYS = 24 * 60 * MINUTES

/** No step of a call starts later than this into it. */
const STEPS_MS = 30 * MINUTES
/** The one wait for all the folder's wallets. */
const WAIT_MS = 10 * MINUTES
/** A day more than the caller goes on trying. */
const ARCHIVE_AFTER_MS = 4 * DAYS

const NAME = 'recover-'

/** One key, as the run that made it kept it. */
export interface KeyFile {
  /** The caller's own name for it. */
  name: string
  walletType: string
  /** A wallet's private keys, as its plugin keeps them. */
  privateKeys?: Record<string, unknown>
  /** One address's private key, of a chain with coins. */
  wif?: string
}

export interface Folder {
  folder: string
  keys: KeyFile[]
  run: NonNullable<IntentLine['run']>
}

export interface KeyResult {
  name: string
  outcome: 'recovered' | 'empty' | 'dust' | 'failed'
  /** Only when it failed. */
  reason?: string
  sent: Array<{ currency: string } & Omit<Payment, 'id'>>
  /** What is too small to send. Null where the engine does not say it. */
  dust: Array<{ currency: string; nativeAmount: string | null }>
}

/** What a key failed for, when it is this file that says so. */
class KeyFailed extends Error {}

const outOfTime = (): KeyFailed => new KeyFailed('out of time')

/** One key of a folder on its way home. */
interface Job {
  chainName: string
  chain: ChainConfig
  run: Folder['run']
  /** Undefined for a WIF. */
  privateKeys?: Record<string, unknown>
  /** The WIF, or what the wallet is imported from. */
  secret: string
  keyHash: string
  /** Its wallet, once it has one. */
  walletId?: string
  /** The tokens whose fee it was given the coin for. */
  toppedUp: Set<string>
  sent: KeyResult['sent']
  dust: KeyResult['dust']
  /** Nothing is left to send. Until then its key has failed. */
  over: boolean
  /** Why it failed. Nothing more is done with it in this call. */
  reason?: string
}

export class Recoveries {
  /** The keys being worked on, by hash. */
  private readonly busy = new Set<string>()

  constructor(
    private readonly parts: {
      chains: Map<string, ChainConfig>
      engine: EngineClient
      ledger: Ledger
      requests: Requests
      spender: Spender
      /** The one of the whole service. */
      maker: WalletMaker
      clock: Clock
      stopping: Stopping
      log: (line: string) => void
    }
  ) {}

  start(upkeep: Upkeep): void {
    upkeep.start('Recovery wallets', async () => {
      await this.tidy()
    })
  }

  /**
   * Recovers a folder's keys, and answers how each one ended. A repeat joins
   * the call that is under way, if it has the same keys.
   */
  async recover(folder: Folder): Promise<KeyResult[]> {
    const { keys } = folder
    return await this.parts.requests.once(
      `recover:${folder.folder}`,
      { keys },
      {
        replay: () => undefined,
        make: async () => await this.recoverAll(folder)
      }
    )
  }

  private now(): number {
    return this.parts.clock.now().getTime()
  }

  // -------------------------------------------------------------------------
  // The folder

  private async recoverAll({ keys, run }: Folder): Promise<KeyResult[]> {
    const lastStart = this.now() + STEPS_MS
    /** Comes before every step, each of which has a limit of its own. */
    const checkTime = (): void => {
      if (this.now() > lastStart) throw outOfTime()
    }

    const jobs = new Map<string, Job>()
    const results = keys.map(key => {
      const job = this.jobOf(key, run)
      if (typeof job === 'string') {
        return (): KeyResult => failed(key.name, job)
      }
      // The same key twice has one end, with its payments told once:
      const id = JSON.stringify([job.keyHash, formatOf(job.privateKeys)])
      const first = jobs.get(id)
      if (first == null) jobs.set(id, job)
      return (): KeyResult => resultOf(key.name, first ?? job, first != null)
    })

    const claimed: Job[] = []
    try {
      for (const job of jobs.values()) {
        if (this.busy.has(job.keyHash)) {
          job.reason = 'busy'
        } else {
          this.busy.add(job.keyHash)
          claimed.push(job)
        }
      }
      await this.work(claimed, checkTime)
    } finally {
      for (const { keyHash } of claimed) this.busy.delete(keyHash)
    }
    return results.map(result => result())
  }

  /** What there is to do for a key, or why nothing can be done. */
  private jobOf(key: KeyFile, run: Folder['run']): Job | string {
    const { walletType, privateKeys, wif } = key
    const found = this.chainOfType(walletType)
    if (found == null) return 'not a wallet type of the pool'
    const [chainName, chain] = found
    const secret = wif ?? importTextOf(chain.pluginId, privateKeys ?? {})
    if (secret == null) return 'no seed or key to import'
    // With the chain, since one seed can be a wallet on several:
    const keyHash = createHash('sha256')
      .update(JSON.stringify([chain.pluginId, secret]))
      .digest('hex')
    return {
      chainName,
      chain,
      run,
      privateKeys: wif == null ? privateKeys : undefined,
      secret,
      keyHash,
      toppedUp: new Set(),
      sent: [],
      dust: [],
      over: false
    }
  }

  private chainOfType(walletType: string): [string, ChainConfig] | undefined {
    return [...this.parts.chains].find(
      ([, chain]) => chain.walletType === walletType
    )
  }

  private async work(jobs: Job[], checkTime: () => void): Promise<void> {
    const { spender } = this.parts
    const made = new Set<string>()
    const imports = jobs.filter(({ privateKeys }) => privateKeys != null)
    for (const job of imports) {
      await this.attempt(job, async () => {
        checkTime()
        await this.import(job, made, checkTime)
      })
    }

    const waiting = imports.filter(({ reason }) => reason == null)
    for (const job of waiting) {
      await this.attempt(job, async () => {
        checkTime()
      })
    }
    const ready = waiting.filter(({ reason }) => reason == null)
    if (ready.length > 0) {
      await spender.makeAllCurrent({
        walletIds: ready.map(walletOf),
        made,
        limitMs: WAIT_MS,
        prepare: async wallet => await this.enableTokens(wallet)
      })
    }
    // One whose view is lost after this is read again at its turn:
    const read = new Set(ready.filter(job => spender.isCurrent(walletOf(job))))

    for (const job of jobs) {
      await this.attempt(job, async () => {
        if (job.privateKeys == null) {
          checkTime()
          await this.sweep(job)
        } else if (read.has(job)) {
          await this.bringHome(job, checkTime)
        } else {
          throw loading('The wallet did not read the chain in time')
        }
        job.over = true
      })
    }
    await this.archiveAll(
      imports.filter(({ reason }) => reason == null),
      checkTime
    )
  }

  /** Works on a key that has not failed. Its failure stops no other key. */
  private async attempt(job: Job, work: () => Promise<void>): Promise<void> {
    if (job.reason != null) return
    try {
      await work()
    } catch (error) {
      // These two end the whole call:
      if (error instanceof Stopped || error instanceof LedgerUnavailable) {
        throw error
      }
      const refusal = error instanceof KeyFailed ? undefined : refusalOf(error)
      job.reason =
        error instanceof KeyFailed
          ? error.message
          : refusal?.code ?? 'internal error'
      // Not the words of an error that nobody foresaw: they can quote a value.
      const words = refusal == null ? job.reason : messageOf(error)
      this.parts.log(
        `A recovery on ${job.chainName} failed${
          job.walletId == null ? '' : ` for wallet ${job.walletId}`
        }: ${words}`
      )
    }
  }

  // -------------------------------------------------------------------------
  // A key's wallet

  /**
   * Has the pool's account hold the key's wallet: the one an earlier call made
   * from it, or a new one.
   */
  private async import(
    job: Job,
    made: Set<string>,
    checkTime: () => void
  ): Promise<void> {
    const { engine, ledger, maker, stopping } = this.parts
    const { chainName, chain, keyHash, secret } = job
    const { state } = ledger
    const known = state.recoveries.get(keyHash)
    if (known == null) {
      const { walletId, isNew } = await maker.make({
        walletType: chain.walletType,
        name: NAME + keyHash,
        imported: { pluginId: chain.pluginId, importText: secret },
        onTurn: checkTime
      })
      job.walletId = walletId
      if (isNew) made.add(walletId)
    } else {
      const { walletId } = known
      job.walletId = walletId
      this.refuseHold(walletId)
      // Also when no entry says that it is archived: a crash can come between.
      await stopping.whileRunning(async () => {
        await engine.setArchived(walletId, false)
      })
    }
    const walletId = walletOf(job)
    if (known == null || state.archived.has(walletId)) {
      ledger.append({ kind: 'imported', chain: chainName, walletId, keyHash })
    }

    const stored = formatOf(await engine.rawPrivateKey(walletId))
    if (!isSameFormat(formatOf(job.privateKeys), stored)) {
      // It has other addresses than the key's own, and no retry can mend that:
      await this.archive(walletId).catch((error: unknown) => {
        this.logLeft(walletId, error)
      })
      throw new KeyFailed('the import has another format or coin type')
    }
  }

  /**
   * Enables the chain's tokens, and any that a wallet turns out to hold.
   * Answers whether there were any, since their balances are not read yet.
   */
  private async enableTokens(wallet: WalletSummary): Promise<boolean> {
    const { walletId, type, enabledTokenIds, detectedTokenIds } = wallet
    const chain = this.chainOfType(type)?.[1]
    const wanted = new Set(enabledTokenIds)
    for (const { tokenId } of chain?.assets.values() ?? []) {
      if (tokenId != null) wanted.add(tokenId)
    }
    for (const tokenId of detectedTokenIds) wanted.add(tokenId)
    if (wanted.size === enabledTokenIds.length) return false
    await this.parts.engine.enableTokens(walletId, [...wanted])
    return true
  }

  private refuseHold(source: string): void {
    if (this.parts.ledger.state.holdOn(source) != null) {
      throw new SpendRefused(
        'wallet on hold',
        'An earlier payment of the key is not closed'
      )
    }
  }

  // -------------------------------------------------------------------------
  // The money

  /** What a chain's asset is called, also one the pool has no name for. */
  private currencyOf(
    { chainName, chain }: Job,
    tokenId: string | null
  ): string {
    const named = [...chain.assets].find(
      ([, asset]) => asset.tokenId === tokenId
    )
    return (
      named?.[0] ?? (tokenId == null ? chainName : `${chainName}/${tokenId}`)
    )
  }

  private enterSent(job: Job, currency: string, payment: Payment): void {
    const { nativeAmount, txid, feeNative, feeMicros } = payment
    job.sent.push({ currency, nativeAmount, txid, feeNative, feeMicros })
    // Sent and not saved: it may still not be what the chain has.
    this.refuseHold(job.walletId ?? job.keyHash)
  }

  private enterDust(job: Job, nativeAmount: string | null): void {
    const { chainName, walletId, keyHash, run } = job
    const currency = this.currencyOf(job, null)
    this.parts.stopping.check()
    this.parts.ledger.append({
      kind: 'dust',
      chain: chainName,
      currency,
      nativeAmount,
      source: walletId ?? keyHash,
      run
    })
    job.dust.push({ currency, nativeAmount })
  }

  /** Sweeps a lone key. Two of the engine's answers say that it is done with. */
  private async sweep(job: Job): Promise<void> {
    const { chainName: chain, secret, keyHash, run } = job
    const currency = this.currencyOf(job, null)
    try {
      const paid = await this.parts.spender.sweep({
        chain,
        currency,
        privateKeys: [secret],
        keyHash,
        run
      })
      this.enterSent(job, currency, paid)
    } catch (error) {
      if (
        !(error instanceof EngineRefused) ||
        error.route !== 'sweepPrivateKeys'
      ) {
        throw error
      }
      const { engineCode, engineMessage } = error
      if (
        engineCode === 'INTERNAL_ERROR' &&
        engineMessage === 'Private key has no funds'
      ) {
        return
      }
      if (engineCode !== 'INSUFFICIENT_FUNDS') throw error
      this.enterDust(job, null)
    }
  }

  /**
   * Sends every token of a wallet and then its coin to the funding wallet. It
   * is over when the coin is sent or cannot be, or when nothing is left.
   */
  private async bringHome(job: Job, checkTime: () => void): Promise<void> {
    const { spender, log } = this.parts
    const { chainName, run } = job
    const walletId = walletOf(job)
    for (;;) {
      checkTime()
      const held = await this.holdingsOf(walletId)
      // The coin last, since it pays for the tokens:
      const next = held.find(({ tokenId }) => tokenId != null) ?? held[0]
      if (next == null) return
      const { tokenId, nativeAmount } = next
      const currency = this.currencyOf(job, tokenId)
      try {
        checkTime()
        const paid = await spender.sendHome({
          purpose: 'recovery',
          leaseId: null,
          chain: chainName,
          currency,
          tokenId,
          walletId,
          run
        })
        this.enterSent(job, currency, paid)
        if (tokenId == null) return
        continue
      } catch (error) {
        if (!cannotPay(error)) throw error
        // Only a current view can say so:
        if (!spender.isCurrent(walletId)) {
          throw loading("The wallet's balances are not current any more")
        }
        if (tokenId == null) {
          // The engine named an amount and then refused it, which says nothing:
          if (
            error instanceof EngineRefused &&
            error.route !== 'getMaxSpendable'
          ) {
            throw error
          }
          // What a coin leaves behind, as a chain's reserve, is no news:
          if (job.sent.every(sent => sent.currency !== currency)) {
            this.enterDust(job, nativeAmount)
          }
          return
        }
      }
      if (job.toppedUp.has(tokenId)) {
        log(
          `The ${currency} of wallet ${walletId} cannot be sent home: its coin does not pay the fee. Send it some with fund`
        )
        throw new Refusal(
          'blocked: pool funds',
          `The wallet has too little of its coin to send its ${currency} home`
        )
      }
      checkTime()
      await this.topUp(job, tokenId)
      job.toppedUp.add(tokenId)
    }
  }

  /** What a wallet holds, from a view that is current all the while. */
  private async holdingsOf(
    walletId: string
  ): Promise<Array<{ tokenId: string | null; nativeAmount: string }>> {
    const { engine, spender, stopping } = this.parts
    for (;;) {
      await spender.makeCurrent(walletId)
      const read = await stopping.whileRunning(async () => {
        const balances = await engine.balances(walletId)
        const wallet = await engine.wallet(walletId)
        return { balances, wallet, enabled: await this.enableTokens(wallet) }
      })
      if (read.enabled) {
        await spender.makeCurrent(walletId, this.now())
        continue
      }
      const { balances, wallet } = read
      const shown = new Set(balances.map(({ tokenId }) => tokenId))
      if (
        wallet.syncStatus.totalRatio !== 1 ||
        !spender.isCurrent(walletId) ||
        ![null, ...wallet.enabledTokenIds].every(id => shown.has(id))
      ) {
        throw loading("The wallet's balances are not all read")
      }
      return balances.filter(({ nativeAmount }) => nativeAmount !== '0')
    }
  }

  /** Gives a wallet the coin for a token's fee: once for the key and token. */
  private async topUp(job: Job, tokenId: string): Promise<void> {
    const { engine, ledger, spender, stopping } = this.parts
    const { chainName, chain, keyHash, run } = job
    const key = `feeCoinTopUp:${keyHash}:${tokenId}`
    // One made before the settings changed is still the one:
    const nativeAmount =
      ledger.state.paymentFor(key)?.line.nativeAmount ?? chain.feeCoinTopUp
    if (nativeAmount == null) {
      throw new Refusal(
        'blocked: pool funds',
        `The settings have no feeCoinTopUp on ${chainName}`
      )
    }
    const [address] = await stopping.whileRunning(
      async () => await engine.addresses(walletOf(job))
    )
    if (address == null) throw loading('The wallet has no address yet')
    await spender.pay({
      purpose: 'feeCoinTopUp',
      key,
      leaseId: null,
      chain: chainName,
      currency: this.currencyOf(job, null),
      address,
      nativeAmount,
      run
    })
  }

  // -------------------------------------------------------------------------
  // The archive

  /**
   * Archives the wallets of the keys that are done with. One that sent
   * something is first seen to hold nothing more, once its payments are
   * confirmed. One that is not by then is left to the next call or the upkeep.
   */
  private async archiveAll(jobs: Job[], checkTime: () => void): Promise<void> {
    const { spender } = this.parts
    const inTime = (): boolean => {
      try {
        checkTime()
        return true
      } catch {
        return false
      }
    }
    if (!inTime()) return
    const seen = await Promise.all(
      jobs.map(async job => {
        try {
          await spender.makeCurrent(walletOf(job))
          return true
        } catch (error) {
          if (error instanceof Stopped) throw error
          this.logLeft(walletOf(job), error)
          return false
        }
      })
    )
    for (const [i, job] of jobs.entries()) {
      if (!seen[i] || !inTime()) continue
      // What came in since the last look is sent too, or the key has failed:
      await this.attempt(job, async () => {
        if (job.sent.length > 0) await this.bringHome(job, checkTime)
      })
      const walletId = walletOf(job)
      if (job.reason != null || !inTime()) continue
      // Not one that has a payment on its way again:
      if (!spender.isCurrent(walletId)) continue
      await this.archive(walletId).catch((error: unknown) => {
        this.logLeft(walletId, error)
      })
    }
  }

  private async archive(walletId: string): Promise<void> {
    const { engine, ledger, stopping } = this.parts
    stopping.check()
    await engine.setArchived(walletId, true)
    ledger.append({ kind: 'archived', walletId })
  }

  private logLeft(walletId: string, error: unknown): void {
    this.parts.log(`Wallet ${walletId} is not archived: ${messageOf(error)}`)
  }

  /**
   * The upkeep's part. Enters the wallets that a crash left with no entry, and
   * archives those that no call has finished in four days. The ledger keeps
   * their ids, so a later call has the same ones back.
   */
  private async tidy(): Promise<void> {
    const { engine, ledger, stopping } = this.parts
    const { state } = ledger
    const { currencyWallets } = await engine.currencyWallets()
    for (const { walletId, name, type } of currencyWallets) {
      if (name?.startsWith(NAME) !== true) continue
      const keyHash = name.slice(NAME.length)
      const [chain] = this.chainOfType(type) ?? []
      const known = state.recoveries.get(keyHash)
      if (
        chain == null ||
        !/^[0-9a-f]{64}$/.test(keyHash) ||
        this.busy.has(keyHash) ||
        (known != null &&
          (known.walletId !== walletId || !state.archived.has(walletId)))
      ) {
        continue
      }
      stopping.check()
      ledger.append({ kind: 'imported', chain, walletId, keyHash })
    }

    for (const [keyHash, { walletId, importedAt }] of state.recoveries) {
      if (
        state.archived.has(walletId) ||
        this.busy.has(keyHash) ||
        state.holdOn(walletId) != null ||
        this.now() - Date.parse(importedAt) < ARCHIVE_AFTER_MS
      ) {
        continue
      }
      // So that no call works on it meanwhile:
      this.busy.add(keyHash)
      try {
        await this.archive(walletId)
      } catch (error) {
        this.logLeft(walletId, error)
      } finally {
        this.busy.delete(keyHash)
      }
    }
  }
}

const loading = (message: string): SpendRefused =>
  new SpendRefused('wallets loading', message)

function walletOf({ walletId }: Job): string {
  if (walletId == null) throw new Error('The key has no wallet')
  return walletId
}

/** What decides a UTXO wallet's addresses beside its seed. */
const formatOf = (
  keys: Record<string, unknown> = {}
): { format: unknown; coinType: unknown } => ({
  format: keys.format ?? null,
  coinType: keys.coinType ?? null
})

/** A key with no coin type has the chain's own, as every import has. */
const isSameFormat = (
  wanted: ReturnType<typeof formatOf>,
  stored: ReturnType<typeof formatOf>
): boolean =>
  wanted.format === stored.format &&
  (wanted.coinType == null || wanted.coinType === stored.coinType)

const failed = (name: string, reason: string): KeyResult => ({
  name,
  outcome: 'failed',
  reason,
  sent: [],
  dust: []
})

function resultOf(name: string, job: Job, isAgain: boolean): KeyResult {
  const { sent, dust } = job
  const reason = job.reason ?? (job.over ? undefined : 'internal error')
  const outcome =
    reason != null
      ? 'failed'
      : sent.length > 0
      ? 'recovered'
      : dust.length > 0
      ? 'dust'
      : 'empty'
  const result: KeyResult = isAgain
    ? { name, outcome, sent: [], dust: [] }
    : { name, outcome, sent, dust }
  if (reason != null) result.reason = reason
  return result
}
