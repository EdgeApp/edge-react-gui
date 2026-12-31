// The way home: brings what is left on the keys of an escrow folder back to
// the fund pool, enters what its scenario sent and swapped in the pool's
// ledger, and lets the folder go once nothing is left in it.
//
//   - `verdictOf` alone decides when a key is deleted. It goes by the answer
//     of the pool's `recover` for that very key, and whatever it cannot tell
//     keeps the key.
//   - A round asks for every key that is left, and its answers are all noted
//     before one key is deleted, since each can hold all the others.
//   - It works from the Space and run.json alone, so any process can go on
//     with what another left. An outcome is noted before its key is deleted,
//     and a crash after any step leaves a folder that the next call finishes.
//   - `recover` never waits for `record`: money first, then the books.
//   - No request is written to the pool after the patience is over, also not a
//     repeat of the client's own. One that is under way then is waited for.

import { errorMessage } from '../../src/util/errorMessage'
import { POOL_CURRENCIES } from './currencies'
import {
  type EntryNote,
  type EscrowFolder,
  KeyFault,
  type KeyNote,
  type RunNote
} from './escrow'
import {
  labelOf,
  PoolBlocked,
  type PoolBudget,
  type PoolClient,
  PoolFault,
  type PoolRun,
  type RecoverKey,
  type Recovery
} from './pool'

const SECONDS = 1000
const MINUTES = 60 * SECONDS
const HOURS = 60 * MINUTES

/** How long money that may still be on its way holds a folder's keys. */
const HOLD_MS = 72 * HOURS
/** The pool's own limit of keys in one call, `MAX_KEYS` in its routes.ts. */
export const KEYS_A_CALL = 50
export const RECOVERS_AT_ONCE = 4
export const RECORDS_AT_ONCE = 8
/** How many folders are read, or finished, in the Space at once. */
export const FOLDERS_AT_ONCE = 8
/** On how many days a sweep tries a folder before a person has to look. */
const TRIED_DAYS = 3

/**
 * The lane that `recover` and `record` are asked for, so that what they enter
 * uses up no lane's day. No lane has this name, and nothing refuses one that
 * would. A lease's return is entered under the lease's own lane.
 */
const WAY_HOME = 'way-home'

// What may still be on its way ----------------------------------------------

/** Why a folder's keys are kept for now, and until when. */
export interface Hold {
  until: Date
  why: string
}

const isMoney = ({ state }: { state: string }): boolean => state !== 'refused'

/** What may still come of a send or a swap, or nothing. */
function pendingOf(entry: EntryNote): string | undefined {
  const { kind, txid, payoutSeen, explained, inBlock } = entry
  if ((kind === 'swap' ? payoutSeen : explained) !== true) return txid
  // The chain can still drop it, and its coins are then back where they were:
  if (inBlock !== true) return `${txid} was seen in no block`
}

/** What holds a folder that has a key, each with the date it counts from. */
function holdsOf(run: RunNote): Array<{ from?: string; why: string }> {
  const { opened, ended, unread } = run
  const holds: Array<{ from?: string; why: string }> = []
  for (const entry of run.entries) {
    const why = pendingOf(entry)
    if (why != null) holds.push({ from: entry.date, why })
  }
  if (unread != null) {
    const isNamed = unread.length > 0
    holds.push({
      from: opened,
      why: isNamed
        ? 'not all its wallets were read'
        : 'its end was not seen whole'
    })
  } else if (ended == null) {
    // Whatever it notes of payments, since its last notes may be missing:
    holds.push({ from: opened, why: 'its scenario died' })
  }
  for (const { n, isShort } of run.keys) {
    if (isShort !== true) continue
    // It may have been swapped, and the payout is for another of the keys:
    holds.push({
      from: ended?.at ?? opened,
      why: `key ${n} got more than came home or was seen to leave it`
    })
  }
  return holds
}

/** A UTC time in full. `Date.parse` takes far more than that for a date. */
function timeOf(text: string | undefined): number {
  const isWhole = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(text ?? '')
  return isWhole ? Date.parse(text!) : NaN
}

