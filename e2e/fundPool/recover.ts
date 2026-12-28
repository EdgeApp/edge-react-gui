// Brings home what is left on the keys that a run gave up: a folder of them in
// one call.
//
//   - A lone WIF is swept. Every other key becomes a wallet of the pool's own
//     account, is emptied and is archived, so no later recovery syncs it.
//   - The caller deletes a key once it hears `recovered`, `empty` or `dust`. So
//     each of them needs a current view and one of the engine's exact answers.
//     Anything else is `failed`, and the next call goes on with the same key.
//   - An old view hides what came in while the nodes were away. `close` has the
//     one rule against that.
//   - Nobody else has a lone WIF, so it is `recovered` only when its sweep is
//     in a block. The account keeps every wallet's key, so a payment out of
//     one that never lands is found again before the wallet is archived.
//   - A key is a secret. It goes to the engine and nowhere else: the ledger and
//     the wallet's name have only its hash.

import { createHash } from 'node:crypto'

import type { ChainConfig } from './config'
import {
  type Balance,
  type Clock,
  type EngineClient,
  EngineRefused,
  isArchivedIn,
  type PrivateKeys
} from './engineClient'
import { OwnError, wordsOf } from './errors'
import { CameIn, currencyOf, type Holdings, isRest } from './holdings'
import { type IntentLine, type Ledger, LedgerUnavailable } from './ledger'
import { KEY_IS_EMPTY } from './plugins'
import { type Payment, paymentMade, type Requests } from './requests'
import type { KeyFile } from './routes'
import { Refusal, refusalOf } from './server'
import {
  cannotPay,
  hasNothing,
  isNotAccepted,
  READ_MS,
  type Spender,
  SpendRefused,
  type ViewsOrder
} from './spend'
import { Stopped, type Stopping } from './stopping'
import type { Upkeep } from './upkeep'
import { importTextOf, type WalletMaker } from './walletMaker'

const MINUTES = 60 * 1000
const DAYS = 24 * 60 * MINUTES

/** No step of a call starts later than this into it. */
const STEPS_MS = 30 * MINUTES
/** One wait for all of the folder's wallets that have to be read. */
const WAIT_MS = 10 * MINUTES
/** The one wait of a call for what it sent to be in a block. */
const SENT_MS = 3 * MINUTES
/**
 * How long after the end of a wallet's reading its view can still say that the
 * wallet holds nothing to send. `close` has the rule.
 */
const FRESH_MS = 1 * MINUTES
/**
 * No step of the upkeep's pass, which nobody waits for, starts later than this
 * into it. It covers the longest reading there is, twice. The wait in line
 * comes out of the rest, and a wallet that it makes late is looked at again an
 * hour later.
 */
const TIDY_MS = 2 * READ_MS + STEPS_MS
/** A day more than the caller goes on trying. */
const ARCHIVE_AFTER_MS = 4 * DAYS
/** Until the upkeep looks again at a wallet that it could not archive. */
const LOOK_AGAIN_MS = 60 * MINUTES
/** The same for one that is in the archive, which only a person ends. */
const NAME_AGAIN_MS = 1 * DAYS

const NAME = 'recover-'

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
class KeyFailed extends OwnError {}

const outOfTime = (): KeyFailed => new KeyFailed('out of time')

/** One key of a folder on its way home. */
interface Job {
  chainName: string
  chain: ChainConfig
  /** Null for the upkeep's own work. */
  run: IntentLine['run']
  /** A lone key. Every other one has a wallet. */
  wif?: string
  /** What its wallet is imported from, when it may not have one yet. */
  source?: { importText: string; format: ReturnType<typeof formatOf> }
  keyHash: string
  /** Its wallet, once it has one. */
  walletId?: string
  /** The tokens whose fee it was given the coin for. */
  toppedUp: Set<string>
  /** Whether one of those payments was made for it in this call. */
  isPaid?: true
  /** The tokens that came back as next to nothing, which stays. */
  rests: Set<string>
  /** The currency that is being sent home. */
  sending?: string
  sent: KeyResult['sent']
  dust: KeyResult['dust']
  /** What the last look did not send, until that is told as dust. */
  left?: Balance[]
  /** How much of the coin the last look left, if there was none to send. */
  coinLeft?: string
  /** Nothing is left to send. Until then its key has failed. */
  over: boolean
  /** Why it failed. Nothing more is done with it in this call. */
  reason?: string
}

