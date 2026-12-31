// The escrow: a private Space that has the keys of each wallet a scenario puts
// money in, from before the money moves until it is home again.
//
//   open/<UTC time, to the millisecond>-<lane>-<surface>/run.json
//   open/<…>/<wallet type without "wallet:">/<n>-<URI-encoded name>.json
//   swept/<…>/run.json      a folder that is done; it has no key
//   stuck/<…>/…             one that a person has to look at
//
//   - run.json is written first and says what each key is, and what money went
//     to it. It never holds a key: it is searched for each before it is
//     written.
//   - A key file is what `get-raw-private-key` answered, as it was: the pool
//     needs its `format` and `coinType`. A one-run key's is `{ "wif": … }`.
//   - Every write is read back and compared.
//
// This module moves files and decides nothing: settle.ts says when a key goes.
// A folder that does not add up has a `problem`, and is left as it is.

import {
  asArray,
  asBoolean,
  asJSON,
  asMaybe,
  asNumber,
  asObject,
  asOptional,
  asString,
  asValue
} from 'cleaners'

import { errorMessage } from '../../src/util/errorMessage'
import { pluginIdOf } from '../core/worlds'
import { asExact, asPlainObject } from '../fundPool/config'
import { Blocked, HarnessFault } from './errors'
import { rememberRawKeys } from './oneRun'
import { rememberedRunKeys, rememberRunKey } from './redact'
import { encodeStrictly, SpaceRefusal, type SpacesClient } from './spaces'
import type { Space } from './testingSecrets'

// What run.json says ------------------------------------------------------

export interface KeyNote {
  /** Its number in the folder, from 1. */
  n: number
  /** The wallet's name as it is in the key file's, which can be empty. */
  name: string
  walletType: string
  kind: 'wallet' | 'wif'
  /** A one-run key's. */
  address?: string
  /** The phone's sweep of a one-run key, once a wallet showed it. */
  sweep?: { txid: string; inBlock: boolean }
  /**
   * A wallet's, by currency: what its account showed to leave it, less what
   * came in beside the pool's payments, and what the pool brought home.
   */
  left?: Record<string, string>
  /**
   * A wallet's: whether the pool is done with it, and more than dust of what
   * it paid in is in none of that.
   */
  isShort?: boolean
  /** What the pool last answered for it, and why it was kept. */
  outcome?: string
  reason?: string
}

export interface FundNote {
  requestId: string
  /** The number of the key that it pays. */
  key: number
  currency: string
  nativeAmount: string
  /** `refused` only when nothing can have moved. */
  state: 'asked' | 'paid' | 'refused'
  /** The payment's own name in the pool, when an answer told it. */
  id?: string
  txid?: string
}

/** A send or a swap of the scenario's, for the pool's ledger. */
export interface EntryNote {
  kind: 'send' | 'swap'
  currency: string
  nativeAmount: string
  txid: string
  feeNative: string
  received?: { currency: string; nativeAmount: string }
  date?: string
  /**
   * `unclear` is one of a leased wallet that may be another holder's. The
   * ledger never gets it, and it holds the keys.
   */
  state: 'waiting' | 'entered' | 'refused' | 'unclear'
  code?: string
  /** Whether a block had it as the scenario ended. */
  inBlock?: boolean
  /** For a swap: what it gave has arrived. */
  payoutSeen?: boolean
  /** For a send: it is known that nothing more comes of it. */
  explained?: boolean
  /** The ledger may lack a spread, and the type the phone saved, if any. */
  spreadMissing?: boolean
  savedType?: string
}