/** Why a folder is not sent to the pool at all, or nothing. */
export function unfitOf(folder: EscrowFolder): string | undefined {
  if (folder.problem != null) return folder.problem
  const { run, keys } = folder
  const { opened, ended, entries } = run
  // Also those that no rule needs yet, since an answer can change that:
  const dates = [
    ...[opened, ended?.at ?? opened],
    ...entries
      .filter(entry => entry.date != null || pendingOf(entry) != null)
      .map(({ date }) => date)
  ]
  if (keys.length > 0 && dates.some(date => Number.isNaN(timeOf(date)))) {
    return 'its run.json lacks a date that says how long its keys are kept'
  }
}

/** Until when a transaction of a date holds the keys of its folder. */
export const heldUntil = (from: string | undefined, opened: string): number =>
  // Nothing of a scenario's is older than its folder, whatever a chain or a
  // wallet dates it:
  Math.max(timeOf(from), timeOf(opened)) + HOLD_MS

/** What holds a fit folder at a time, for the longest; or nothing. */
export function holdOf(
  folder: { run: RunNote; keys: KeyNote[] },
  now: Date
): Hold | undefined {
  const { run, keys } = folder
  if (keys.length === 0) return undefined
  const [last] = holdsOf(run)
    .map(({ from, why }) => ({ until: heldUntil(from, run.opened), why }))
    .sort((a, b) => b.until - a.until)
  if (last == null || now.getTime() >= last.until) return undefined
  return { until: new Date(last.until), why: last.why }
}

// When a key may be deleted -------------------------------------------------

type KeyResult = Recovery['results'][number]
type OpenPayments = PoolBudget['unresolved']

export interface KeyFacts {
  key: KeyNote
  run: RunNote
  /** What `recover` answered for this very key, if it did. */
  result?: KeyResult
  /**
   * Whether the folder was held as that call began, or is by what it
   * answered.
   */
  isHeld: boolean
  /** Whether this is the way home of a run that keeps its keys. */
  keepsKeys: boolean
  /** The pool's open payments after that answer, when they are known. */
  openPayments?: OpenPayments
}

export type Verdict = { deletes: true } | { deletes: false; reason: string }

const NOT_SWEPT = 'empty, and not known to be swept'

/** A word of the pool's or its engine's, unless it may be more than a code. */
const codeOf = (word = ''): string =>
  /^[a-z][a-z ,_:-]{1,60}$/i.test(word) ? word : 'a reason that is not known'

/** The one rule for when a key is deleted. Nothing else deletes one. */
export function verdictOf(facts: KeyFacts): Verdict {
  const { key, run, result, isHeld, keepsKeys, openPayments } = facts
  const keep = (reason: string): Verdict => ({ deletes: false, reason })

  if (result == null) return keep('the pool said nothing of this key')
  const { outcome } = result
  if (outcome === 'failed') return keep(codeOf(result.reason))
  if (outcome !== 'recovered' && outcome !== 'dust' && outcome !== 'empty') {
    return keep('an outcome that is not known')
  }
  if (keepsKeys) return keep('its scenario did not pass')
  if (isHeld) return keep('money may be on its way')

  const funds = run.funds.filter(fund => fund.key === key.n && isMoney(fund))
  if (
    outcome === 'empty' &&
    key.kind === 'wif' &&
    funds.length > 0 &&
    key.sweep?.inBlock !== true
  ) {
    return keep(NOT_SWEPT)
  }
  const unsure = funds.filter(({ state }) => state !== 'paid')
  if (outcome !== 'recovered' && unsure.length > 0) {
    if (openPayments == null) {
      return keep('the pool did not say whether a payment to it is open')
    }
    const isOpen = openPayments.some(payment =>
      unsure.some(({ id, currency, nativeAmount }) =>
        id != null
          ? payment.id === id
          : payment.currency === currency &&
            payment.nativeAmount === nativeAmount
      )
    )
    if (isOpen) return keep('a payment to it is open')
  }
  return { deletes: true }
}

const ZERO = BigInt(0)
/** An amount, or none for a text that is no amount: that holds for longer. */
const amountOf = (text?: string | null): bigint =>
  /^-?\d+$/.test(text ?? '') ? BigInt(text!) : ZERO

