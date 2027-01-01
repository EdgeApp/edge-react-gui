// The pool's ledger: `<ledgerDir>/<YYYY-MM>.jsonl`, one JSON object a line,
// only ever appended. It is what the caps, the holds and the answers to a
// repeated request are rebuilt from, so it fails closed:
//
//   - every line passes the same checks when it is written and when it is read
//     back, and one that does not fit stops the service from starting;
//   - the files name each other, so a missing one is never taken for a new
//     month. Only `initLedger` makes the first;
//   - an append is a synchronous write and fsync. After one that fails, nothing
//     more is written until a restart has read the files again;
//   - one process at a time holds the ledger, by the system's own lock.
//
// A refusal names the file and the line, never what the line holds.

import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  writeSync
} from 'node:fs'
import { dirname, join } from 'node:path'

import {
  asEither,
  asJSON,
  asNull,
  asString,
  asValue,
  type Cleaner
} from 'cleaners'

import {
  asCount,
  asDay,
  asExact,
  asList,
  asText,
  PrivateFileError,
  readPrivateFile
} from './config'
import { OwnError } from './errors'
import { asMicros, asNativeAmount } from './money'
import { rulesOf } from './plugins'

/** The ledger cannot be read or written, so nothing that needs it may happen. */
export class LedgerUnavailable extends OwnError {
  readonly code = 'ledger unavailable'
}

/** Another process has the ledger, as the service does while it runs. */
export class LedgerInUse extends LedgerUnavailable {}

/** An entry that the ledger's own state does not allow. Nothing was written. */
export class LedgerRefusal extends OwnError {}

/**
 * Whether a payment that is saved can still be entered as never sent: only
 * where the chain gives each payment a number, which a dropped one blocks.
 */
export const canVoidSaved = (pluginId: string): boolean =>
  rulesOf(pluginId).readNumber != null

/** The UTC day of a moment, `YYYY-MM-DD`. */
export const dayOf = (time: Date): string => time.toISOString().slice(0, 10)

/** The month of a day, `YYYY-MM`. */
export const monthOf = (day: string): string => day.slice(0, 7)

// ---------------------------------------------------------------------------
// The lines

/** `asValue` for strings, which keeps each one's own type inside a shape. */
export const oneOf = <T extends string>(...values: T[]): Cleaner<T> =>
  asValue(...values)

const asTime: Cleaner<string> = raw => {
  const text = asString(raw)
  const time = new Date(text)
  if (Number.isNaN(time.getTime()) || time.toISOString() !== text) {
    throw new TypeError('Expected a time in UTC')
  }
  return text
}

const asMonth: Cleaner<string> = raw => {
  const text = asString(raw)
  asDay(`${text}-01`)
  return text
}

const orNull = <T>(clean: Cleaner<T>): Cleaner<T | null> =>
  asEither(clean, asNull)

const asFileHead = { v: asValue(1), id: asText, at: asTime }

/** `day` is the UTC day an entry counts on, and names its file. */
const asHead = { ...asFileHead, day: asDay }

const runShape = {
  runId: asText,
  lane: asText,
  scenario: asText,
  surface: asText
}

/** The caller's run; null for the service's own work. */
const asRun = orNull(asExact(runShape))

