import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync
} from 'node:fs'

import { base58Encode } from './base58.ts'
import { CAPTCHA_MODES, isCaptchaMode } from './captcha.ts'
import { asCoinrank, type Coinrank, writeCoinrank } from './coinrank.ts'
import type { StackConfig, StackUnit } from './config.ts'
import { type CouchClient, type CouchDoc, purgeBatches } from './couch.ts'
import { asFixedRates, type FixedRates } from './fixedRates.ts'
import type { RedisClient } from './redis.ts'
import {
  asWorldFiles,
  findOwnedDocs,
  isWorldName,
  readWorld,
  type WorldFiles
} from './world.ts'

export interface ControlDeps {
  config: StackConfig
  couch: CouchClient
  /** systemd's word for a unit's state: `active`, `failed`, `inactive`… */
  unitState: (unit: string) => Promise<string>
  restartUnit: (unit: string) => Promise<void>
  /** Whether something answers HTTP on a local port. */
  probe: (port: number) => Promise<boolean>
  /** How long a restarted unit may take to answer, and the wait between tries. */
  readyTimeoutMs?: number
  sleep?: (ms: number) => Promise<void>
  /** Reaches the stack's own servers; the global fetch by default. */
  fetch?: typeof fetch
  /** The Redis the rates server reads coinrank from, when the stack has one. */
  redis?: RedisClient
  /** The clock coinrank records are stamped with. */
  now?: () => Date
}

export interface Reply {
  status: number
  body: unknown
}

const LOGIN_API_KEYS = 'login-api-keys'
const LOGIN_SETTINGS = 'login-settings'
const INFO_KEYS = 'info_keys'
const PUSH_API_KEYS = 'db_api_keys'
const DEFAULT_APP_ID = 'edge'
/** The most of a log one call returns, from its end. */
const MAX_LOG_BYTES = 4 * 1024 * 1024
/** How many documents' revisions are read at once during a restore. */
const PARALLEL_READS = 16

export const ok = (body: unknown): Reply => ({ status: 200, body })
export const badRequest = (error: string): Reply => ({
  status: 400,
  body: { error }
})
const notFound = (error: string): Reply => ({ status: 404, body: { error } })

/**
 * Databases the generic Couch routes never read or write. On a delivering
 * stack the app key's `db_api_keys` row holds the Firebase service account
 * (`adminsdk`), so only the API key routes, which never answer with it,
 * touch that database.
 */
const SEALED_DBS: ReadonlySet<string> = new Set([PUSH_API_KEYS])

const sealed = (db: string): Reply => ({
  status: 403,
  body: { error: `${db} is not open to the Couch routes` }
})

export function asObject(raw: unknown): Record<string, unknown> {
  return raw != null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}
}

// ---------------------------------------------------------------------
// GET /health
// ---------------------------------------------------------------------

/**
 * A unit is ready when systemd has it active and, when it has a port, that
 * port answers HTTP. systemd says `active` as soon as a restart starts the
 * process, seconds before the server listens.
 */
export async function unitReady(
  deps: ControlDeps,
  row: StackUnit
): Promise<{ state: string; ready: boolean }> {
  const state = await deps.unitState(row.unit).catch(() => 'unknown')
  if (state !== 'active') return { state, ready: false }
  const ready =
    row.port == null || (await deps.probe(row.port).catch(() => false))
  return { state, ready }
}

export async function health(deps: ControlDeps): Promise<Reply> {
  const units: Record<
    string,
    { unit: string; state: string; ready: boolean; commit?: string }
  > = {}
  for (const row of deps.config.units) {
    const { state, ready } = await unitReady(deps, row)
    const commit =
      row.commitFile != null && existsSync(row.commitFile)
        ? readFileSync(row.commitFile, 'utf8').trim()
        : undefined
    units[row.name] = { unit: row.unit, state, ready, commit }
  }
  const active = Object.values(units).every(unit => unit.ready)
  return ok({ active, units })
}

// ---------------------------------------------------------------------
// POST /world/restore
// ---------------------------------------------------------------------

async function mapLimit<T, U>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<U>
): Promise<U[]> {
  const out: U[] = []
  for (let i = 0; i < items.length; i += limit) {
    out.push(...(await Promise.all(items.slice(i, i + limit).map(fn))))
  }
  return out
}