/**
 * Whether more than dust, a hundredth, of what the pool paid to a wallet in a
 * currency is neither home, nor seen to leave it, nor in it still. What a coin's
 * plugin keeps in a wallet is in no `dust` once the coin was sent home.
 */
function lacksMoney(
  run: RunNote,
  key: KeyNote,
  { dust, sent }: KeyResult
): boolean {
  const paid = new Map<string, bigint>()
  for (const fund of run.funds) {
    // Nobody knows whether one that is still `asked` was made. Taking it as paid
    // can only hold the keys for longer:
    if (fund.key !== key.n || !isMoney(fund)) continue
    const { currency, nativeAmount } = fund
    paid.set(currency, (paid.get(currency) ?? ZERO) + amountOf(nativeAmount))
  }
  return [...paid].some(([currency, amount]) => {
    let lacking = amount - amountOf(key.left?.[currency])
    for (const rest of dust) {
      if (rest.currency === currency) lacking -= amountOf(rest.nativeAmount)
    }
    if (sent.some(payment => payment.currency === currency)) {
      const coin = POOL_CURRENCIES.find(item => item.currency === currency)
      lacking -= amountOf(coin?.keepsBack)
    }
    return lacking * BigInt(100) > amount
  })
}

/** Notes what an answer says of a key, before anything is decided on it. */
function noteAnswer(run: RunNote, n: number, result?: KeyResult): void {
  const key = run.keys.find(key => key.n === n)
  if (key == null) return
  key.outcome = codeOf(result?.outcome ?? 'none')
  if (key.kind !== 'wallet' || result == null) return
  const { outcome, sent } = result
  const coin = POOL_CURRENCIES.find(
    ({ walletType, tokenId }) =>
      walletType === key.walletType && tokenId == null
  )?.currency
  // For a wallet, an answer has only what its own call sent:
  const left = { ...key.left }
  const add = (currency: string, amount: string): void => {
    left[currency] = String(amountOf(left[currency]) + amountOf(amount))
  }
  for (const { currency, nativeAmount, feeNative } of sent) {
    add(currency, nativeAmount)
    if (coin != null) add(coin, feeNative)
  }
  if (sent.length > 0) key.left = left
  // One that is home with no amounts was told of at the same key elsewhere:
  const isTold = outcome === 'recovered' && sent.length > 0
  if (isTold || outcome === 'empty' || outcome === 'dust') {
    key.isShort = lacksMoney(run, key, result)
  }
}

/** The service works for nobody now. */
const DOWN = ['engine unavailable', 'ledger unavailable', 'stopping']
/** Only a person can mend these. */
const FOR_A_PERSON = [
  'not a wallet type of the pool',
  'no seed or key to import',
  'the import has another format or coin type'
]

/**
 * The pause before a key is asked for again, or nothing when its answer is one
 * to go by until another day.
 */
function pauseOf(reason: string, tookMs: number): number | undefined {
  switch (reason) {
    case 'wallets loading':
      // The service was reading for a minute, or said so without a look:
      return tookMs < MINUTES ? 20 * SECONDS : 0
    case 'sent, not confirmed':
    case 'out of time':
    case 'busy':
    case 'wallet on hold':
    case 'no price':
    case 'request id reused':
      return 2 * MINUTES
  }
}

// The folders -------------------------------------------------------------

export interface SettleDeps {
  pool: Pick<PoolClient, 'recover' | 'record' | 'budget'>
  now: () => Date
  sleep: (ms: number) => Promise<void>
  say: (line: string) => void
}

export interface SettleOptions {
  /** Keeps the keys of a run that did not pass: on a command's own way home. */
  keepKeys: boolean
  /**
   * No request to the pool starts later than this, for all folders together:
   * no `recover`, `record` or `budget`, and no repeat of one.
   */
  patienceMs: number
  /** Asks again for a key that is not finished. */
  repeats: boolean
  /** Notes the day, and moves to `stuck/` what a person has to look at. */
  isSweep?: boolean
  /**
   * Told of each folder as its work begins, with the answer that is filled in
   * as it goes on: a `left` with no reason is still under way.
   */
  onBegin?: (settled: Settled) => void
}