const LINES = {
  /** A file's first line. */
  month: asExact({
    ...asFileHead,
    kind: oneOf('month'),
    month: asMonth,
    previous: orNull(asMonth)
  }),
  /** In a file that has a later one: that file's month. */
  next: asExact({ ...asFileHead, kind: oneOf('next'), month: asMonth }),

  /** A spend about to be broadcast. */
  intent: asExact({
    ...asHead,
    kind: oneOf('intent'),
    purpose: oneOf(
      'fund',
      'topUp',
      'return',
      'activation',
      'feeCoinTopUp',
      'recovery'
    ),
    /** The request key; null for a return or a recovery, which need none. */
    key: orNull(asText),
    leaseId: orNull(asText),
    chain: asText,
    pluginId: asText,
    /** The wallet the money leaves, or a swept key's hash. */
    source: asText,
    /** The wallet whose transactions show it. */
    walletId: asText,
    address: asText,
    currency: asText,
    tokenId: orNull(asText),
    nativeAmount: asNativeAmount,
    /** In the chain's fee coin. */
    feeNative: asNativeAmount,
    feeMicros: asMicros,
    run: asRun,
    /** Null where the chain learns it only at the broadcast. */
    txid: orNull(asText),
    /** The sequence or nonce it was signed with, where the chain has one. */
    signedWith: orNull(asNativeAmount),
    /**
     * The coins it spends on Litecoin, Dogecoin and Bitcoin, and null on any
     * other chain. Of two payments that share one, only one can ever land. An
     * older entry has null where it is no sweep.
     */
    coins: orNull(asList(asText))
  }),
  sent: asExact({
    ...asHead,
    kind: oneOf('sent'),
    intent: asText,
    txid: asText
  }),
  /** The sending wallet knows the transaction. */
  saved: asExact({ ...asHead, kind: oneOf('saved'), intent: asText }),
  /** It was not sent, or it can never land. */
  void: asExact({
    ...asHead,
    kind: oneOf('void'),
    intent: asText,
    reason: oneOf('settled', 'repeated txid', 'coins spent')
  }),

  /** A transaction the service did not make. */
  record: asExact({
    ...asHead,
    kind: oneOf('record'),
    what: oneOf('send', 'return', 'swap', 'topUp'),
    chain: asText,
    pluginId: asText,
    currency: asText,
    tokenId: orNull(asText),
    nativeAmount: asNativeAmount,
    feeNative: asNativeAmount,
    feeMicros: asMicros,
    spreadMicros: asMicros,
    received: orNull(
      asExact({ currency: asText, nativeAmount: asNativeAmount })
    ),
    run: asRun,
    txid: asText
  }),
  /** A balance too small to recover; no amount where the engine gives none. */
  dust: asExact({
    ...asHead,
    kind: oneOf('dust'),
    chain: asText,
    currency: asText,
    nativeAmount: orNull(asNativeAmount),
    source: asText,
    run: asRun
  }),

  /** Its id is the lease's id. */
  lease: asExact({
    ...asHead,
    kind: oneOf('lease'),
    key: asText,
    /** The whole request, so that a repeat can be told from another one. */
    body: asExact({
      ...runShape,
      requestId: asText,
      chain: asText,
      ttlMinutes: asCount,
      currency: orNull(asText),
      nativeAmount: orNull(asNativeAmount)
    }),
    walletId: asText,
    expiresAt: asTime
  }),
  returning: asExact({ ...asHead, kind: oneOf('returning'), lease: asText }),
  released: asExact({ ...asHead, kind: oneOf('released'), lease: asText }),

  /** A spend wallet out of service, and the one that took its place. */
  retiring: asExact({
    ...asHead,
    kind: oneOf('retiring'),
    chain: asText,
    walletId: asText
  }),
  replaced: asExact({
    ...asHead,
    kind: oneOf('replaced'),
    walletId: asText,
    replacement: asText,
    /** What the replacement holds, in the chain's coin. Not a fee. */
    reserve: asNativeAmount
  }),

  /** A recovery's wallet, by the hash of its key. */
  imported: asExact({
    ...asHead,
    kind: oneOf('imported'),
    chain: asText,
    walletId: asText,
    keyHash: asText
  }),
  archived: asExact({
    ...asHead,
    kind: oneOf('archived'),
    walletId: asText
  })
}

type Kind = keyof typeof LINES
type LineOf<K extends Kind> = ReturnType<(typeof LINES)[K]>
type EntryKind = Exclude<Kind, 'month' | 'next'>

export type FileLine = LineOf<'month' | 'next'>
export type IntentLine = LineOf<'intent'>
export type LeaseLine = LineOf<'lease'>
/** Any line but the ones that chain the files. */
export type Entry = { [K in EntryKind]: LineOf<K> }[EntryKind]

/** An entry to append. The ledger gives it the rest. */
export type NewEntry = {
  [K in EntryKind]: Omit<LineOf<K>, 'v' | 'id' | 'at' | 'day'> & {
    id?: string
    /** Today, if left out; a line about an intent always takes the intent's. */
    day?: string
  }
}[EntryKind]