/** The login id part of an `ipValidationBypass` row, which may carry `# comment`. */
export function bypassId(row: string): string {
  const hash = row.indexOf('#')
  return (hash < 0 ? row : row.slice(0, hash)).trim()
}

/**
 * The API keys this stack's login server knows, and the one a world's logins
 * are given when theirs is not among them: the first registered that asks for
 * IP validation, which on a stack is the app's.
 */
async function registeredKeys(
  couch: CouchClient
): Promise<{ known: Set<string>; fallback?: string }> {
  const users = (await couch.find(LOGIN_API_KEYS, {})).sort((a, b) =>
    String(a.created).localeCompare(String(b.created))
  )
  const keysOf = (user: CouchDoc): string[] =>
    Object.keys(asObject(user.apiKeys))
  return {
    known: new Set(users.flatMap(keysOf)),
    fallback: users
      .filter(user => user.hasIpValidation === true)
      .flatMap(keysOf)[0]
  }
}

/**
 * Logins as this stack's own app would have created them. The login server
 * decides on the IP challenge by the key in `createdByApiKey`, and skips the
 * challenge when it does not know the key. A world is built with a key of the
 * stack that built it, which no other stack registers.
 */
async function withKnownKeys(
  couch: CouchClient,
  logins: CouchDoc[]
): Promise<CouchDoc[]> {
  if (logins.every(doc => doc.createdByApiKey == null)) return logins
  const { known, fallback } = await registeredKeys(couch)
  return logins.map(doc =>
    fallback == null ||
    typeof doc.createdByApiKey !== 'string' ||
    known.has(doc.createdByApiKey)
      ? doc
      : { ...doc, createdByApiKey: fallback }
  )
}

/**
 * Changes the rows of `ipValidationBypass` in the login server's `settings`,
 * and answers whether it did. Rows that come back the same are not written.
 */
export async function editBypass(
  couch: CouchClient,
  edit: (rows: string[]) => string[]
): Promise<boolean> {
  const stored = await couch.get(LOGIN_SETTINGS, 'settings')
  const rows = Array.isArray(stored?.ipValidationBypass)
    ? (stored.ipValidationBypass as string[])
    : []
  const edited = edit(rows)
  if (
    edited.length === rows.length &&
    edited.every((row, i) => row === rows[i])
  )
    return false
  await couch.put(LOGIN_SETTINGS, {
    ...(stored ?? { _id: 'settings' }),
    ipValidationBypass: edited
  })
  return true
}

/**
 * Purges every document id the world lists, every revision of it,
 * then inserts the world's documents with their committed revisions,
 * so the world is as committed whatever happened to it since. Only a login's
 * `createdByApiKey` may differ (`withKnownKeys`).
 */