export interface RunNote {
  opened: string
  runId: string
  lane: string
  scenario: string
  surface: string
  keys: KeyNote[]
  funds: FundNote[]
  /** The spend wallets it borrowed; `isBack` once the pool said one is home. */
  leases: Array<{ leaseId: string; chain: string; isBack?: boolean }>
  entries: EntryNote[]
  /**
   * Once every wallet was read and the first session went through their list
   * within its time, with the scenario's own code over by then. A failed look
   * for money holds nothing by itself. It is not passed when that was at a wallet
   * of the pool's types that came late, or at one of another type that only a new
   * sign-in lists. At one of another type in the first session's list it can be
   * passed: only `unseen` says that nobody looked there.
   */
  ended?: { at: string; passed: boolean }
  /**
   * In its place, the types of the wallets that could not be read. An empty list
   * counts as well: each was read, and the time was over before their list was
   * gone through, the scenario's own code still ran, or the process died as it
   * waited for a key that came late to be here.
   */
  unread?: string[]
  /**
   * The types, none of them the pool's, of the wallets that nobody could look
   * whether they got money. No key is kept for these.
   */
  unseen?: string[]
  /** The UTC days on which a sweep tried it. */
  tried: string[]
  /** The last UTC day on which the pool answered for its keys while held. */
  heldTurn?: string
  stuck?: { at: string; reason: string }
  swept?: string
}

// A field that is not known may be a rule that this code does not know, so
// such a file cannot be read:
const asRunNote = asExact<RunNote>({
  opened: asString,
  runId: asString,
  lane: asString,
  scenario: asString,
  surface: asString,
  keys: asArray(
    asExact<KeyNote>({
      n: asNumber,
      name: asString,
      walletType: asString,
      kind: asValue('wallet', 'wif'),
      address: asOptional(asString),
      sweep: asOptional(
        asExact<NonNullable<KeyNote['sweep']>>({
          txid: asString,
          inBlock: asBoolean
        })
      ),
      left: asOptional(asObject(asString)),
      isShort: asOptional(asBoolean),
      outcome: asOptional(asString),
      reason: asOptional(asString)
    })
  ),
  funds: asArray(
    asExact<FundNote>({
      requestId: asString,
      key: asNumber,
      currency: asString,
      nativeAmount: asString,
      state: asValue('asked', 'paid', 'refused'),
      id: asOptional(asString),
      txid: asOptional(asString)
    })
  ),
  leases: asArray(
    asExact<RunNote['leases'][number]>({
      leaseId: asString,
      chain: asString,
      isBack: asOptional(asBoolean)
    })
  ),
  entries: asArray(
    asExact<EntryNote>({
      kind: asValue('send', 'swap'),
      currency: asString,
      nativeAmount: asString,
      txid: asString,
      feeNative: asString,
      received: asOptional(
        asExact<NonNullable<EntryNote['received']>>({
          currency: asString,
          nativeAmount: asString
        })
      ),
      date: asOptional(asString),
      state: asValue('waiting', 'entered', 'refused', 'unclear'),
      code: asOptional(asString),
      inBlock: asOptional(asBoolean),
      payoutSeen: asOptional(asBoolean),
      explained: asOptional(asBoolean),
      spreadMissing: asOptional(asBoolean),
      savedType: asOptional(asString)
    })
  ),
  ended: asOptional(
    asExact<NonNullable<RunNote['ended']>>({ at: asString, passed: asBoolean })
  ),
  unread: asOptional(asArray(asString)),
  unseen: asOptional(asArray(asString)),
  tried: asArray(asString),
  heldTurn: asOptional(asString),
  stuck: asOptional(
    asExact<NonNullable<RunNote['stuck']>>({ at: asString, reason: asString })
  ),
  swept: asOptional(asString)
})

// None of these errs, since an error could quote what is in the file:
const asRunFile = asMaybe(asJSON(asRunNote))
const asKeyFile = asMaybe(asJSON(asPlainObject))
const asWifFile = asMaybe(asObject({ wif: asString }))

/** What a key file holds, as the pool's `recover` takes it. */
export type KeyContents =
  | { privateKeys: Record<string, unknown> }
  | { wif: string }

// Names -------------------------------------------------------------------

const RUN_JSON = 'run.json'
const NAME_LENGTH = 40