export interface Settled {
  folder: string
  /**
   * `swept` is done, by whichever process. `left` was tried and is not done,
   * `held` may have money on its way, `no turn` and `down` count as no try,
   * though a part may be done, `stuck` was moved there, and `error` is ours.
   * `unfit` does not add up, and the pool got none of its keys; but for one with
   * a key file that holds no key, whose entries and first 50 keys may have been
   * sent by then.
   */
  state:
    | 'swept'
    | 'left'
    | 'held'
    | 'no turn'
    | 'down'
    | 'stuck'
    | 'unfit'
    | 'error'
  /** Why it is not done; for a `held` one, why the pool did not finish a key. */
  reason?: string
  hold?: Hold
  error?: unknown
  /** How many entries this call noted as refused for good. */
  refused: number
  /** What the pool's answers cost, in USD, by txid. */
  costs: Map<string, number>
}

/** A number of places, each free one for the lowest rank that waits. */
export class Places {
  private readonly waiting: Array<{ rank: string; start: () => void }> = []

  constructor(private free: number) {}

  async take<T>(rank: string, work: () => Promise<T>): Promise<T> {
    if (this.free > 0) {
      --this.free
    } else {
      await new Promise<void>(resolve => {
        const at = this.waiting.findIndex(item => item.rank > rank)
        const item = { rank, start: resolve }
        this.waiting.splice(at < 0 ? this.waiting.length : at, 0, item)
      })
    }
    try {
      return await work()
    } finally {
      const next = this.waiting.shift()
      if (next == null) ++this.free
      else next.start()
    }
  }
}

/** The patience is over, so a request was not written. */
class OutOfTime extends Error {}

const failedWith = (reason: string, { n }: KeyNote): KeyResult => ({
  name: `key-${n}`,
  outcome: 'failed',
  reason,
  sent: [],
  dust: []
})

/** The answer of one call of `recover`, or the code it was refused with. */
interface Answer {
  asked: KeyNote[]
  results: KeyResult[]
  refusal?: string
  /** When it was asked for, and whether the folder was held then. */
  start: Date
  isHeld: boolean
  tookMs: number
}

/** What a call answered for one of its keys. */
interface Heard {
  key: KeyNote
  result?: KeyResult
  answer: Answer
}

/**
 * Brings folders home, each by itself, and says what became of each, in the
 * order given. It throws for none of them.
 */