export class Recoveries {
  /** The keys being worked on, by hash. */
  private readonly busy = new Set<string>()
  /** When the upkeep looks again at a wallet, by its id. */
  private readonly lookAgainAt = new Map<string, number>()
  /** The end of the last turn in line, by its funding wallet. */
  private readonly lastSends = new Map<string, Promise<void>>()

  constructor(
    private readonly parts: {
      chains: Map<string, ChainConfig>
      engine: EngineClient
      ledger: Ledger
      requests: Requests
      spender: Spender
      holdings: Holdings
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

  /** Comes before every step, each of which has a limit of its own. */
  private timeLimit(limitMs = STEPS_MS): () => void {
    const lastStart = this.now() + limitMs
    return () => {
      if (this.now() > lastStart) throw outOfTime()
    }
  }

  private async recoverAll({ keys, run }: Folder): Promise<KeyResult[]> {
    const checkTime = this.timeLimit()
    const jobs = new Map<string, Job>()
    const results = keys.map(key => {
      const job = this.jobOf(key, run)
      if (typeof job === 'string') {
        return (): KeyResult => failed(key.name, job)
      }
      // The same key twice has one end, with its payments told once:
      const id = JSON.stringify([job.keyHash, job.source?.format])
      const first = jobs.get(id)
      if (first == null) jobs.set(id, job)
      return (): KeyResult => resultOf(key.name, first ?? job, first != null)
    })

    // One key can be here with several formats, of which one is its wallet's.
    // They share that wallet, so each has a round of its own:
    const claimed = new Map<string, Job[]>()
    for (const job of jobs.values()) {
      if (this.busy.has(job.keyHash)) {
        job.reason = 'busy'
      } else {
        const same = claimed.get(job.keyHash) ?? []
        claimed.set(job.keyHash, [...same, job])
      }
    }
    for (const keyHash of claimed.keys()) this.busy.add(keyHash)
    const all = [...claimed.values()]
    try {
      for (let round = 0; all.some(same => same.length > round); ++round) {
        await this.work(
          all.flatMap(same => same.slice(round, round + 1)),
          checkTime
        )
      }
    } catch (error) {
      // What was sent before the end, or may have been, has to be told:
      const hasMoved = all
        .flat()
        .some(
          ({ sent, isPaid, reason }) =>
            sent.length > 0 || isPaid === true || reason === 'unresolved'
        )
      if (!endsAll(error) || !hasMoved) throw error
      for (const job of all.flat()) {
        if (!job.over) job.reason ??= error.code
      }
    } finally {
      for (const keyHash of claimed.keys()) this.busy.delete(keyHash)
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
      wif,
      source:
        wif == null
          ? { importText: secret, format: formatOf(privateKeys) }
          : undefined,
      keyHash,
      toppedUp: new Set(),
      rests: new Set(),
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

  private async work(
    jobs: Job[],
    checkTime: () => void,
    limits = { waitMs: WAIT_MS, sentMs: SENT_MS }
  ): Promise<void> {
    const made = new Set<string>()
    const wallets = jobs.filter(({ wif }) => wif == null)
    for (const job of wallets) {
      const { source } = job
      if (source == null) continue
      await this.attempt(job, async () => {
        checkTime()
        await this.import(job, source, made, checkTime)
      })
    }

    // What an earlier call began to read will do to send money home:
    await this.empty(jobs, made, checkTime, limits.waitMs)
    const open = wallets.filter(({ reason }) => reason == null)
    await this.lookAfterSends(
      open.filter(({ sent }) => sent.length > 0),
      checkTime,
      limits.sentMs
    )
    // The last of all, so that none of them waits for another one's payment:
    await this.closeAll(
      open.filter(({ reason, coinLeft }) => reason == null && coinLeft != null),
      checkTime,
      limits.waitMs
    )
    // One that is done with, and whose wallet stays, tells that all the same:
    for (const job of open) {
      await this.attempt(job, async () => {
        if (job.left != null) this.enterLeft(job, job.left)
      })
    }
  }

  /** Has the wallets read in one wait, and brings home what each key holds. */
  private async empty(
    jobs: Job[],
    made: ReadonlySet<string>,
    checkTime: () => void,
    limitMs: number
  ): Promise<void> {
    const waiting = jobs.filter(
      ({ wif, reason }) => wif == null && reason == null
    )
    for (const job of waiting) {
      await this.attempt(job, async () => {
        checkTime()
      })
    }
    const ready = waiting.filter(({ reason }) => reason == null)
    const errors = await this.readAll(ready, { made, limitMs })
    // One whose view is lost after this is read again at its turn:
    const { spender } = this.parts
    const read = new Set(ready.filter(job => spender.isCurrent(walletOf(job))))

    for (const job of jobs) {
      await this.attempt(job, async () => {
        if (job.wif != null) {
          checkTime()
          await this.sweep(job, job.wif)
          job.over = true
        } else if (read.has(job)) {
          await this.bringHome(job, checkTime)
          // With nothing sent, the answer is that the key holds nothing, which
          // only `close` can give:
          job.over = job.sent.length > 0
        } else {
          const walletId = walletOf(job)
          const error: unknown = errors.has(walletId)
            ? errors.get(walletId)
            : loading('The wallet did not read the chain in time')
          throw error
        }
      })
    }
  }

  /** Has wallets read in one wait. Answers why each one that is late is. */
  private async readAll(
    jobs: Job[],
    order: Pick<ViewsOrder, 'limitMs' | 'endedSince'> & Partial<ViewsOrder>
  ): Promise<Map<string, unknown>> {
    const { holdings, spender } = this.parts
    if (jobs.length === 0) return new Map()
    return await spender.makeAllCurrent({
      made: new Set(),
      ...order,
      walletIds: jobs.map(walletOf),
      prepare: async wallet => {
        const job = jobs.find(({ walletId }) => walletId === wallet.walletId)
        return job != null && (await holdings.enableTokens(job.chain, wallet))
      }
    })
  }

  /** Works on a key that has not failed. Its failure stops no other key. */
  private async attempt(job: Job, work: () => Promise<void>): Promise<void> {
    if (job.reason != null) return
    try {
      await work()
    } catch (error) {
      // The ledger may lack a payment that was made, so the caller is told:
      if (error instanceof SpendRefused && error.sent != null) {
        const { id, ...paid } = error.sent
        // Not a top-up, which came to the key's wallet:
        if (job.sending != null) {
          job.sent.push({ currency: job.sending, ...paid })
        }
      }
      if (endsAll(error)) throw error
      const refusal = error instanceof KeyFailed ? undefined : refusalOf(error)
      job.reason =
        error instanceof KeyFailed
          ? error.message
          : refusal?.code ?? 'internal error'
      this.parts.log(
        `A recovery on ${job.chainName} failed${
          job.walletId == null ? '' : ` for wallet ${job.walletId}`
        }: ${wordsOf(error)}`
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
    { importText, format }: NonNullable<Job['source']>,
    made: Set<string>,
    checkTime: () => void
  ): Promise<void> {
    const { engine, ledger, maker } = this.parts
    const { chainName, chain, keyHash } = job
    const { state } = ledger
    const known = state.recoveries.get(keyHash)
    if (known == null) {
      const { walletId, isNew } = await maker.make({
        walletType: chain.walletType,
        name: NAME + keyHash,
        imported: { pluginId: chain.pluginId, importText },
        onTurn: checkTime
      })
      job.walletId = walletId
      if (isNew) made.add(walletId)
    } else {
      const { walletId } = known
      job.walletId = walletId
      this.refuseHold(walletId)
      // Also when no entry says that it is archived: a crash can come between.
      await maker.unarchive(walletId)
    }
    const walletId = walletOf(job)
    if (known == null || state.archived.has(walletId)) {
      ledger.append({ kind: 'imported', chain: chainName, walletId, keyHash })
    }

    const stored = formatOf(await engine.rawPrivateKey(walletId))
    if (!isSameFormat(format, stored)) {
      // It has other addresses than the key's own, and no retry can mend that.
      // They can have money of the same seed's right file, so the upkeep
      // empties the wallet before it is archived:
      throw new KeyFailed('the import has another format or coin type')
    }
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

  private currencyOf(
    { chainName, chain }: Job,
    tokenId: string | null
  ): string {
    return currencyOf(chainName, chain, tokenId)
  }

  private enterSent(job: Job, currency: string, payment: Payment): void {
    const { nativeAmount, txid, feeNative, feeMicros } = payment
    job.sent.push({ currency, nativeAmount, txid, feeNative, feeMicros })
    // Sent and not saved: it may still not be what the chain has.
    this.refuseHold(walletOf(job))
  }

  private enterDust(
    job: Job,
    tokenId: string | null,
    nativeAmount: string | null
  ): void {
    const { chainName, walletId, keyHash, run } = job
    const currency = this.currencyOf(job, tokenId)
    this.parts.stopping.check()
    this.parts.ledger.appendDust({
      chain: chainName,
      currency,
      nativeAmount,
      source: walletId ?? keyHash,
      run
    })
    job.dust.push({ currency, nativeAmount })
  }

  /** Tells what stays in a key's wallet, which is once for each key. */
  private enterLeft(job: Job, left: Balance[]): void {
    for (const { tokenId, nativeAmount } of left) {
      const currency = this.currencyOf(job, tokenId)
      // What a coin leaves behind, as a chain's reserve, is no news:
      if (
        tokenId == null &&
        job.sent.some(payment => payment.currency === currency)
      ) {
        continue
      }
      this.enterDust(job, tokenId, nativeAmount)
    }
    job.left = undefined
  }

  /**
   * Sweeps a lone key. Two of the engine's answers say that it holds nothing
   * to send. It is done with only when no sweep of it is still on its way:
   * the key is the one copy, and a chain can drop a payment it took.
   */
  private async sweep(job: Job, wif: string): Promise<void> {
    const { ledger, spender } = this.parts
    const { chainName: chain, keyHash, run } = job
    const currency = this.currencyOf(job, null)
    const tell = (payments: Payment[]): void => {
      job.sent = payments.map(({ id, ...paid }) => ({ currency, ...paid }))
    }
    // An earlier sweep that lost its coins to another payment is open no more,
    // and would keep a new one from being made:
    if (ledger.state.holdOn(keyHash) != null)
      await spender.lookAtSweeps(keyHash)
    let isDust = false
    try {
      job.sending = currency
      const paid = await spender.sweep({
        chain,
        currency,
        privateKeys: [wif],
        keyHash,
        run
      })
      tell([paid])
    } catch (error) {
      const isRefused =
        error instanceof EngineRefused && error.route === 'sweepPrivateKeys'
      isDust = isRefused
        ? error.engineCode === 'INSUFFICIENT_FUNDS'
        : error instanceof SpendRefused && error.code === 'nothing to send'
      const isEmpty =
        isRefused &&
        error.engineCode === 'INTERNAL_ERROR' &&
        error.engineMessage === KEY_IS_EMPTY
      if (!isDust && !isEmpty) throw error
    }
    const { landed, waiting } = await spender.lookAtSweeps(keyHash)
    tell(waiting.length > 0 ? waiting : landed)
    this.refuseHold(keyHash)
    if (waiting.length > 0) throw new KeyFailed('sent, not confirmed')
    if (isDust) this.enterDust(job, null, null)
  }

  /**
   * Sends every token of a wallet and then its coin to the funding wallet. It
   * is over when the coin is sent or cannot be, or when nothing is left. A
   * token that cannot be sent holds up no other one. It holds up the coin,
   * which has to pay for it later, and its key has failed.
   */
  private async bringHome(job: Job, checkTime: () => void): Promise<void> {
    const { holdings, ledger, spender } = this.parts
    const { chainName, chain, run } = job
    const walletId = walletOf(job)
    const sent = new Set<string>()
    const refused = new Map<string, unknown>()
    job.left = undefined
    job.coinLeft = undefined
    for (;;) {
      checkTime()
      const held = await holdings.read(chain, walletId)
      const token = held.find(
        ({ tokenId }) =>
          tokenId != null && !job.rests.has(tokenId) && !refused.has(tokenId)
      )
      // The coin last, since it pays for the tokens:
      if (token == null && refused.size > 0) break
      const next = token ?? held.find(({ tokenId }) => tokenId == null)
      if (next == null) {
        job.left = held
        job.coinLeft = '0'
        break
      }
      const { tokenId, nativeAmount } = next
      if (tokenId != null && sent.has(tokenId)) {
        if (!isRest(ledger.state, walletId, next)) {
          throw loading('The wallet still shows a token that was sent')
        }
        job.rests.add(tokenId)
        continue
      }
      const currency = this.currencyOf(job, tokenId)
      try {
        checkTime()
        job.sending = currency
        const paid = await this.inLine(
          job,
          checkTime,
          async () =>
            await spender.sendHome({
              purpose: 'recovery',
              leaseId: null,
              chain: chainName,
              currency,
              tokenId,
              walletId,
              run
            })
        )
        this.enterSent(job, currency, paid)
        if (tokenId == null) {
          job.left = held.filter(balance => balance !== next)
          break
        }
        sent.add(tokenId)
      } catch (error) {
        if (tokenId == null) {
          if (!hasNothing(error)) throw error
          this.checkCurrent(walletId)
          job.left = held
          job.coinLeft = nativeAmount
          break
        }
        if (cannotPay(error)) {
          this.checkCurrent(walletId)
          await this.payFee(job, tokenId, currency, refused, checkTime)
        } else if (error instanceof EngineRefused) {
          refused.set(tokenId, error)
          if (isNotAccepted(chain.pluginId, error)) {
            this.parts.log(
              `The ${currency} of wallet ${walletId} cannot be sent home: the funding wallet does not accept it. Activate the token there`
            )
          }
        } else {
          throw error
        }
      }
    }
    const [refusal]: unknown[] = [...refused.values()]
    if (refused.size > 0) throw refusal
  }

  /**
   * Makes one payment. Those that the upkeep makes for the recovery wallets of
   * one chain go one by one, so that they never have more than one place in
   * the funding wallet's queue, which the callers' payments wait in too. A
   * wallet that has to be read again when its turn comes is left to the next
   * look, so that the others do not wait for that.
   */
  private async inLine(
    job: Job,
    checkTime: () => void,
    pay: () => Promise<Payment>
  ): Promise<Payment> {
    const { engine, spender, stopping } = this.parts
    const { fundingWalletId } = job.chain
    if (job.run != null) return await pay()
    const before = this.lastSends.get(fundingWalletId)
    let end = (): void => {}
    const own = new Promise<void>(resolve => {
      end = resolve
    })
    this.lastSends.set(fundingWalletId, own)
    try {
      const wallet = await stopping.whileRunning(async () => {
        await before
        return await engine.wallet(walletOf(job))
      })
      checkTime()
      if (!spender.showsAll(wallet)) {
        throw loading("The wallet's balances were not current at its turn")
      }
      return await pay()
    } finally {
      end()
      if (this.lastSends.get(fundingWalletId) === own) {
        this.lastSends.delete(fundingWalletId)
      }
    }
  }

  /** Only a current view can say that a balance cannot pay. */
  private checkCurrent(walletId: string): void {
    if (!this.parts.spender.isCurrent(walletId)) {
      throw loading("The wallet's balances are not current any more")
    }
  }

  /** Has a token's fee paid for once, and refuses the token after that. */
  private async payFee(
    job: Job,
    tokenId: string,
    currency: string,
    refused: Map<string, unknown>,
    checkTime: () => void
  ): Promise<void> {
    if (!job.toppedUp.has(tokenId)) {
      await this.topUp(job, tokenId, checkTime)
      job.toppedUp.add(tokenId)
      return
    }
    this.parts.log(
      `The ${currency} of wallet ${walletOf(
        job
      )} cannot be sent home: its coin does not pay the fee. Send it some with fund`
    )
    refused.set(
      tokenId,
      new Refusal(
        'blocked: pool funds',
        `The wallet has too little of its coin to send its ${currency} home`
      )
    )
  }

  /** Gives a wallet the coin for a token's fee: once for the key and token. */
  private async topUp(
    job: Job,
    tokenId: string,
    checkTime: () => void
  ): Promise<void> {
    const { engine, ledger, spender, stopping } = this.parts
    const { chainName, chain, keyHash, run } = job
    job.sending = undefined
    const key = `feeCoinTopUp:${keyHash}:${tokenId}`
    // One made before the settings changed is still the one:
    if (paymentMade(ledger.state, key) != null) return
    const nativeAmount = chain.feeCoinTopUp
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
    // In line as well, or a caller could wait for it and for a send:
    await this.inLine(
      job,
      checkTime,
      async () =>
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
    )
    job.isPaid = true
  }

  // -------------------------------------------------------------------------
  // The archive

  /**
   * Looks again at wallets that have sent something, once their payments are
   * confirmed. What came in since is sent too, or the key has failed. A wallet
   * that is not read by the limit is left to the next call or the upkeep.
   */
  private async lookAfterSends(
    jobs: Job[],
    checkTime: () => void,
    limitMs: number
  ): Promise<void> {
    const { spender } = this.parts
    if (!isInTime(checkTime)) return
    const late = await this.readAll(
      jobs.filter(job => !spender.isCurrent(walletOf(job))),
      { limitMs }
    )
    for (const job of jobs) {
      const walletId = walletOf(job)
      if (late.has(walletId)) {
        this.logLeft(walletId, late.get(walletId))
      } else if (isInTime(checkTime)) {
        await this.attempt(job, async () => {
          // Whatever ends it now, there may be more to send:
          job.over = false
          await this.bringHome(job, checkTime)
          job.over = true
        })
      }
    }
  }

  /**
   * Closes the wallets whose last look found nothing to send. Some can wait too
   * long for their turn, and are read again in another round. It ends when a
   * round that read them all closes none: the engine is too slow for the rule
   * of `close`, and would be so again.
   */
  private async closeAll(
    jobs: Job[],
    checkTime: () => void,
    limitMs: number
  ): Promise<void> {
    for (let open = jobs; open.length > 0; ) {
      const old = open.filter(job => !this.isFresh(job))
      const again = await this.closeRound(open, old, checkTime, limitMs)
      if (old.length === open.length && again.length === open.length) {
        for (const job of again) {
          await this.attemptClose(job, async () => {
            throw loading('The engine took over a minute to show what was read')
          })
        }
        return
      }
      open = again
    }
  }

  /**
   * Reads the wallets whose views are too old, with one look for all of them,
   * and closes each one as its own reading ends. That is for one wallet at a
   * time, since an engine that is asked for all of them at once can be too slow
   * for each. Answers those whose views were too old by then.
   */
  private async closeRound(
    jobs: Job[],
    old: Job[],
    checkTime: () => void,
    limitMs: number
  ): Promise<Job[]> {
    const order = { limitMs, endedSince: this.now() - FRESH_MS }
    const reading = isInTime(checkTime) ? this.readAll(old, order) : undefined
    let last: Promise<unknown> = Promise.resolve()
    const again: Job[] = []
    const ends = await Promise.allSettled([
      reading,
      ...jobs.map(async job => {
        await this.attemptClose(job, async () => {
          if (old.includes(job)) {
            // Not after the reading, which would then be for nothing:
            checkTime()
            // It joins the reading that is under way:
            const late = await this.readAll([job], order)
            if (late.size > 0) throw late.get(walletOf(job))
          }
          const turn = last.then(async () => await this.close(job))
          last = turn.catch(() => {})
          if (!(await turn)) again.push(job)
        })
      })
    ])
    // What ends the call is told once no other wallet is worked on any more:
    for (const end of ends) {
      if (end.status === 'rejected') throw end.reason
    }
    return again
  }

  private async attemptClose(
    job: Job,
    work: () => Promise<void>
  ): Promise<void> {
    await this.attempt(job, async () => {
      try {
        await work()
      } catch (error) {
        // What a key has sent is home, so it is done with though its wallet
        // stays. It is not when the wallet was just seen to hold more:
        const isUndecided = job.left != null
        if (
          isUndecided &&
          (!job.over || endsAll(error) || error instanceof CameIn)
        ) {
          throw error
        }
        this.logLeft(walletOf(job), error)
      }
    })
  }

  /** Whether a wallet's view can still say that it holds nothing to send. */
  private isFresh(job: Job): boolean {
    const since = this.now() - FRESH_MS
    return this.parts.spender.isReadSince(walletOf(job), since)
  }

  /**
   * The one place where a wallet is called empty or dust, and archived. Answers
   * whether it was.
   *
   * Its view has to come from a reading that ended less than a minute ago. The
   * engine goes on showing an old view when its nodes are gone, so whatever a
   * wallet waited for since then, it is read again first: the line, the funding
   * wallet's queue, or the others of its call. It has to show just what the
   * last look left. If more came in, it is left to the next call or the next
   * look of the upkeep, and nothing is sent from here.
   *
   * The minute begins at the end of a reading, so a slow one is not repeated
   * for being slow. It is checked again right before the archive, so the
   * engine's answers have to come within it too. The archive itself can take up
   * to its limit more, and what comes in by then is not seen.
   */
  private async close(job: Job): Promise<boolean> {
    const { chain, coinLeft } = job
    if (coinLeft == null) throw new Error('No last look at the wallet')
    if (!this.isFresh(job)) return false
    return await this.parts.holdings.archive(
      chain,
      walletOf(job),
      coinLeft,
      held => {
        if (!this.isFresh(job)) return false
        this.enterLeft(job, held)
        job.over = true
        return true
      }
    )
  }

  private logLeft(walletId: string, error: unknown): void {
    this.parts.log(`Wallet ${walletId} is not archived: ${wordsOf(error)}`)
  }

  /**
   * The upkeep's part. Enters the wallets that a crash left with no entry, and
   * archives those that no call has finished in four days, once a fresh look
   * has sent home what they hold. One that cannot be emptied stays, and the
   * log names it. So does one that is in the archive already, since `archived`
   * in the ledger says that a look found the wallet empty. The ledger keeps
   * their ids, so a later call has the same ones back.
   */
  private async tidy(): Promise<void> {
    const { chains, engine, ledger, log, stopping } = this.parts
    const { state } = ledger
    // One that is archived while the list is read is still in it:
    const worked = new Set(this.busy)
    const list = await engine.currencyWallets()
    for (const { walletId, name, type } of list.currencyWallets) {
      if (name?.startsWith(NAME) !== true) continue
      const keyHash = name.slice(NAME.length)
      const [chain] = this.chainOfType(type) ?? []
      const known = state.recoveries.get(keyHash)
      if (
        chain == null ||
        !/^[0-9a-f]{64}$/.test(keyHash) ||
        worked.has(keyHash) ||
        this.busy.has(keyHash) ||
        (known != null &&
          (known.walletId !== walletId || !state.archived.has(walletId)))
      ) {
        continue
      }
      stopping.check()
      ledger.append({ kind: 'imported', chain, walletId, keyHash })
    }

    const due: Job[] = []
    for (const [keyHash, recovery] of state.recoveries) {
      const { walletId, chain: chainName, importedAt } = recovery
      if (
        state.archived.has(walletId) ||
        this.busy.has(keyHash) ||
        state.holdOn(walletId) != null ||
        this.now() - Date.parse(importedAt) < ARCHIVE_AFTER_MS ||
        this.now() < (this.lookAgainAt.get(walletId) ?? 0)
      ) {
        continue
      }
      this.lookAgainAt.set(walletId, this.now() + LOOK_AGAIN_MS)
      const chain = chains.get(chainName)
      if (chain == null) {
        this.logLeft(
          walletId,
          new OwnError(`The settings have no ${chainName}`)
        )
      } else if (isArchivedIn(list, walletId, chain.fundingWalletId)) {
        // No entry says that a look found it empty. A person archived it, or a
        // crash came before the entry, or a change of states that ended late:
        this.lookAgainAt.set(walletId, this.now() + NAME_AGAIN_MS)
        log(
          `Wallet ${walletId} is in the archive, and may hold money: the ledger does not say that it was found empty`
        )
      } else {
        due.push({
          chainName,
          chain,
          run: null,
          keyHash,
          walletId,
          toppedUp: new Set(),
          rests: new Set(),
          sent: [],
          dust: [],
          over: false
        })
      }
    }
    // Nobody waits for them, so one that reads slowly holds up no other, and
    // not the next look for those that are due:
    for (const job of due) {
      this.finish(job).catch((error: unknown) => {
        log(`Wallet ${walletOf(job)} is not finished: ${wordsOf(error)}`)
      })
    }
  }

  /** The upkeep's turn with one wallet. No call works on it meanwhile. */
  private async finish(job: Job): Promise<void> {
    this.busy.add(job.keyHash)
    try {
      await this.work([job], this.timeLimit(TIDY_MS), {
        waitMs: READ_MS,
        sentMs: READ_MS
      })
    } finally {
      this.lookAgainAt.set(walletOf(job), this.now() + LOOK_AGAIN_MS)
      this.busy.delete(job.keyHash)
    }
  }
}

function isInTime(checkTime: () => void): boolean {
  try {
    checkTime()
    return true
  } catch {
    return false
  }
}

/** Whether an error ends the whole call, and not only its key. */
const endsAll = (error: unknown): error is Stopped | LedgerUnavailable =>
  error instanceof Stopped || error instanceof LedgerUnavailable

const loading = (message: string): SpendRefused =>
  new SpendRefused('wallets loading', message)

function walletOf({ walletId }: Job): string {
  if (walletId == null) throw new Error('The key has no wallet')
  return walletId
}

/** What decides a UTXO wallet's addresses beside its seed. */
const formatOf = ({ format, coinType }: Partial<PrivateKeys> = {}): Pick<
  PrivateKeys,
  'format' | 'coinType'
> => ({
  format,
  coinType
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