/** A wallet's name as a key file has it: cut, and with whole characters. */
const keptName = (name: string): string =>
  Array.from(name)
    .slice(0, NAME_LENGTH)
    .join('')
    .replace(/\p{Surrogate}/gu, '\uFFFD')

/** A key file's path in its folder. */
const keyFileOf = ({ n, name, walletType }: KeyNote): string =>
  `${pluginIdOf(walletType)}/${n}-${encodeStrictly(name)}.json`

/** The time in a folder's name, or nothing for a name of another form. */
export function folderTime(folder: string): Date | undefined {
  const [, time = ''] =
    /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)-./.exec(folder) ?? []
  const date = new Date(time)
  return Number.isNaN(date.getTime()) ? undefined : date
}

// The folders -------------------------------------------------------------

export type Place = 'open' | 'stuck'

/** A folder as a listing shows it. */
export interface ListedFolder {
  place: Place
  name: string
  /** The paths in it. */
  files: string[]
}

/** Why a folder does not add up, or nothing. */
function problemOf(run: RunNote, files: string[]): string | undefined {
  const numbers = new Set(run.keys.map(({ n }) => n))
  if (numbers.size !== run.keys.length) {
    return 'its run.json has two keys of one number'
  }
  if (run.funds.some(({ key }) => !numbers.has(key))) {
    return 'its run.json has a payment to a key that it does not name'
  }
  const named = new Set([RUN_JSON, ...run.keys.map(keyFileOf)])
  if (files.some(file => !named.has(file))) {
    return 'it has a file that its run.json does not name'
  }
}

export class Escrow {
  constructor(
    private readonly s3: SpacesClient,
    private readonly space: Space
  ) {}

  /** The objects under a prefix. A refusal blocks, since it needs a person. */
  private async objects(prefix: string): Promise<string[]> {
    const { key, bucket } = this.space
    try {
      return await this.s3.listObjects(key, bucket, prefix)
    } catch (error) {
      if (!(error instanceof SpaceRefusal)) throw error
      throw new Blocked(
        `the escrow did not list ${prefix}: ${errorMessage(error)}`
      )
    }
  }

  /** The folders under a prefix of their names, and the objects in none. */
  async list(
    place: Place,
    prefix = ''
  ): Promise<{ folders: ListedFolder[]; strays: string[] }> {
    const objects = await this.objects(`${place}/${prefix}`)
    const folders = new Map<string, ListedFolder>()
    const strays: string[] = []
    for (const object of objects) {
      const path = object.slice(place.length + 1)
      const slash = path.indexOf('/')
      const name = path.slice(0, Math.max(slash, 0))
      if (folderTime(name) == null) {
        strays.push(object)
        continue
      }
      const folder = folders.get(name) ?? { place, name, files: [] }
      folder.files.push(path.slice(slash + 1))
      folders.set(name, folder)
    }
    return {
      folders: [...folders.values()].sort((a, b) => (a.name < b.name ? -1 : 1)),
      strays
    }
  }

  /** The paths in one folder. */
  async files(place: Place, name: string): Promise<string[]> {
    const prefix = `${place}/${name}/`
    const objects = await this.objects(prefix)
    return objects.map(object => object.slice(prefix.length))
  }

  /** Reads an object, or answers nothing when there is none. */
  async read(object: string): Promise<Buffer | undefined> {
    const { key, bucket } = this.space
    return await this.s3.getObject(key, bucket, object)
  }

  /** Writes an object, private, and reads it back. */
  async write(object: string, body: string | Buffer): Promise<void> {
    const { key, bucket } = this.space
    let back: Buffer | undefined
    const type = 'application/json'
    // At a scenario's end nobody could write it again later:
    const options = { retries: true }
    try {
      await this.s3.putObject(key, bucket, object, body, type, options)
      back = await this.read(object)
    } catch (error) {
      throw new Blocked(
        `the escrow did not take ${object}: ${errorMessage(error)}`
      )
    }
    if (back?.equals(Buffer.from(body)) !== true) {
      throw new Blocked(`the escrow does not give ${object} back as written`)
    }
  }