/** What stays in a wallet or on a key, of one currency. */
type Dust = Pick<LineOf<'dust'>, 'source' | 'currency' | 'nativeAmount'>
const dustKey = ({ source, currency }: Dust): string =>
  JSON.stringify([source, currency])

function asLine(raw: any): Entry | FileLine {
  const kind: unknown = raw?.kind
  if (typeof kind !== 'string' || !Object.hasOwn(LINES, kind)) {
    throw new TypeError('Unknown kind')
  }
  return LINES[kind as Kind](raw)
}

// ---------------------------------------------------------------------------
// The state

/** A spend: unresolved until sent or void, and open until saved or void. */
export interface IntentState {
  readonly line: IntentLine
  /** The txid it was sent with, once it is known to be sent. */
  sentTxid?: string
  /** The time of its `sent` line. */
  sentAt?: string
  saved: boolean
  void: boolean
}

export interface LeaseState {
  readonly line: LeaseLine
  stage: 'held' | 'returning' | 'released'
  /** The time of its `returning` line. */
  returningAt?: string
}

export interface RetirementState {
  readonly chain: string
  replacement?: {
    walletId: string
    inServiceSince: string
    /** The time of its `replaced` line. */
    at: string
  }
}

export interface RecoveryWallet {
  readonly walletId: string
  readonly chain: string
  /** The time of its last `imported` line. */
  importedAt: string
}

/** One txid, however it is written: hex goes without case or `0x`. */
export const sameTxid = (txid: string): string =>
  /^(0x)?[0-9a-f]{64}$/i.test(txid)
    ? txid.replace(/^0x/i, '').toLowerCase()
    : txid

/**
 * One address, however it is written: hex has no case, and a bech32 one is the
 * same in capitals. No other form in capitals has a 1 in it.
 */
export const sameAddress = (address: string): string =>
  /^0x/i.test(address) || /^[A-Z]+1[A-Z0-9]+$/.test(address)
    ? address.toLowerCase()
    : address

function found<T>(map: Map<string, T>, id: string): T {
  const item = map.get(id)
  if (item == null) throw new LedgerRefusal('The ledger has no such entry')
  return item
}

function push<T>(map: Map<string, T[]>, key: string, item: T): void {
  const items = map.get(key)
  if (items == null) map.set(key, [item])
  else items.push(item)
}

/** What the ledger's lines add up to. */
export class LedgerState {
  readonly intents = new Map<string, IntentState>()
  /** The intents still open, by id: each holds its source. */
  readonly open = new Map<string, IntentState>()
  readonly leases = new Map<string, LeaseState>()
  /** By the retired wallet's id. */
  readonly retirements = new Map<string, RetirementState>()
  /** By the key's hash. */
  readonly recoveries = new Map<string, RecoveryWallet>()
  /** The wallets of retirements and recoveries that are archived now. */
  readonly archived = new Set<string>()

  private readonly ids = new Set<string>()
  private readonly byKey = new Map<string, string>()
  private readonly byTxid = new Map<string, string>()
  private readonly bySource = new Map<string, IntentState[]>()
  private readonly byAddress = new Map<string, IntentState[]>()
  private readonly heldWallets = new Map<string, string>()
  private readonly leaseByKey = new Map<string, string>()
  private readonly micros = new Map<string, number>()
  private readonly rations = new Map<string, number>()
  /** The amount of the last `dust` line, by source and currency. */
  private readonly dust = new Map<string, string | null>()
  private readonly ran = new Map<
    string,
    Map<string, { lane: string; surface: string }>
  >()

  /** What counts on a day or in a month: fees and spreads, open spends too. */
  spentMicros(dayOrMonth: string): number {
    return this.micros.get(dayOrMonth) ?? 0
  }

  /** The `fund`s and lease top-ups of a currency on a day, but void ones. */
  fundsOn(day: string, currency: string): number {
    return this.rations.get(`${day} ${currency}`) ?? 0
  }

  /** The lanes that ran on a day, each with its surface. */
  ranOn(day: string): Array<{ lane: string; surface: string }> {
    return [...(this.ran.get(day)?.values() ?? [])]
  }