export async function restoreWorld(
  deps: ControlDeps,
  body: unknown
): Promise<Reply> {
  const { world, files: inline } = asObject(body)
  if (typeof world !== 'string' || !isWorldName(world)) {
    return badRequest('world must be a world name')
  }
  let files: WorldFiles
  try {
    files =
      inline != null
        ? asWorldFiles(inline, world)
        : readWorld(deps.config.worldsDir, world)
  } catch (error: unknown) {
    return badRequest(error instanceof Error ? error.message : String(error))
  }

  // Everything the accounts own now, so a document added after the dump
  // goes as well as the ones the world lists:
  const { couch } = deps
  const find = async (db: string, selector: object): Promise<CouchDoc[]> =>
    await couch.find(db, selector, ['_id'])
  // An earlier build of the world made the same usernames under other login
  // ids; those logins go too, or the username would have two accounts:
  const userIds = (files.couch['login-logins'] ?? [])
    .map(doc => (doc.username as { userId?: unknown } | undefined)?.userId)
    .filter((id): id is string => typeof id === 'string')
  const worldIds = new Set(files.accounts.accounts.map(a => a.loginId))
  const stale =
    userIds.length === 0
      ? []
      : (await find('login-logins', { 'username.userId': { $in: userIds } }))
          .map(doc => doc._id)
          .filter(id => !worldIds.has(id))
  const owned = await findOwnedDocs(find, [
    ...files.accounts.accounts,
    ...stale.map(loginId => ({ loginId, loginIds: [loginId], repos: [] }))
  ])
  const restored: Record<string, number> = {}
  const dbs = new Set([...Object.keys(files.couch), ...Object.keys(owned)])
  for (const db of dbs) {
    const docs =
      db === 'login-logins'
        ? await withKnownKeys(couch, files.couch[db] ?? [])
        : files.couch[db] ?? []
    const ids = [
      ...new Set([...docs, ...(owned[db] ?? [])].map(doc => doc._id))
    ]
    const revs = await mapLimit(ids, PARALLEL_READS, async id => ({
      id,
      revs: await couch.leafRevs(db, id)
    }))
    const purge: Record<string, string[]> = {}
    for (const row of revs) if (row.revs.length > 0) purge[row.id] = row.revs
    for (const batch of purgeBatches(purge)) await couch.purge(db, batch)
    await couch.insertExact(db, docs)
    restored[db] = docs.length
  }

  // `bypass` accounts must be on the bypass list, and `enforce` accounts off
  // it, whatever an earlier restore left. Each of the login server's
  // processes takes the changed list in its own time, with no restart here.
  // A run does more work before it signs in. `world verify` signs in
  // straight after, and relies on the processes having the list by then.
  const { accounts } = files.accounts
  const bypass = accounts.filter(account => account.ipValidation === 'bypass')
  const enforce = new Set(
    accounts
      .filter(account => account.ipValidation !== 'bypass')
      .map(account => account.loginId)
  )
  await editBypass(couch, rows => {
    const kept = rows.filter(row => !enforce.has(bypassId(row)))
    const have = new Set(kept.map(bypassId))
    const added = bypass
      .filter(account => !have.has(account.loginId))
      .map(account => `${account.loginId} # e2e ${world}/${account.role}`)
    return [...kept, ...added]
  })

  return ok({
    world,
    restored,
    ipValidationBypass: bypass.map(account => account.loginId)
  })
}

// ---------------------------------------------------------------------
// POST /couch/find
// ---------------------------------------------------------------------

/**
 * A read-back query, of any database but `db_api_keys`, which holds a
 * delivering stack's Firebase sender: specs read the push, rates and logs
 * databases, and a world's dump reads the login and sync ones.
 */
export async function couchFind(
  deps: ControlDeps,
  body: unknown
): Promise<Reply> {
  const { db, selector, fields } = asObject(body)
  if (typeof db !== 'string' || db === '') return badRequest('db is required')
  if (SEALED_DBS.has(db)) return sealed(db)
  if (selector == null || typeof selector !== 'object') {
    return badRequest('selector must be an object')
  }
  if (
    fields != null &&
    (!Array.isArray(fields) || fields.some(f => typeof f !== 'string'))
  ) {
    return badRequest('fields must be an array of strings')
  }
  const docs = await deps.couch.find(db, selector, fields as string[])
  return ok({ docs })
}

// ---------------------------------------------------------------------
// POST /couch/docs, POST /couch/remove
// ---------------------------------------------------------------------

/**
 * CouchDB's rule for a database name, which leaves out the system
 * databases (`_users`, `_replicator`…).
 */
const DB_NAME = /^[a-z][a-z0-9_$()+/-]*$/

function asDbName(raw: unknown): string | undefined {
  return typeof raw === 'string' && DB_NAME.test(raw) ? raw : undefined
}

/**
 * Writes documents into a database, as a test seeds what a server reads:
 * `{ db, docs: [{ _id, … }] }`. A document that exists is replaced, so a
 * test need not know its revision. Nothing restarts; a server that reads the
 * database on each request sees the documents at once.
 */
export async function couchPutDocs(
  deps: ControlDeps,
  body: unknown
): Promise<Reply> {
  const { db: rawDb, docs } = asObject(body)
  const db = asDbName(rawDb)
  if (db == null) return badRequest('db must be a database name')
  if (SEALED_DBS.has(db)) return sealed(db)
  if (
    !Array.isArray(docs) ||
    docs.some((doc: unknown) => {
      const id = asObject(doc)._id
      return typeof id !== 'string' || id === '' || id.startsWith('_')
    })
  ) {
    return badRequest('docs must be documents, each with an _id')
  }
  const { couch } = deps
  for (const doc of docs as CouchDoc[]) {
    const { _rev: _given, ...fields } = doc
    const stored = await couch.get(db, doc._id)
    await couch.put(
      db,
      stored?._rev == null ? fields : { ...fields, _rev: stored._rev }
    )
  }
  return ok({ written: docs.length })
}