  async delete(object: string): Promise<void> {
    const { key, bucket } = this.space
    await this.s3.deleteObject(key, bucket, object, { retries: true })
  }

  /** Makes a scenario's folder, with its run.json. */
  async open(
    run: Pick<RunNote, 'runId' | 'lane' | 'scenario' | 'surface'>,
    now: Date
  ): Promise<EscrowFolder> {
    for (let time = now.getTime(); ; ++time) {
      const opened = new Date(time).toISOString()
      const name = `${opened}-${run.lane}-${run.surface}`
      if ((await this.files('open', name)).length > 0) continue
      const folder = new EscrowFolder(this, 'open', name, [], {
        opened,
        ...run,
        keys: [],
        funds: [],
        leases: [],
        entries: [],
        tried: []
      })
      await folder.note(() => {})
      return folder
    }
  }

  /**
   * Reads a folder's run.json, and none of its keys. Answers nothing when the
   * folder is gone, since another process finished it.
   */
  async load(listed: ListedFolder): Promise<EscrowFolder | undefined> {
    const { place, name } = listed
    let { files } = listed
    const bytes = await this.read(`${place}/${name}/${RUN_JSON}`)
    if (bytes == null) {
      files = await this.files(place, name)
      if (files.length === 0) return undefined
    }
    const run = bytes == null ? undefined : asRunFile(String(bytes))
    const problem =
      bytes == null
        ? 'it has no run.json'
        : run == null
        ? 'its run.json cannot be read'
        : problemOf(run, files)
    return new EscrowFolder(this, place, name, files, run, problem)
  }
}

/** A key file that holds no key, so its folder does not add up either. */
export class KeyFault extends HarnessFault {}

export class EscrowFolder {
  private writing: Promise<void> = Promise.resolve()
  /** The write of run.json that waits for the one under way. */
  private waiting?: Promise<void>
  /** The number that each key file's contents got, for another try. */
  private readonly given = new WeakMap<object, number>()

  constructor(
    private readonly escrow: Escrow,
    readonly place: Place,
    readonly name: string,
    private files: string[],
    private noted?: RunNote,
    /** Why nobody can tell what this folder is. It is left as it is then. */
    readonly problem?: string
  ) {}

  /** What run.json says. Only `note` changes it. */
  get run(): Readonly<RunNote> {
    if (this.noted == null) throw new HarnessFault(`${this.name}: no run.json`)
    return this.noted
  }

  /** The keys whose file is here still. Any other is finished. */
  get keys(): KeyNote[] {
    return this.run.keys.filter(key => this.files.includes(keyFileOf(key)))
  }

  private at(path: string, place: string = this.place): string {
    return `${place}/${this.name}/${path}`
  }

  private runText(run: RunNote): string {
    const text = JSON.stringify(run, null, 2)
    const lower = text.toLowerCase()
    for (const key of rememberedRunKeys()) {
      const forms = [key, JSON.stringify(key).slice(1, -1)]
      if (forms.some(form => lower.includes(form.toLowerCase()))) {
        throw new HarnessFault(
          `${this.name}: its run.json would hold a private key, so it was not written`
        )
      }
    }
    return text
  }

  /**
   * Changes run.json. A change during a write is in the next one, with all others
   * that come until that begins.
   */
  async note(change: (run: RunNote) => void): Promise<void> {
    const next = structuredClone(this.run) as RunNote
    change(next)
    this.runText(next)
    this.noted = next
    if (this.waiting == null) {
      this.waiting = this.writing.then(async () => {
        this.waiting = undefined
        await this.escrow.write(this.at(RUN_JSON), this.runText(this.run))
      })
      this.writing = this.waiting.catch(() => {})
    }
    await this.waiting
  }