export async function settleFolders(
  deps: SettleDeps,
  folders: EscrowFolder[],
  options: SettleOptions
): Promise<Settled[]> {
  const { pool, now, sleep, say } = deps
  const { keepKeys, patienceMs, repeats, isSweep = false } = options
  const recovers = new Places(RECOVERS_AT_ONCE)
  const records = new Places(RECORDS_AT_ONCE)
  const finishes = new Places(FOLDERS_AT_ONCE)
  const deadline = now().getTime() + patienceMs
  let isDown = false

  const goDown = (why: string): void => {
    if (!isDown) say(why)
    isDown = true
  }
  const mayAsk = (): boolean => !isDown && now().getTime() <= deadline
  /** What the client calls before each request. */
  const inTime = (): void => {
    if (now().getTime() > deadline) throw new OutOfTime('the time is over')
  }

  /** The code of a refusal by the pool. Any other error is thrown on. */
  const refusalOf = (error: unknown): string => {
    if (!(error instanceof PoolBlocked || error instanceof PoolFault)) {
      throw error
    }
    if (error.failure.isDown) goDown(error.message)
    return error.failure.code ?? 'an answer that does not fit'
  }

  /**
   * A folder's place in the queue: its kind, and then its age. No held folder
   * goes before one that can be finished:
   *
   *   0  the first call for a folder that is not held
   *   1  a repeat for such a folder
   *   2  a held folder that no `recover` has answered for, such as a crash's
   *   3  any other held one
   */
  const rankOf = (folder: EscrowFolder, isRepeat: boolean): string => {
    const isAnswered = folder.keys.some(({ outcome }) => outcome != null)
    const kind =
      holdOf(folder, now()) == null ? (isRepeat ? 1 : 0) : isAnswered ? 3 : 2
    return `${kind} ${folder.name}`
  }

  /** Brings one folder home, and fills in what became of it. */
  const settle = async (
    folder: EscrowFolder,
    settled: Settled
  ): Promise<void> => {
    const { costs } = settled
    /** The pool's answers for its entries and for its keys. */
    let entriesHeard = false
    let keysHeard = false
    let isHeld = false
    /** The keys that the pool is not done with for today. */
    const unfinished = new Set<number>()

    const askedBy = (): PoolRun => {
      const { runId, lane, scenario, surface } = folder.run
      return {
        runId,
        lane: WAY_HOME,
        scenario: labelOf(`${lane}/${scenario}`),
        surface
      }
    }

    const refuseEntry = async (i: number, code: string): Promise<void> => {
      await folder.note(run => {
        Object.assign(run.entries[i], { state: 'refused', code })
      })
      ++settled.refused
      const { runId, scenario, entries } = folder.run
      say(
        `funds: ${runId} ${scenario} ${entries[i].txid}: its cost is not in the pool's ledger, and is not asked for again (${code})`
      )
    }

    const enter = async (): Promise<void> => {
      for (const [i, entry] of folder.run.entries.entries()) {
        if (entry.state !== 'waiting') continue
        const { kind, currency, nativeAmount, txid, feeNative } = entry
        const { received } = entry
        const told = await records.take(folder.name, async () => {
          if (!mayAsk()) return undefined
          try {
            return await pool.record(
              {
                kind,
                currency,
                nativeAmount,
                txid,
                feeNative,
                ...(kind === 'swap' ? { received } : {}),
                ...askedBy()
              },
              inTime
            )
          } catch (error) {
            if (error instanceof OutOfTime) return undefined
            return { state: 'waiting' as const, code: refusalOf(error) }
          }
        })
        if (told == null || (told.state === 'waiting' && isDown)) return
        entriesHeard = true
        if (told.state === 'refused') {
          await refuseEntry(i, told.code)
        } else if (told.state === 'waiting') {
          await folder.note(run => {
            run.entries[i].code = told.code
          })
        } else {
          if (told.state === 'entered') {
            costs.set(txid, told.feeUsd + told.spreadUsd)
          }
          await folder.note(run => {
            Object.assign(run.entries[i], { state: 'entered', code: undefined })
          })
        }
      }
    }

    /** Asks for the keys that are there still, if the pool may be asked. */
    const askFor = async (keys: KeyNote[]): Promise<Answer | undefined> => {
      if (!mayAsk()) return undefined
      const asked: RecoverKey[] = []
      for (const key of keys) {
        const contents = await folder.readKey(key)
        if (contents == null) continue
        asked.push({
          name: `key-${key.n}`,
          walletType: key.walletType,
          ...contents
        })
      }
      const start = now()
      const answer: Answer = {
        asked: keys,
        results: [],
        start,
        isHeld: holdOf(folder, start) != null,
        tookMs: 0
      }
      if (asked.length === 0) return answer
      try {
        const told = await pool.recover(
          { folder: folder.name, keys: asked, ...askedBy() },
          inTime
        )
        answer.results = told.results
        // Here, so that no other call takes this one's place first:
        const why = answer.results.find(
          ({ outcome, reason = '' }) =>
            outcome === 'failed' && DOWN.includes(reason)
        )
        if (why != null) {
          goDown(`the fund pool is down: recover: ${why.reason ?? ''}`)
        }
      } catch (error) {
        if (error instanceof OutOfTime) return undefined
        answer.refusal = refusalOf(error)
        // Nobody's try, and no answer:
        if (isDown) return undefined
      }
      answer.tookMs = now().getTime() - start.getTime()
      return answer
    }

    /** Notes what an answer says of each of its keys, and decides nothing. */
    const hear = async (answer: Answer): Promise<Heard[]> => {
      const { asked, results, refusal } = answer
      for (const { sent } of results) {
        for (const { txid, feeUsd } of sent) costs.set(txid, feeUsd)
      }
      // One whose file is gone was finished by somebody else:
      const here = new Set(folder.keys.map(({ n }) => n))
      const heard = asked
        .filter(({ n }) => here.has(n))
        .map(key => {
          const own = results.filter(({ name }) => name === `key-${key.n}`)
          return {
            key,
            answer,
            // Two answers for one key say nothing:
            result:
              refusal != null
                ? failedWith(refusal, key)
                : own.length === 1
                ? own[0]
                : undefined
          }
        })
      if (heard.length > 0) {
        await folder.note(run => {
          for (const { key, result } of heard) noteAnswer(run, key.n, result)
        })
      }
      return heard
    }

    /**
     * Applies the rule to the answers of a whole round, which are noted by now,
     * and tells why each key left was kept.
     */
    const apply = async (
      heard: Heard[]
    ): Promise<Array<{ heard: Heard; reason: string }>> => {
      if (heard.length === 0) return []
      // What one key answered can hold all of them:
      for (const { answer } of heard) {
        answer.isHeld ||= holdOf(folder, answer.start) != null
      }
      const { run } = folder
      const facts = heard.map((item): KeyFacts & { heard: Heard } => ({
        heard: item,
        key: item.key,
        result: item.result,
        run,
        isHeld: item.answer.isHeld,
        keepsKeys: keepKeys && run.ended?.passed !== true
      }))

      let openPayments: OpenPayments | undefined
      const hangsOnThem = (fact: KeyFacts): boolean =>
        !verdictOf(fact).deletes &&
        verdictOf({ ...fact, openPayments: [] }).deletes
      if (facts.some(hangsOnThem)) {
        // With no answer, for want of time too, those keys are kept:
        openPayments = await pool.budget(inTime).then(
          ({ unresolved }) => unresolved,
          (error: unknown) => {
            if (!(error instanceof OutOfTime)) refusalOf(error)
            return undefined
          }
        )
      }

      const verdicts = facts.map(fact => ({
        ...fact,
        verdict: verdictOf({ ...fact, openPayments })
      }))
      await folder.note(run => {
        for (const { key, verdict } of verdicts) {
          const noted = run.keys.find(({ n }) => n === key.n)
          if (noted == null) continue
          noted.reason = verdict.deletes ? undefined : verdict.reason
        }
      })
      const kept: Array<{ heard: Heard; reason: string }> = []
      for (const { key, heard, verdict } of verdicts) {
        if (verdict.deletes) {
          await folder.deleteKey(key)
          continue
        }
        kept.push({ heard, reason: verdict.reason })
      }
      return kept
    }

    const bringHome = async (): Promise<void> => {
      let asked = folder.keys
      for (let isRepeat = false; asked.length > 0; isRepeat = true) {
        const heard: Heard[] = []
        for (let i = 0; i < asked.length; i += KEYS_A_CALL) {
          const keys = asked.slice(i, i + KEYS_A_CALL)
          const answer = await recovers.take(
            rankOf(folder, isRepeat),
            async () => await askFor(keys)
          )
          // The round has no end, so none of its keys goes. Its answers are in
          // run.json, and the next call asks for all of them anew:
          if (answer == null) return
          heard.push(...(await hear(answer)))
        }
        const kept = await apply(heard)
        keysHeard = true
        isHeld = heard.some(({ answer }) => answer.isHeld)
        const again: KeyNote[] = []
        let pauseMs = Infinity
        for (const { n } of asked) unfinished.delete(n)
        for (const { heard, reason } of kept) {
          const { key, result, answer } = heard
          const pause = pauseOf(reason, answer.tookMs)
          // One that the pool said nothing of is not asked for again now, but
          // has no answer to go by either:
          if (pause != null || result == null) unfinished.add(key.n)
          // After a refusal the client has asked again for long enough:
          if (pause == null || answer.refusal != null) continue
          again.push(key)
          pauseMs = Math.min(pauseMs, pause)
        }
        if (!repeats || isDown || again.length === 0) return
        if (now().getTime() + pauseMs > deadline) return
        if (pauseMs > 0) await sleep(pauseMs)
        asked = again
      }
    }

    const end = (state: Settled['state'], reason?: string): void => {
      Object.assign(settled, { state, reason })
    }
    const isWaiting = ({ state }: EntryNote): boolean => state === 'waiting'
    const isDone = (): boolean =>
      folder.keys.length === 0 && !folder.run.entries.some(isWaiting)
    const finish = async (): Promise<void> => {
      await finishes.take(folder.name, async () => {
        await folder.finish(now())
      })
      end('swept')
    }
    /** Why it is not done. */
    const whyLeft = (): string => {
      const { entries, keys } = folder.run
      const here = new Set(folder.keys.map(({ n }) => n))
      const reasons = keys
        .filter(({ n }) => here.has(n))
        .map(({ reason = 'not asked for yet' }) => reason)
      if (entries.some(isWaiting)) {
        reasons.push('an entry is not in the ledger yet')
      }
      return [...new Set(reasons)].join('; ')
    }

    const unfit = unfitOf(folder)
    if (unfit != null) {
      end('unfit', unfit)
      return
    }
    if (folder.place === 'open' && folder.run.stuck != null) {
      // Its move was cut short:
      await folder.setAside(folder.run.stuck.reason, now())
      end('stuck', folder.run.stuck.reason)
      return
    }

    const hadKeys = folder.keys.length > 0
    const steps = await Promise.allSettled([enter(), bringHome()])
    const errors: unknown[] = steps.flatMap(step =>
      step.status === 'rejected' ? [step.reason] : []
    )
    if (errors.length > 0) {
      // The one that needs a person is what the folder is told by:
      const main = errors.find(error => error instanceof KeyFault) ?? errors[0]
      for (const error of errors) {
        if (error !== main) say(`${folder.name}: ${errorMessage(error)}`)
      }
      throw main
    }

    if (isDone()) {
      await finish()
      return
    }
    if (isDown) {
      end('down')
      return
    }
    if (!(hadKeys ? keysHeard : entriesHeard)) {
      end('no turn')
      return
    }
    const today = now().toISOString().slice(0, 10)
    if (isHeld && folder.keys.length > 0) {
      // Its one turn a day is over once the pool gave every key an answer to go
      // by. One that is busy or still reads a wallet may be asked again today:
      if (isSweep && unfinished.size === 0) {
        await folder.note(run => {
          run.heldTurn = today
        })
      }
      settled.hold = holdOf(folder, now())
      const reasons = folder.keys
        .filter(({ outcome }) => outcome === 'failed')
        .map(({ reason = '' }) => reason)
      end('held', [...new Set(reasons)].join('; '))
      return
    }
    if (!isSweep) {
      end('left', whyLeft())
      return
    }

    await folder.note(run => {
      run.tried = [...new Set([...run.tried, today])]
    })
    const isLastDay = folder.run.tried.length >= TRIED_DAYS
    if (isLastDay) {
      for (const [i, entry] of folder.run.entries.entries()) {
        if (!isWaiting(entry)) continue
        await refuseEntry(i, entry.code ?? 'not taken in three days')
      }
      if (isDone()) {
        await finish()
        return
      }
    }
    const reason = whyLeft()
    const isForAPerson =
      !folder.run.entries.some(isWaiting) &&
      folder.run.keys
        .filter(({ n }) => folder.keys.some(key => key.n === n))
        .every(key => FOR_A_PERSON.includes(key.reason ?? ''))
    if (!isLastDay && !isForAPerson) {
      end('left', reason)
      return
    }
    await folder.setAside(reason, now())
    end('stuck', reason)
  }

  // Each takes its first place in the queue as it starts, so in this order:
  const ranked = folders
    .map((folder, i) => ({
      folder,
      i,
      rank: unfitOf(folder) == null ? rankOf(folder, false) : ''
    }))
    .sort((a, b) => (a.rank < b.rank ? -1 : 1))
  const out: Settled[] = []
  await Promise.all(
    ranked.map(async ({ folder, i }) => {
      const settled: Settled = {
        folder: folder.name,
        state: 'left',
        refused: 0,
        costs: new Map()
      }
      out[i] = settled
      options.onBegin?.(settled)
      await settle(folder, settled).catch((error: unknown) => {
        settled.state = error instanceof KeyFault ? 'unfit' : 'error'
        settled.reason = errorMessage(error)
        settled.error = error
      })
    })
  )
  return out
}