/**
 * Deletes documents by id, `{ db, ids }`, as a test removes what it seeded.
 * An id the database does not hold is passed over.
 */
export async function couchRemoveDocs(
  deps: ControlDeps,
  body: unknown
): Promise<Reply> {
  const { db: rawDb, ids } = asObject(body)
  const db = asDbName(rawDb)
  if (db == null) return badRequest('db must be a database name')
  if (SEALED_DBS.has(db)) return sealed(db)
  if (
    !Array.isArray(ids) ||
    ids.some(id => typeof id !== 'string' || id === '')
  ) {
    return badRequest('ids must be an array of document ids')
  }
  const { couch } = deps
  let removed = 0
  for (const id of ids as string[]) {
    const stored = await couch.get(db, id)
    if (stored?._rev == null) continue
    await couch.remove(db, id, stored._rev)
    removed++
  }
  return ok({ removed })
}

// ---------------------------------------------------------------------
// POST /login/api-keys, DELETE /login/api-keys/:apiKey
// ---------------------------------------------------------------------

/** Hex of 1 to 32 bytes, as the fixture's `apiSecret` is. */
const HEX = /^(?:[0-9a-f]{2}){1,32}$/
const API_KEY = /^\S{1,128}$/

/** Restarts the config's units of these names; a local run may have none. */
export async function restartUnits(
  deps: ControlDeps,
  names: string[]
): Promise<string[]> {
  return await restartRows(
    deps,
    deps.config.units.filter(row => names.includes(row.name))
  )
}