  /**
   * Puts a wallet's raw keys, or a one-run key as `{ wif }`, in the folder.
   * When this resolves the key was read back, and money may go to it. After an
   * error the same `contents` can be given again, and go into the same file.
   */
  async addKey(
    key: Pick<KeyNote, 'name' | 'walletType' | 'kind' | 'address'>,
    contents: Record<string, unknown>
  ): Promise<KeyNote> {
    const read = readContents(key.kind, contents)
    if (typeof read === 'string') {
      throw new HarnessFault(`escrow of a ${key.walletType} key: ${read}`)
    }
    const n =
      this.given.get(contents) ??
      Math.max(0, ...this.run.keys.map(key => key.n)) + 1
    const added: KeyNote = { ...key, name: keptName(key.name), n }
    const noted = this.note(run => {
      if (!run.keys.some(key => key.n === n)) run.keys.push(added)
    })
    // Not when `note` refused it, since another key can get the number then:
    if (this.run.keys.some(key => key.n === n)) this.given.set(contents, n)
    await noted
    const file = keyFileOf(added)
    await this.escrow.write(this.at(file), JSON.stringify(contents))
    this.files.push(file)
    return added
  }

  /**
   * Reads a key, and remembers it before anything else. Answers nothing when
   * the file is gone, and throws when it is no key.
   */
  async readKey(key: KeyNote): Promise<KeyContents | undefined> {
    const file = keyFileOf(key)
    const bytes = await this.escrow.read(this.at(file))
    if (bytes == null) {
      this.files = this.files.filter(item => item !== file)
      return undefined
    }
    const raw = asKeyFile(String(bytes))
    const read = raw == null ? 'it is no object' : readContents(key.kind, raw)
    if (typeof read === 'string') {
      throw new KeyFault(`its key ${key.n} cannot be read: ${read}`)
    }
    return read
  }

  /** Deletes a key file for good. Only settle.ts calls this, by its one rule. */
  async deleteKey(key: KeyNote): Promise<void> {
    const file = keyFileOf(key)
    await this.escrow.delete(this.at(file))
    this.files = this.files.filter(item => item !== file)
  }

  /** Moves run.json to `swept/`, once no key is left. */
  async finish(now: Date): Promise<void> {
    await this.writing
    // Asked anew, since a key that this process does not know must stay:
    const files = await this.escrow.files(this.place, this.name)
    if (files.length === 0) return
    if (files.some(file => file !== RUN_JSON)) {
      throw new HarnessFault(`${this.name}: it has a key that nobody asked for`)
    }
    const swept: RunNote = { ...this.run, swept: now.toISOString() }
    await this.escrow.write(this.at(RUN_JSON, 'swept'), this.runText(swept))
    await this.escrow.delete(this.at(RUN_JSON))
  }

  /**
   * Moves the folder to `stuck/`. The reason is noted first, so that a move
   * that was cut short is known as one and is gone on with. Each key is there
   * twice before it is there once.
   */
  async setAside(reason: string, now: Date): Promise<void> {
    await this.note(run => {
      run.stuck ??= { at: now.toISOString(), reason }
    })
    await this.escrow.write(this.at(RUN_JSON, 'stuck'), this.runText(this.run))
    for (const file of await this.escrow.files(this.place, this.name)) {
      if (file === RUN_JSON) continue
      const bytes = await this.escrow.read(this.at(file))
      if (bytes == null) continue
      await this.escrow.write(this.at(file, 'stuck'), bytes)
      await this.escrow.delete(this.at(file))
    }
    await this.escrow.delete(this.at(RUN_JSON))
  }
}

/** Remembers and answers what a key file holds, or says why it is none. */
function readContents(
  kind: KeyNote['kind'],
  raw: Record<string, unknown>
): KeyContents | string {
  if (kind === 'wif') {
    const file = asWifFile(raw)
    if (file == null) return 'it has no wif'
    try {
      rememberRunKey(file.wif)
    } catch (error) {
      return errorMessage(error)
    }
    return file
  }
  const { secrets, refused } = rememberRawKeys(raw)
  if (refused.length > 0) return refused.join('; ')
  if (secrets === 0) return 'it has no field that is known to be a key'
  return { privateKeys: raw }
}