  /** The payment or record a txid belongs to. A void payment has none. */
  ownerOfTxid(pluginId: string, txid: string): string | undefined {
    return this.byTxid.get(`${pluginId} ${sameTxid(txid)}`)
  }

  /** The payment made under a request key, unless it is void. */
  paymentFor(key: string): IntentState | undefined {
    const id = this.byKey.get(key)
    return id == null ? undefined : this.intents.get(id)
  }

  /** The open intent that keeps a source on hold: no new spend may leave it. */
  holdOn(source: string): IntentState | undefined {
    for (const intent of this.open.values()) {
      if (intent.line.source === source) return intent
    }
  }

  /** Every payment out of a source, void ones too, oldest first. */
  paymentsFrom(source: string): readonly IntentState[] {
    return this.bySource.get(source) ?? []
  }

  /** Every payment to an address, void ones too, oldest first. */
  paymentsTo(address: string): readonly IntentState[] {
    return this.byAddress.get(sameAddress(address)) ?? []
  }

  /** Whether the last entry of what stays in a source has this amount too. */
  hasDust(dust: Dust): boolean {
    return this.dust.get(dustKey(dust)) === dust.nativeAmount
  }

  /** The lease that has a wallet, until its return is over. */
  leaseOf(walletId: string): LeaseState | undefined {
    const id = this.heldWallets.get(walletId)
    return id == null ? undefined : this.leases.get(id)
  }

  /** The lease given for a request key, also once it is over. */
  leaseFor(key: string): LeaseState | undefined {
    const id = this.leaseByKey.get(key)
    return id == null ? undefined : this.leases.get(id)
  }

  /** The leases whose return is not over. */
  openLeases(): LeaseState[] {
    return [...this.heldWallets.values()].map(id => found(this.leases, id))
  }

  /** Why a line cannot come next, or undefined when it can. */
  refusal(line: Entry): string | undefined {
    if (this.ids.has(line.id)) return 'repeats an id'
    switch (line.kind) {
      case 'intent':
        if (line.key != null && this.paymentFor(line.key) != null) {
          return 'pays a request that has a payment'
        }
        if (this.holdOn(line.source) != null) return 'spends from a hold'
        if (
          line.txid != null &&
          this.ownerOfTxid(line.pluginId, line.txid) != null
        ) {
          return 'repeats a txid'
        }
        return
      case 'sent':
      case 'saved':
      case 'void':
        return this.spendRefusal(line)
      case 'record':
        return this.ownerOfTxid(line.pluginId, line.txid) == null
          ? undefined
          : 'repeats a txid'
      case 'lease':
        if (this.leaseByKey.has(line.key)) {
          return 'answers a request that has a lease'
        }
        return this.heldWallets.has(line.walletId) ||
          this.retirements.has(line.walletId)
          ? 'leases a wallet that is not free'
          : undefined
      case 'returning':
        return this.leases.get(line.lease)?.stage === 'held'
          ? undefined
          : 'returns a lease that is not held'
      case 'released':
        return this.leases.get(line.lease)?.stage === 'returning'
          ? undefined
          : 'releases a lease that is not returning'
      case 'retiring':
        if (this.leaseOf(line.walletId)?.stage === 'held') {
          return 'retires a wallet that is held'
        }
        return this.retirements.has(line.walletId)
          ? 'retires a wallet twice'
          : undefined
      case 'replaced': {
        const retirement = this.retirements.get(line.walletId)
        return retirement != null && retirement.replacement == null
          ? undefined
          : 'replaces a wallet that is not retiring'
      }
      case 'dust':
      case 'imported':
      case 'archived':
        return undefined
    }
  }

  private spendRefusal(
    line: LineOf<'sent' | 'saved' | 'void'>
  ): string | undefined {
    const intent = this.intents.get(line.intent)
    if (intent == null) return `is a ${line.kind} with no intent`
    if (intent.void) return 'follows the void of its intent'
    if (line.day !== intent.line.day) return "is not on its intent's day"
    if (line.kind === 'void') {
      return intent.saved && !canVoidSaved(intent.line.pluginId)
        ? 'voids a saved payment, which this chain does not allow'
        : undefined
    }
    if (line.kind === 'saved') {
      if (intent.saved) return 'saves a payment twice'
      return intent.sentTxid == null ? 'saves a payment not sent' : undefined
    }
    if (intent.sentTxid != null) return 'sends a payment twice'
    const owner = this.ownerOfTxid(intent.line.pluginId, line.txid)
    return owner == null || owner === line.intent ? undefined : 'repeats a txid'
  }