/** Restarts these units, and answers once every one answers again. */
async function restartRows(
  deps: ControlDeps,
  rows: StackUnit[]
): Promise<string[]> {
  for (const row of rows) await deps.restartUnit(row.unit)

  // Answer only once every restarted server answers again:
  const { readyTimeoutMs = 30000 } = deps
  const sleep =
    deps.sleep ??
    (async ms => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  const deadline = Date.now() + readyTimeoutMs
  let waiting = rows
  while (true) {
    const states = await Promise.all(
      waiting.map(async row => await unitReady(deps, row))
    )
    waiting = waiting.filter((_, i) => !states[i].ready)
    if (waiting.length === 0) break
    if (Date.now() >= deadline) {
      throw new UnitsNotReady(
        `${waiting.map(row => row.name).join(', ')} did not answer within ${
          readyTimeoutMs / 1000
        }s of a restart`
      )
    }
    await sleep(500)
  }
  return rows.map(row => row.name)
}

/** Restarted units that never answered: the route says 503. */
export class UnitsNotReady extends Error {}

/** The login server's user document for a key, whose `_id` is a username. */
const loginUserId = (apiKey: string): string => `e2e-${apiKey}`
/** The name of the key's row in the app's `info_keys` document. */
const infoKeyName = (apiKey: string): string => `e2e-${apiKey}`

interface KeyFlags {
  hasIpValidation: boolean
  skipCreationChallenge: boolean
  skipLoginChallenge: boolean
}

function asFlags(raw: unknown): KeyFlags {
  const flags = asObject(raw)
  const flag = (name: string, fallback: boolean): boolean =>
    typeof flags[name] === 'boolean' ? flags[name] : fallback
  return {
    hasIpValidation: flag('hasIpValidation', true),
    skipCreationChallenge: flag('skipCreationChallenge', false),
    skipLoginChallenge: flag('skipLoginChallenge', false)
  }
}

/**
 * Registers a key pair with the login server and the info server.
 * `apiSecret` is hex, as the login server's `make-api-key` prints it;
 * both servers store it base64.
 */
export async function createApiKey(
  deps: ControlDeps,
  body: unknown
): Promise<Reply> {
  const { apiKey, apiSecret, flags, appId = DEFAULT_APP_ID } = asObject(body)
  if (typeof apiKey !== 'string' || !API_KEY.test(apiKey)) {
    return badRequest('apiKey must be 1 to 128 characters with no whitespace')
  }
  if (typeof apiSecret !== 'string' || !HEX.test(apiSecret)) {
    return badRequest('apiSecret must be lowercase hex of 1 to 32 bytes')
  }
  if (typeof appId !== 'string' || appId === '') {
    return badRequest('appId must be a string')
  }
  const secret = Buffer.from(apiSecret, 'hex').toString('base64')
  const created = new Date().toISOString()
  const { couch } = deps

  const userId = loginUserId(apiKey)
  const user = await couch.get(LOGIN_API_KEYS, userId)
  await couch.put(LOGIN_API_KEYS, {
    ...asFlags(flags),
    _id: userId,
    _rev: user?._rev,
    created,
    dynamicVoucherActivation: true,
    isSupportTool: false,
    apiKeys: {
      [apiKey]: {
        type: 'hmac',
        secret,
        created,
        enabled: true,
        enableCreation: true
      }
    }
  })

  const name = infoKeyName(apiKey)
  const partner: CouchDoc = (await couch.get(INFO_KEYS, appId)) ?? {
    _id: appId,
    comment: 'Written by the e2e control server',
    created
  }
  const apiKeys = {
    ...asObject(partner.apiKeys),
    [name]: { type: 'hmac', key: apiKey, secret, enabled: true, created }
  }
  const layers = (Array.isArray(partner.layers) ? partner.layers : []).filter(
    (layer: { comment?: string }) => layer.comment !== name
  )
  // One layer per key with every partner key empty, so the app's appKeys
  // rollup answers without any real partner credential:
  layers.push({ comment: name, apiKeys: [name], keys: {} })
  await couch.put(INFO_KEYS, { ...partner, apiKeys, layers })

  // The push server's API reads the key's row live, so the row needs no
  // restart. A delivering stack's deploy wrote the app key's row with its
  // Firebase sender (`adminsdk`), which the row keeps. The publish daemon
  // caches each key's sender (none included) from its first send for the
  // key until it restarts, so `adminsdk` must be in the row before then, as
  // the deploy writes it before it starts the units:
  if (deps.config.push != null) {
    const row = await couch.get(PUSH_API_KEYS, apiKey)
    await couch.put(PUSH_API_KEYS, {
      _id: apiKey,
      _rev: row?._rev,
      appId,
      admin: false,
      ...(row?.adminsdk != null ? { adminsdk: row.adminsdk } : {})
    })
  }

  // The info server caches the app document, and the login server a key it
  // has seen: replacing an existing key needs both restarted.
  const restarted = await restartUnits(
    deps,
    user == null ? ['info'] : ['login', 'info']
  )
  return ok({
    apiKey,
    loginUser: userId,
    infoDoc: appId,
    infoName: name,
    restarted
  })
}

export async function deleteApiKey(
  deps: ControlDeps,
  apiKey: string,
  appId: string = DEFAULT_APP_ID
): Promise<Reply> {
  if (!API_KEY.test(apiKey)) return badRequest('bad apiKey')
  const { couch } = deps
  let found = false

  const user = await couch.get(LOGIN_API_KEYS, loginUserId(apiKey))
  if (user?._rev != null) {
    await couch.remove(LOGIN_API_KEYS, user._id, user._rev)
    found = true
  }

  const name = infoKeyName(apiKey)
  const partner = await couch.get(INFO_KEYS, appId)
  if (partner != null && asObject(partner.apiKeys)[name] != null) {
    const apiKeys = Object.fromEntries(
      Object.entries(asObject(partner.apiKeys)).filter(([key]) => key !== name)
    )
    // Only this key's own layer goes; others just stop listing it:
    const layers = (Array.isArray(partner.layers) ? partner.layers : [])
      .filter((layer: { comment?: string }) => layer.comment !== name)
      .map((layer: { apiKeys?: unknown }) =>
        Array.isArray(layer.apiKeys)
          ? {
              ...layer,
              apiKeys: layer.apiKeys.filter((key: unknown) => key !== name)
            }
          : layer
      )
    await couch.put(INFO_KEYS, { ...partner, apiKeys, layers })
    found = true
  }

  if (deps.config.push != null) {
    const row = await couch.get(PUSH_API_KEYS, apiKey)
    if (row?._rev != null) {
      await couch.remove(PUSH_API_KEYS, row._id, row._rev)
      found = true
    }
  }

  if (!found) return { status: 404, body: { error: `No key ${apiKey}` } }

  // Both servers cache keys for five minutes, so only a restart
  // makes them refuse a deleted key at once:
  const restarted = await restartUnits(deps, ['login', 'info'])
  return ok({ apiKey, deleted: true, restarted })
}

// ---------------------------------------------------------------------
// POST /login/captcha
// ---------------------------------------------------------------------

/**
 * Puts the login server in a CAPTCHA mode, `{ mode }`: the mode's four
 * fields replace the `settings` document's, and every other field stays.
 * Each of the server's processes picks up a changed document in its own
 * time and none says when, but each reads it before it listens, so the
 * server is restarted, and whatever answers after this has the mode.
 */
export async function setCaptcha(
  deps: ControlDeps,
  body: unknown
): Promise<Reply> {
  const modes = deps.config.captcha
  if (modes == null) return notFound('this stack has no CAPTCHA modes')
  const { mode } = asObject(body)
  if (!isCaptchaMode(mode)) {
    return badRequest(`mode must be one of ${CAPTCHA_MODES.join(', ')}`)
  }
  const { couch } = deps
  const stored = await couch.get(LOGIN_SETTINGS, 'settings')
  await couch.put(LOGIN_SETTINGS, {
    ...(stored ?? { _id: 'settings' }),
    ...modes[mode]
  })
  // Never the document, which holds the stack's service keys:
  return ok({ mode, restarted: await restartUnits(deps, ['login']) })
}

// ---------------------------------------------------------------------
// POST /rates/fixed
// ---------------------------------------------------------------------

/**
 * Sets the rates server's fixed rates, `{ fixedRates: { default, overrides } }`,
 * or puts the stack's own back with `{ fixedRates: null }`. The rates server
 * reads its config only as it starts, so it is restarted, and the route
 * answers once it answers again.
 */
export async function setFixedRates(
  deps: ControlDeps,
  body: unknown
): Promise<Reply> {
  const { rates } = deps.config
  if (rates == null) return notFound('this stack has no rates server')
  const raw = asObject(body)
  if (!('fixedRates' in raw)) return badRequest('fixedRates is required')
  let fixedRates: FixedRates
  try {
    fixedRates =
      raw.fixedRates === null
        ? rates.defaultFixedRates
        : asFixedRates(raw.fixedRates)
  } catch (error: unknown) {
    return badRequest((error as Error).message)
  }

  const file = JSON.parse(readFileSync(rates.configFile, 'utf8'))
  writeFileSync(
    rates.configFile,
    JSON.stringify({ ...file, fixedRates }, null, 2) + '\n'
  )
  const restarted = await restartRows(deps, [
    { name: 'rates', unit: rates.unit, logFile: '', port: rates.port }
  ])
  return ok({ fixedRates, restarted })
}

// ---------------------------------------------------------------------
// POST /rates/coinrank
// ---------------------------------------------------------------------

/**
 * Sets the rates server's coinrank, `{ coinrank: { markets } }`, or puts
 * the stack's own back with `{ coinrank: null }`. The rates server reads it
 * from Redis on each request, so nothing restarts; the other fiats' cached
 * conversions are deleted so they follow at once.
 */
export async function setCoinrank(
  deps: ControlDeps,
  body: unknown
): Promise<Reply> {
  const own = deps.config.rates?.coinrank
  if (own == null || deps.redis == null) {
    return notFound('this stack has no coinrank')
  }
  const raw = asObject(body)
  if (!('coinrank' in raw)) return badRequest('coinrank is required')
  let coinrank: Coinrank
  try {
    coinrank =
      raw.coinrank === null ? own.defaultCoinrank : asCoinrank(raw.coinrank)
  } catch (error: unknown) {
    return badRequest((error as Error).message)
  }
  const cleared = await writeCoinrank(
    deps.redis,
    coinrank,
    (deps.now ?? (() => new Date()))()
  )
  return ok({ markets: coinrank.markets.length, cleared })
}

/**
 * Writes the stack's own coinrank, as the control server starts. Redis may
 * still be starting, so a refused write is tried again, up to `tries` times.
 */
export async function seedCoinrank(
  deps: ControlDeps,
  tries = 30
): Promise<boolean> {
  const own = deps.config.rates?.coinrank
  if (own == null || deps.redis == null) return false
  const sleep =
    deps.sleep ??
    (async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  for (let i = 1; ; i++) {
    try {
      await writeCoinrank(
        deps.redis,
        own.defaultCoinrank,
        (deps.now ?? (() => new Date()))()
      )
      return true
    } catch (error: unknown) {
      if (i >= tries) throw error
      await sleep(1000)
    }
  }
}

// ---------------------------------------------------------------------
// POST /push/notify
// ---------------------------------------------------------------------

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

/**
 * Sends a push to a login through the stack's push server, as the login
 * server does: `loginId` is base64, as worlds store it. On a capture-only
 * stack the push lands in `push-captures`, never on a phone.
 */
export async function notifyPush(
  deps: ControlDeps,
  body: unknown
): Promise<Reply> {
  const { push } = deps.config
  if (push == null) return notFound('this stack has no push server')
  const { loginId, title, body: text } = asObject(body)
  if (
    typeof loginId !== 'string' ||
    loginId.length % 4 !== 0 ||
    !BASE64.test(loginId)
  ) {
    return badRequest('loginId must be base64')
  }
  if (typeof title !== 'string' || title === '') {
    return badRequest('title must be a non-empty string')
  }
  if (typeof text !== 'string' || text === '') {
    return badRequest('body must be a non-empty string')
  }

  const doFetch = deps.fetch ?? fetch
  const response = await doFetch(
    `${push.url.replace(/\/$/, '')}/v1/notification/send`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': push.adminKey
      },
      body: JSON.stringify({
        userId: base58Encode(Buffer.from(loginId, 'base64')),
        title,
        body: text,
        data: {}
      })
    }
  )
  const reply = await response.text()
  let parsed: unknown = reply
  try {
    parsed = JSON.parse(reply)
  } catch {}
  return {
    status: response.status,
    body: { status: response.status, reply: parsed }
  }
}