  /** Enters a line that `refusal` let through. */
  apply(line: Entry): void {
    this.ids.add(line.id)
    switch (line.kind) {
      case 'intent': {
        const intent: IntentState = { line, saved: false, void: false }
        this.intents.set(line.id, intent)
        this.open.set(line.id, intent)
        push(this.bySource, line.source, intent)
        push(this.byAddress, sameAddress(line.address), intent)
        if (line.key != null) this.byKey.set(line.key, line.id)
        if (line.txid != null) this.own(line.pluginId, line.txid, line.id)
        this.count(intent.line, 1)
        this.noteRun(line.day, line.run)
        break
      }
      case 'sent': {
        const intent = found(this.intents, line.intent)
        intent.sentTxid = line.txid
        intent.sentAt = line.at
        this.own(intent.line.pluginId, line.txid, line.intent)
        break
      }
      case 'saved':
        found(this.intents, line.intent).saved = true
        this.open.delete(line.intent)
        break
      case 'void': {
        const intent = found(this.intents, line.intent)
        const { key, pluginId, txid } = intent.line
        intent.void = true
        this.open.delete(line.intent)
        this.count(intent.line, -1)
        if (key != null) this.byKey.delete(key)
        for (const own of [txid, intent.sentTxid]) {
          if (own != null) this.byTxid.delete(`${pluginId} ${sameTxid(own)}`)
        }
        break
      }
      case 'record':
        this.own(line.pluginId, line.txid, line.id)
        this.addMicros(line.day, line.feeMicros + line.spreadMicros)
        this.noteRun(line.day, line.run)
        break
      case 'dust':
        this.dust.set(dustKey(line), line.nativeAmount)
        this.noteRun(line.day, line.run)
        break
      case 'lease':
        this.leases.set(line.id, { line, stage: 'held' })
        this.heldWallets.set(line.walletId, line.id)
        this.leaseByKey.set(line.key, line.id)
        this.noteRun(line.day, line.body)
        break
      case 'returning': {
        const lease = found(this.leases, line.lease)
        lease.stage = 'returning'
        lease.returningAt = line.at
        break
      }
      case 'released': {
        const lease = found(this.leases, line.lease)
        lease.stage = 'released'
        this.heldWallets.delete(lease.line.walletId)
        break
      }
      case 'retiring':
        this.retirements.set(line.walletId, { chain: line.chain })
        break
      case 'replaced':
        found(this.retirements, line.walletId).replacement = {
          walletId: line.replacement,
          inServiceSince: line.day,
          at: line.at
        }
        break
      case 'imported':
        this.archived.delete(line.walletId)
        this.recoveries.set(line.keyHash, {
          walletId: line.walletId,
          chain: line.chain,
          importedAt: line.at
        })
        break
      case 'archived':
        this.archived.add(line.walletId)
        break
    }
  }

  private own(pluginId: string, txid: string, owner: string): void {
    this.byTxid.set(`${pluginId} ${sameTxid(txid)}`, owner)
  }

  /** Adds an intent's fee and ration to its day, or takes them back. */
  private count(line: IntentLine, sign: 1 | -1): void {
    this.addMicros(line.day, sign * line.feeMicros)
    if (line.purpose !== 'fund' && line.purpose !== 'topUp') return
    const key = `${line.day} ${line.currency}`
    this.rations.set(key, (this.rations.get(key) ?? 0) + sign)
  }

  private addMicros(day: string, micros: number): void {
    for (const period of [day, monthOf(day)]) {
      this.micros.set(period, this.spentMicros(period) + micros)
    }
  }

  private noteRun(
    day: string,
    run: { lane: string; surface: string } | null
  ): void {
    if (run == null) return
    const { lane, surface } = run
    const lanes = this.ran.get(day) ?? new Map()
    this.ran.set(
      day,
      lanes.set(JSON.stringify([lane, surface]), { lane, surface })
    )
  }
}

// ---------------------------------------------------------------------------
// The files

const LOCK_FILE = 'ledger.lock'
/** macOS's O_EXLOCK, which Node does not name: the open takes the lock. */
const O_EXLOCK = 0x20

const fileOf = (month: string): string => `${month}.jsonl`
/** A month's file that `createMonthFile` has not finished. */
const UNFINISHED = /^\d{4}-\d\d\.jsonl\.tmp$/

/** The system's code for what went wrong, which holds no path. */
const codeOf = (error: any): string => String(error?.code ?? 'unknown')

/** One month's file as it was read. */
interface MonthFile {
  month: string
  previous: string | null
  next?: string
  entries: Array<{ line: Entry; number: number }>
}

/**
 * Makes the ledger's directory and its first file. A directory that holds
 * anything is refused: it may be a ledger that will not load, and a new one
 * beside it would forget what was spent. Only a first file that was never
 * finished, as a full disk or a kill leaves one, is no ledger.
 */
export function initLedger(dir: string, now: Date): void {
  try {
    if (lstatSync(dir, { throwIfNoEntry: false }) == null) {
      mkdirSync(dir, { mode: 0o700 })
    } else {
      const names = lstatSync(dir).isDirectory() ? readdirSync(dir) : [dir]
      if (!names.every(name => UNFINISHED.test(name)) || names.length > 1) {
        throw new LedgerUnavailable('The ledger directory is in use already')
      }
      for (const name of names) rmSync(join(dir, name))
      chmodSync(dir, 0o700)
    }
    createMonthFile(dir, monthOf(dayOf(now)), null, now)
    syncDir(dirname(dir))
  } catch (error) {
    if (error instanceof LedgerUnavailable) throw error
    throw new LedgerUnavailable(`The ledger cannot be made (${codeOf(error)})`)
  }
}

/** The open ledger: its state in memory, and the only code that appends. */
export class Ledger {
  readonly state = new LedgerState()
  private readonly months: string[] = []
  private lockFd: number | undefined
  private broken = false

  /** Takes the lock, then reads and checks every file. */
  constructor(private readonly dir: string, private readonly now: () => Date) {
    checkDir(dir)
    // Before the lock's file is made, which would keep `initLedger` out:
    listMonths(dir)
    this.lockFd = takeLock(join(dir, LOCK_FILE))
    try {
      this.load()
    } catch (error) {
      this.close()
      throw error
    }
  }

  /** Whether entries can still be appended. */
  get available(): boolean {
    return this.lockFd != null && !this.broken
  }

  /** Lets another process have the ledger. Nothing can be appended after. */
  close(): void {
    if (this.lockFd != null) closeSync(this.lockFd)
    this.lockFd = undefined
  }

  /**
   * Appends an entry durably and enters it in the state, with nothing in
   * between that another request could run in. An entry that does not fit is a
   * `LedgerRefusal`, with nothing written.
   */
  append(entry: NewEntry): Entry {
    this.checkAvailable()
    const now = this.now()
    let day = entry.day ?? dayOf(now)
    if ('intent' in entry) {
      day = this.state.intents.get(entry.intent)?.line.day ?? day
    }
    let line: Entry
    try {
      line = asLine({
        id: randomUUID(),
        ...entry,
        v: 1,
        at: now.toISOString(),
        day
      }) as Entry
    } catch (error) {
      throw new LedgerRefusal(
        `The ledger takes no such ${entry.kind}: ${String(error)}`
      )
    }
    const refusal = this.state.refusal(line)
    if (refusal != null) {
      throw new LedgerRefusal(`The ${line.kind} entry ${refusal}`)
    }
    // A payment's lines go with the day it was reserved for, whose file is
    // there. Every other line is of now:
    const month = monthOf(day)
    const isOfPayment = 'intent' in entry || entry.day != null
    if (!isOfPayment || !this.months.includes(month)) this.openMonth(month)
    this.durably(() => {
      appendLine(join(this.dir, fileOf(month)), line)
    })
    this.state.apply(line)
    return line
  }