// ---------------------------------------------------------------------
// GET /server-log
// ---------------------------------------------------------------------

/**
 * A unit's log from a byte offset, so a caller can note the end before
 * an action and read only what came after it. `caddy` is the access log.
 */
export function serverLog(
  deps: ControlDeps,
  unitName: string | null,
  sinceRaw: string | null
): Reply {
  const { accessLog, units } = deps.config
  const path =
    unitName === 'caddy'
      ? accessLog
      : units.find(row => row.name === unitName)?.logFile
  if (unitName === 'caddy' && accessLog == null) {
    return badRequest('this stack has no access log configured (accessLog)')
  }
  if (unitName == null || path == null) {
    return badRequest(
      `unit must be one of ${[...units.map(row => row.name), 'caddy'].join(
        ', '
      )}`
    )
  }
  const toEnd = sinceRaw === 'end'
  const since = sinceRaw == null || toEnd ? 0 : Number(sinceRaw)
  if (!Number.isInteger(since) || since < 0) {
    return badRequest('since must be a byte offset or end')
  }
  if (!existsSync(path)) return ok({ unit: unitName, from: 0, to: 0, text: '' })

  const size = statSync(path).size
  // `end` asks only where the log ends now, to read from there later:
  if (toEnd) return ok({ unit: unitName, from: size, to: size, text: '' })
  // A log that shrank was rotated, so all of it is new:
  let from = since > size ? 0 : since
  const truncated = size - from > MAX_LOG_BYTES
  if (truncated) from = size - MAX_LOG_BYTES
  const buffer = Buffer.alloc(size - from)
  const fd = openSync(path, 'r')
  try {
    readSync(fd, buffer, 0, buffer.length, from)
  } finally {
    closeSync(fd)
  }
  return ok({
    unit: unitName,
    from,
    to: size,
    truncated,
    text: buffer.toString('utf8')
  })
}