  /**
   * Enters what stays in a wallet or on a key. The same amount as the last
   * time is the same money, which has its entry.
   */
  appendDust(dust: Omit<Extract<NewEntry, { kind: 'dust' }>, 'kind'>): void {
    this.checkAvailable()
    if (!this.state.hasDust(dust)) this.append({ ...dust, kind: 'dust' })
  }

  /**
   * Makes the file of the month that it is now, unless the ledger has it. When
   * the clock went back past the last one's beginning, nothing can be entered:
   * the files are read oldest first, so an older one would have a line that
   * follows from a newer one's.
   */
  openMonth(month: string): void {
    this.checkAvailable()
    const last = this.months[this.months.length - 1]
    if (month === last) return
    if (month < last) {
      throw new LedgerUnavailable(
        `The clock went back: ${month} is before ${fileOf(last)}`
      )
    }
    const now = this.now()
    this.durably(() => {
      createMonthFile(this.dir, month, last, now)
      appendLine(join(this.dir, fileOf(last)), nextLine(month, now))
    })
    this.months.push(month)
  }

  private checkAvailable(): void {
    if (!this.available) {
      throw new LedgerUnavailable(
        'The ledger is closed, or could not be written since the last start'
      )
    }
  }

  /** Runs a write. One that fails may have left half a line, so it is the last. */
  private durably(write: () => void): void {
    try {
      write()
    } catch (error) {
      this.broken = true
      throw new LedgerUnavailable(
        `The ledger could not be written (${codeOf(error)})`
      )
    }
  }

  private load(): void {
    const files = listMonths(this.dir).map(month => readMonth(this.dir, month))
    const unlinked = checkChain(files)
    for (const { month, entries } of files) {
      for (const { line, number } of entries) {
        const refusal = this.state.refusal(line)
        if (refusal != null) throw badLine(month, number, refusal)
        this.state.apply(line)
      }
      this.months.push(month)
    }
    // A crash came between the new file and the line that names it:
    if (unlinked != null) {
      const { month, previous } = unlinked
      this.durably(() => {
        appendLine(
          join(this.dir, fileOf(previous)),
          nextLine(month, this.now())
        )
      })
    }
  }
}

const badLine = (
  month: string,
  number: number,
  reason: string
): LedgerUnavailable =>
  new LedgerUnavailable(`${fileOf(month)} line ${number} ${reason}`)

/** Reads something of the ledger directory. */
function readDir<T>(read: () => T): T {
  try {
    return read()
  } catch (error) {
    throw new LedgerUnavailable(
      `The ledger directory cannot be read (${codeOf(error)})`
    )
  }
}

function checkDir(dir: string): void {
  const stat = readDir(() => lstatSync(dir, { throwIfNoEntry: false }))
  if (stat == null) {
    throw new LedgerUnavailable('The ledger directory is missing')
  }
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o077) !== 0
  ) {
    throw new LedgerUnavailable(
      "The ledger directory is not this user's own directory with mode 0700"
    )
  }
}

/** The months that have a file, oldest first. */
function listMonths(dir: string): string[] {
  const all = readDir(() => readdirSync(dir))
  const names = all.filter(name => name.endsWith('.jsonl'))
  const months = names.map(name => name.slice(0, -'.jsonl'.length)).sort()
  for (const month of months) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new LedgerUnavailable(
        'The ledger directory holds a file of no month'
      )
    }
  }
  if (months.length === 0) {
    throw new LedgerUnavailable('The ledger directory has no month file')
  }
  return months
}

function readMonth(dir: string, month: string): MonthFile {
  let text: string
  try {
    text = readPrivateFile(join(dir, fileOf(month)))
  } catch (error) {
    const reason =
      error instanceof PrivateFileError ? error.reason : 'cannot be read'
    throw new LedgerUnavailable(`${fileOf(month)} ${reason}`)
  }
  const texts = text.split('\n')
  if (texts.pop() !== '') {
    throw badLine(month, texts.length + 1, 'is unfinished: it has no newline')
  }
  const file: MonthFile = { month, previous: null, entries: [] }
  texts.forEach((lineText, i) => {
    const number = i + 1
    let line: Entry | FileLine
    try {
      line = asJSON(asLine)(lineText)
    } catch {
      // Neither the parser's message nor the cleaner's: both can quote it.
      throw badLine(month, number, 'is not a ledger line')
    }
    if ((line.kind === 'month') !== (i === 0)) {
      throw badLine(month, number, 'is out of place')
    }
    if (line.kind === 'month') {
      if (line.month !== month) {
        throw badLine(month, number, 'names another month')
      }
      file.previous = line.previous
    } else if (line.kind === 'next') {
      if (file.next != null) throw badLine(month, number, 'is out of place')
      file.next = line.month
    } else if (monthOf(line.day) !== month) {
      throw badLine(month, number, 'belongs to another month')
    } else {
      file.entries.push({ line, number })
    }
  })
  if (texts.length === 0) throw badLine(month, 1, 'is missing')
  return file
}

/**
 * Checks that the files are one chain, from one first file to one last.
 * Answers the last file when the one before it does not name it yet.
 */
function checkChain(
  files: MonthFile[]
): { month: string; previous: string } | undefined {
  let unlinked: { month: string; previous: string } | undefined
  files.forEach((file, i) => {
    const before = files[i - 1]
    const after = files[i + 1]
    if (file.previous !== (before?.month ?? null)) {
      throw new LedgerUnavailable(
        file.previous == null
          ? `${fileOf(
              file.month
            )} says that it is the first file, and it is not`
          : `${fileOf(file.previous)} is missing: ${fileOf(
              file.month
            )} names it`
      )
    }
    if (file.next === after?.month) return
    if (file.next != null) {
      throw new LedgerUnavailable(
        `${fileOf(file.next)} is missing: ${fileOf(file.month)} names it`
      )
    }
    // Nothing is entered in a new file before the earlier one names it:
    if (
      i !== files.length - 2 ||
      after.entries.length > 0 ||
      after.next != null
    ) {
      throw new LedgerUnavailable(
        `${fileOf(file.month)} does not name ${fileOf(after.month)}`
      )
    }
    unlinked = { month: after.month, previous: file.month }
  })
  return unlinked
}

/**
 * Takes the lock for this process. The system drops it when the process ends,
 * however it ends, so no lock is ever stale and the file is never deleted.
 */
function takeLock(path: string): number {
  if (process.platform !== 'darwin') {
    throw new LedgerUnavailable('The ledger can only be locked on macOS')
  }
  try {
    return openSync(
      path,
      constants.O_RDWR |
        constants.O_CREAT |
        constants.O_NONBLOCK |
        constants.O_NOFOLLOW |
        O_EXLOCK,
      0o600
    )
  } catch (error: any) {
    if (error?.code === 'EAGAIN') {
      throw new LedgerInUse('The ledger is in use by another process')
    }
    throw new LedgerUnavailable(
      `The ledger cannot be locked (${codeOf(error)})`
    )
  }
}

const nextLine = (month: string, now: Date): FileLine => ({
  v: 1,
  id: randomUUID(),
  at: now.toISOString(),
  kind: 'next',
  month
})

/** Makes a month's file whole under another name first, so it is never half there. */
function createMonthFile(
  dir: string,
  month: string,
  previous: string | null,
  now: Date
): void {
  const line: FileLine = {
    v: 1,
    id: randomUUID(),
    at: now.toISOString(),
    kind: 'month',
    month,
    previous
  }
  const path = join(dir, fileOf(month))
  const unfinished = `${path}.tmp`
  rmSync(unfinished, { force: true })
  writeLine(
    unfinished,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    line
  )
  renameSync(unfinished, path)
  syncDir(dir)
}

/** Never makes the file: one that is gone must not start again empty. */
const appendLine = (path: string, line: Entry | FileLine): void => {
  writeLine(
    path,
    constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW,
    line
  )
}

function writeLine(path: string, flags: number, line: Entry | FileLine): void {
  const fd = openSync(path, flags, 0o600)
  try {
    const bytes = Buffer.from(JSON.stringify(line) + '\n')
    let done = 0
    while (done < bytes.length) done += writeSync(fd, bytes, done)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function syncDir(dir: string): void {
  const fd = openSync(dir, constants.O_RDONLY)
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
