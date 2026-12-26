// Edge test stacks, each a Mason test machine owned by the work key that
// brought it up, holding one of the pool's address pairs (p01 … p32 are
// `*.p01.edgetest.co` … `*.p32.edgetest.co`):
//
//   stack up [--name pNN] [--ttl <minutes>] [--with <server>=<ref>…]
//       [--fixed-rates <file>] [--push deliver]
//   stack down <id>
//   stack status
//   stack reap
//   stack handle <id>
//   stack check egress --stack <id|handle file>
//   stack ssh <id> [--forward <local>:<remote>]… [-- <command>…]
//
// Mason is the record: nothing about a stack is kept on this machine but
// caches. Mason shows a machine only to the key that made it (or an admin),
// so every command here acts on the work key's own live machines
// (`machines.list()`), and a stack another key brought up is out of reach,
// as an id that never existed is.
//
// `up` reaps first, then, in order:
//
//   1. the stack image (image.ts), a Mason snapshot, built when missing;
//   2. the stack's secrets: CouchDB's admin password, the control token, the
//      login server's syncApiKey, the control server's push admin key, and
//      the stack's own `harness` and `cli` key pairs;
//   3. a pool name: the stack's machine is made from the image with the
//      name's address pair. Mason holds the pair in the machine's own
//      transaction, so the pair is the lock, shared by every developer: a
//      422 on a pair taken first moves to the next name. The machine is
//      labelled `edge-e2e-stack`, the stack id and `name:pNN`, with a TTL
//      (24 hours by default), so Mason ends a stack nobody took down;
//   4. the certificate naming the name's nine hosts (certs.ts);
//   5. the control server and worlds from the GUI checkout (rsync over the
//      relay), any server at another ref (git archive from the module
//      cache), then the deploy script (settings/deploy.ts) on stdin;
//   6. `/health` until every unit is active; the fixture's app key and the
//      stack's own pairs registered through the control server; `/health`
//      again; the baseline check;
//   7. last, the handle (`StackRecord`) at /etc/edge-e2e/handle.json on the
//      machine, mode 0600. Its presence is what "up" means.
//
// On any failure `up` runs `down` before it reports.
//
// A stack runs eight servers (login, sync, info, change, rates, push,
// referral, logs), the push server's publish, price-level and price-change
// daemons, and the control server. The rates server answers from the
// stack's fixed rates: `--fixed-rates <file>`, else the checkout's
// e2e/fixtures/stack/fixedRates.json, else the built-in default
// (fixedRates.ts). Its coinrank is the checkout's
// e2e/fixtures/stack/coinrank.json (coinrank.ts), which the control server
// writes into Redis. The login server starts in the CAPTCHA mode `off`, and
// the control server holds all six modes of the checkout's
// e2e/fixtures/stack/captcha.json (captcha.ts). By default the push server
// records each push in `push-captures` instead of sending it; a
// `--push deliver` stack sends it through Firebase, with the app key's
// `adminsdk` service account.

import { randomBytes } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns/promises'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { type ApiKeyPair, isApiKeyPair } from '../../../src/util/apiKeyPair'
import type { CaptchaModes } from '../../stack/captcha'
import { archive, type CacheContext, resolveRef } from '../compositions/cache'
import type { RunnerConfig } from '../config'
import { Blocked, HarnessFault, sentenceOf, wireStatusOf } from '../errors'
import { type Exec, type Remote, writePrivate } from '../exec'
import type { PushMode, StackHandle } from '../harness'
import type { AddressPair, Machine, Machines } from '../machines'
import { remember } from '../redact'
import { unlessAborted } from '../signals'
import type { SpaceKey, SpacesClient } from '../spaces'
import { baselineCheck } from './baseline'
import { readCaptchaModes } from './captcha'
import { type AcmeClient, ensureCertificate } from './certs'
import { type Coinrank, readCoinrank } from './coinrank'
import { type FixedRates, readFixedRates } from './fixedRates'
import {
  ensureImage,
  type ImageContext,
  imageNameOf,
  imageScriptOf,
  must,
  placeOf,
  UPLOAD_DIR
} from './image'
import {
  hostOf,
  IMAGE_LABEL,
  isPoolName,
  nameLabelOf,
  pairNameOf,
  parseStackId,
  POOL,
  poolNameOfPair,
  STACK_LABEL,
  stackId
} from './names'
import { controlClient, type ControlTarget, waitHealthy } from './restore'
import { type DeployInput, deployScriptOf } from './settings/deploy'
import { initScriptOf, serviceUnitsOf } from './settings/droplet'
import {
  CONTROL_DIR,
  HANDLE_FILE,
  logOf,
  LOGS,
  serverDir,
  WORLDS_DIR
} from './settings/layout'
import {
  APP_KEY_APP_ID,
  edgeServersInternalOf,
  type StackSecrets
} from './settings/servers'
import { SERVER_NAMES, type ServerName, type Servers } from './stackServers'

export type { StackHandle }

/** A machine labelled `edge-e2e-stack` with no handle is a leftover once this old. */
export const LEFTOVER_MS = 2 * 60 * 60 * 1000
/** An image builder is a leftover once this old (its TTL is two hours). */
export const BUILDER_LEFTOVER_MS = 2 * 60 * 60 * 1000

/**
 * A stack's own key pairs, made by its `up` and registered on it alone:
 * `harness`, which creates and deletes accounts (the baseline check, world
 * build and verify), and `cli`, which `ctx.cli` sessions sign with. Only
 * the handle holds them; the repository holds only the app's pair, which
 * the app's e2e build needs before any stack exists.
 */
export type StackApiKeys = Record<'harness' | 'cli', ApiKeyPair>

/** The handle, kept on the stack's machine. */
export interface StackRecord {
  /** 3 since the handle holds `apiKeys`; a version 2 handle has none. */
  version: 3
  id: string
  name: string
  /** The Mason test machine, `tm-…`. */
  machine: string
  hosts: StackHandle['hosts']
  control: { url: string; token: string }
  /** CouchDB, reached through the relay (`stack ssh <id> --forward <local>:5984`). */
  couch: { port: 5984; user: 'admin'; password: string }
  commits: Record<string, string>
  /** `deliver` when the push server sends through Firebase; absent for capture-only. */
  push?: 'deliver'
  /** The stack's own key pairs (`StackApiKeys`). */
  apiKeys: StackApiKeys
  createdAt: string
  upAt: string
  expiresAt: string
}

export interface StackContext {
  /** Mason's machines, pairs and snapshots, on the work key. */
  machines: Machines
  /** A machine's Remote, through Mason's relay on the work key. */
  relayFor: (machineId: string) => Remote
  /** The work key's source (`MASON_API_KEY`, or a config file's target), for refusals. */
  source: string
  s3: SpacesClient
  spaceKey: SpaceKey
  /** The testing bucket the certificates live in (TESTING_SPACE's). */
  bucket: string
  config: RunnerConfig
  exec: Exec
  cache: CacheContext
  servers: Servers
  serversJsonText: string
  say: (line: string) => void
  now: () => Date
  /** A stack id's suffix (names.ts's `stackSuffix`, random, by default). */
  suffix: () => string
  pause: () => Promise<void>
  pollTries: number
  confirmTries: number
  /** This computer's name, in a machine's purpose. */
  host: string
  fetchFn: typeof fetch
  /** Answers the IPv4 address a host name resolves to here. */
  lookup: (host: string) => Promise<string | undefined>
  acmeFor?: (accountKey: string) => AcmeClient
  /** Where handle copies go (`~/.cache/edge-e2e/stacks`). */
  stacksDir: string
  /** Where `down` copies logs back to (`~/.cache/edge-e2e/stack-logs`). */
  logsDir: string
  /** Where server sources are packed (a new temporary directory each time). */
  scratchDir: () => string
  /** How old a handle-less stack machine must be for reap to take it. */
  leftoverMs: number
}

export interface UpOptions {
  identifier: string
  checkout: string
  name?: string
  /** Minutes until Mason ends the stack; the settings' stackTtlMinutes by default. */
  ttlMinutes?: number
  /** Servers at another ref than servers.json's pin. */
  refs?: Partial<Record<ServerName, string>>
  /** `--fixed-rates <file>`: the stack's fixed rates, over the checkout's own. */
  fixedRatesFile?: string
  ipApiKey: string
  /** The fixture's app pair, which every stack registers for the app's build. */
  apiKeys: { app: ApiKeyPair }
  /** The push server's mode: `capture` (the default) or `deliver`. */
  push?: PushMode
  /** PUSH_FIREBASE_ADMIN, parsed: a `deliver` stack's sender. */
  firebaseAdmin?: object
  /** Told the stack's id as soon as it is chosen, before any machine is made. */
  onId?: (id: string) => void
  /**
   * Ends the bring-up when aborted: `up` makes no machine after that, takes
   * down what it made (a machine whose creation was in flight included), and
   * throws the signal's reason.
   */
  signal?: AbortSignal
}

// ---- Preflight ----

/**
 * Reads the GUI checkout's API-key fixture, its `app` pair (the app's e2e
 * build carries it), blocking on a bad shape. The harness and cli pairs are
 * each stack's own (`StackApiKeys`), never the fixture's.
 */
export function readApiKeys(path: string): { app: ApiKeyPair } {
  if (!existsSync(path))
    throw new Blocked(`the API-key fixture ${path} is missing`)
  let json: any
  try {
    json = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Blocked(`the API-key fixture ${path} is not valid JSON`)
  }
  const pair = json?.app
  if (!isApiKeyPair(pair))
    throw new Blocked(`the API-key fixture ${path} has no valid "app" key pair`)
  remember(pair.apiSecret)
  return { app: { apiKey: pair.apiKey, apiSecret: pair.apiSecret } }
}

/**
 * A stack record's own key pairs, remembered so no line shows their
 * secrets; undefined for a record that holds none, such as a version 2
 * handle from before stacks made their own, or the harness's handle.
 */
export function stackApiKeysOf(record: unknown): StackApiKeys | undefined {
  const keys = (record as { apiKeys?: any } | undefined)?.apiKeys
  if (!isApiKeyPair(keys?.harness) || !isApiKeyPair(keys?.cli)) return undefined
  const out: StackApiKeys = {
    harness: { apiKey: keys.harness.apiKey, apiSecret: keys.harness.apiSecret },
    cli: { apiKey: keys.cli.apiKey, apiSecret: keys.cli.apiSecret }
  }
  remember(out.harness.apiSecret)
  remember(out.cli.apiSecret)
  return out
}

/** What to do about a stack whose handle came with no key pairs, for the refusals that need them. */
export const noStackKeys = (stack: string): string =>
  `the handle given for stack ${stack} holds no key pairs of its own: pass the stack's id, or its own handle file (stack up and stack handle write it to ~/.cache/edge-e2e/stacks/<id>.json). A stack brought up before stacks made their own keys has none; bring up a new one`

/** Blocks when the GUI checkout lacks the control server. */
export function checkCheckout(checkout: string): void {
  if (!existsSync(join(checkout, 'e2e', 'stack', 'server.js'))) {
    throw new Blocked(
      `${checkout} has no e2e/stack/server.js (the control server); use a checkout of paul/e2eHarness or a branch cut from it`
    )
  }
}

// ---- The caller's own machines ----

/** The refusal for an id that is not among the work key's machines. */
export function notAmong(id: string, source: string): Blocked {
  return new Blocked(
    `no stack ${id} among the machines of your work key (${source}): a stack is reached only with the key that brought it up. One you lost ends at its TTL; an admin can destroy it sooner (mason machine destroy <tm-id>)`
  )
}

/** Blocks on a string that is not a stack id. */
function checkId(id: string): void {
  if (parseStackId(id) == null) throw new Blocked(`${id} is not a stack id`)
}

/** The stack's own machine: the caller's live machine labelled with the id, or the refusal. */
export async function stackMachine(
  ctx: Pick<StackContext, 'machines' | 'source'>,
  id: string
): Promise<Machine> {
  checkId(id)
  const mine = await ctx.machines.list()
  const machine = mine.find(
    item => item.labels.includes(STACK_LABEL) && item.labels.includes(id)
  )
  if (machine == null) throw notAmong(id, ctx.source)
  return machine
}

/** The pool name a machine holds, from its pair or its `name:` label. */
const nameOf = (machine: Machine): string | undefined =>
  (machine.addressPair == null
    ? undefined
    : poolNameOfPair(machine.addressPair.name)) ??
  machine.labels.find(label => label.startsWith('name:'))?.slice('name:'.length)

/** The stack id among a machine's labels. */
const idOf = (machine: Machine): string | undefined =>
  machine.labels.find(label => parseStackId(label) != null)

const iso = (ms: number): string => new Date(ms).toISOString()

// ---- The handle ----

/**
 * The harness's handle of a record: `name`, `hosts`, `control` and
 * `commits`, and `push: 'deliver'` on a delivering stack only. No password,
 * machine or time.
 */
export function handleOf(record: StackRecord | StackHandle): StackHandle {
  return {
    name: record.name,
    hosts: record.hosts,
    control: record.control,
    commits: record.commits ?? {},
    ...(record.push === 'deliver' ? { push: 'deliver' as const } : {})
  }
}

/** The local copy of a stack's handle. */
export const handlePath = (
  ctx: Pick<StackContext, 'stacksDir'>,
  id: string
): string => join(ctx.stacksDir, `${id}.json`)

/** Remembers a record's secrets, so no line or file shows them. */
function rememberRecord(record: StackRecord): void {
  remember(record.control?.token)
  remember(record.couch?.password)
  remember(record.apiKeys?.harness?.apiSecret)
  remember(record.apiKeys?.cli?.apiSecret)
}

/**
 * Reads the handle off the caller's own stack machine over `mason ssh`,
 * copies it to `~/.cache/edge-e2e/stacks/<id>.json` (mode 0600), and
 * answers it with the copy's path.
 */
export async function readHandle(
  ctx: Pick<StackContext, 'machines' | 'source' | 'relayFor' | 'stacksDir'>,
  id: string
): Promise<{ record: StackRecord; path: string }> {
  const machine = await stackMachine(ctx, id)
  const read = await ctx.relayFor(machine.id).ssh(`cat ${HANDLE_FILE}`)
  if (read.code !== 0)
    throw new Blocked(
      `stack ${id} (machine ${machine.id}, ${
        machine.state
      }) has no handle: it is not up${
        read.stderr.trim() === '' ? '' : ` (${read.stderr.trim()})`
      }`
    )
  let record: StackRecord
  try {
    record = JSON.parse(read.stdout)
  } catch (error) {
    throw new HarnessFault(`stack ${id}'s handle on ${machine.id} is not JSON`)
  }
  rememberRecord(record)
  if (record.id !== id || record.machine !== machine.id)
    throw new HarnessFault(
      `the handle on ${machine.id} names ${String(record.id)} on ${String(
        record.machine
      )}, not ${id}`
    )
  const path = handlePath(ctx, id)
  writePrivate(path, `${JSON.stringify(record, null, 2)}\n`)
  return { record, path }
}

// ---- Pool names ----

/** Answers who holds a name, as the caller may see it. */
function holderOf(pair: AddressPair, mine: Machine[]): string {
  const own = mine.find(machine => machine.id === pair.machine)
  if (own != null) {
    const id = idOf(own)
    return id == null
      ? `your machine ${own.id}`
      : `your stack ${id} (machine ${own.id})`
  }
  return pair.machine == null ? pair.state : `machine ${pair.machine}`
}

/** Blocks on a wanted name that is held, naming its holder as the caller may see it. */
function heldRefusal(
  name: string,
  pair: AddressPair | undefined,
  mine: Machine[]
): Blocked {
  if (pair == null)
    return new Blocked(
      `${name} is not imported into Mason's address pairs (${pairNameOf(
        name
      )}); an admin imports it (e2e/runner/README.md, Adding a pool name)`
    )
  const own = mine.find(machine => machine.id === pair.machine)
  if (own != null) {
    const id = idOf(own)
    return new Blocked(
      id == null
        ? `${name} is held by your machine ${own.id}`
        : `${name} is held by your stack ${id}`
    )
  }
  if (pair.machine != null)
    return new Blocked(`${name} is held by machine ${pair.machine}, not yours`)
  return new Blocked(
    `${name} is ${pair.state}${pair.reason == null ? '' : `: ${pair.reason}`}`
  )
}

/** A Mason 422 naming an address pair that is not free. */
const pairTaken = (error: unknown): boolean =>
  wireStatusOf(error) === 422 && /address pair/i.test(sentenceOf(error))

/** The pool's pairs, by pool name. */
async function poolPairs(
  ctx: Pick<StackContext, 'machines'>
): Promise<{ all: AddressPair[]; byName: Map<string, AddressPair> }> {
  const all = await ctx.machines.addresses()
  const byName = new Map<string, AddressPair>()
  for (const pair of all) {
    const name = poolNameOfPair(pair.name)
    if (name != null) byName.set(name, pair)
  }
  return { all, byName }
}

/**
 * Makes the stack's machine with a pool name's address pair: `wanted`,
 * else the lowest free name. A pair another caller took first moves on to
 * the next name; with `wanted` it blocks, naming the holder.
 */
async function claim(
  ctx: StackContext,
  id: string,
  options: {
    wanted?: string
    image: string
    ttlMinutes: number
    onCreated: (machine: Machine) => void
  }
): Promise<{ name: string; machine: Machine }> {
  const tried = new Set<string>()
  for (;;) {
    const { byName } = await poolPairs(ctx)
    const name =
      options.wanted ??
      POOL.find(
        candidate =>
          byName.get(candidate)?.state === 'free' && !tried.has(candidate)
      )
    if (name == null) {
      const mine = await ctx.machines.list()
      throw new Blocked(
        `no free pool name: ${POOL.map(item => {
          const pair = byName.get(item)
          return `${item} ${
            pair == null ? 'not imported' : holderOf(pair, mine)
          }`
        }).join(', ')}`
      )
    }
    tried.add(name)
    const pair = byName.get(name)
    if (options.wanted != null && pair?.state !== 'free')
      throw heldRefusal(name, pair, await ctx.machines.list())
    try {
      const machine = await ctx.machines.make(
        {
          fromSnapshot: options.image,
          addressPairName: pairNameOf(name),
          labels: [STACK_LABEL, id, nameLabelOf(name)],
          ttlMinutes: options.ttlMinutes,
          minCores: ctx.config.stackCores,
          minMemoryGb: ctx.config.stackMemoryGb,
          purpose: `edge-e2e stack ${id} on ${name}, from ${ctx.host}`.slice(
            0,
            200
          ),
          initScript: initScriptOf()
        },
        { onCreated: options.onCreated }
      )
      return { name, machine }
    } catch (error) {
      if (!pairTaken(error)) throw error
      if (options.wanted != null)
        throw heldRefusal(
          name,
          (await poolPairs(ctx)).byName.get(name),
          await ctx.machines.list()
        )
      ctx.say(`Another caller took ${name} first; trying the next name.`)
    }
  }
}

// ---- The image ----

/** The image builder's context, packing into `scratch` (made on first use). */
export function imageContextOf(
  ctx: StackContext,
  scratch: () => string
): ImageContext {
  return {
    machines: ctx.machines,
    say: ctx.say,
    pause: ctx.pause,
    pollTries: ctx.pollTries,
    relayFor: ctx.relayFor,
    host: ctx.host,
    pack: async server =>
      await archive(
        ctx.cache,
        ctx.servers[server].module,
        ctx.servers[server].commit,
        scratch()
      )
  }
}

/**
 * Answers the stack image's snapshot name, building it when missing, for
 * `stack up` and `stack image` alike. `id` labels a builder. The server
 * sources it packs are not kept.
 */
export async function stackImage(
  ctx: StackContext,
  id: string
): Promise<string> {
  const { place, region } = placeOf((await poolPairs(ctx)).all)
  const script = imageScriptOf(ctx.servers)
  const name = imageNameOf(ctx.serversJsonText, script, place)
  let scratch: string | undefined
  try {
    return await ensureImage(
      imageContextOf(ctx, () => {
        scratch = scratch ?? ctx.scratchDir()
        return scratch
      }),
      { name, script, servers: ctx.servers, region, id }
    )
  } finally {
    if (scratch != null) rmSync(scratch, { recursive: true, force: true })
  }
}

// ---- up ----

/**
 * Runs a bring-up until it ends or `signal` is aborted, whichever is first,
 * and then throws the signal's reason. The work gets a context that makes no
 * machine once the signal is aborted, and a creation request already sent is
 * waited for: its machine is Mason's from its answer on, so the caller's
 * `down` finds it by its label.
 */
async function buildUnlessAborted<T>(
  ctx: StackContext,
  signal: AbortSignal | undefined,
  work: (ctx: StackContext) => Promise<T>
): Promise<T> {
  if (signal == null) return await work(ctx)
  signal.throwIfAborted()
  const { machines } = ctx
  const creating: Array<Promise<void>> = []
  const make: Machines['make'] = async (request, options = {}) => {
    signal.throwIfAborted()
    let answered = (): void => {}
    creating.push(
      new Promise(resolve => {
        answered = resolve
      })
    )
    try {
      return await machines.make(request, {
        ...options,
        onCreated: made => {
          answered()
          options.onCreated?.(made)
        }
      })
    } finally {
      answered()
    }
  }
  // The context's own getters (cli.ts `contextOf`) stay unread until used:
  const own: StackContext = Object.create(ctx, {
    machines: { value: { ...machines, make } }
  })
  try {
    return await unlessAborted(signal, async () => await work(own))
  } finally {
    await Promise.all(creating)
  }
}

/**
 * `stack image`: the stack image, built when it is missing. When `signal` is
 * aborted no builder is made after it, one being made is waited for, and the
 * builder is destroyed before the signal's reason is thrown.
 */
export async function makeImage(
  ctx: StackContext,
  signal?: AbortSignal
): Promise<string> {
  const id = stackId('image', ctx.now(), ctx.suffix())
  try {
    return await buildUnlessAborted(
      ctx,
      signal,
      async own => await stackImage(own, id)
    )
  } catch (error) {
    // Any other failure ends in `ensureImage`, which destroys the builder:
    if (signal?.aborted === true)
      await down(ctx, id, { quiet: true }).catch((downError: unknown) => {
        ctx.say(
          `an image builder of ${id} may still be up, until your next stack reap more than two hours after it was made, or its TTL: ${
            (downError as Error).message
          }`
        )
      })
    throw error
  }
}

const secret = (bytes = 24): string => {
  const value = randomBytes(bytes).toString('hex')
  remember(value)
  return value
}

/** Brings a stack up, answering its record. */
export async function up(
  ctx: StackContext,
  options: UpOptions
): Promise<StackRecord> {
  // Everything that can block, before anything is made:
  checkCheckout(options.checkout)
  const fixed = readFixedRates(options.checkout, options.fixedRatesFile)
  const ranked = readCoinrank(options.checkout)
  const captcha = readCaptchaModes(options.checkout)
  if (options.name != null && !isPoolName(options.name))
    throw new Blocked(`${options.name} is not a pool name (p01 … p32)`)
  // A delivering stack's sender, checked once here: the push server's
  // config and the record both follow it, so they never disagree.
  let delivery: DeployInput['delivery']
  if (options.push === 'deliver') {
    if (options.firebaseAdmin == null)
      throw new Blocked(
        'a delivering stack needs PUSH_FIREBASE_ADMIN, which this stack up did not fetch'
      )
    delivery = {
      appApiKey: options.apiKeys.app.apiKey,
      firebaseAdmin: options.firebaseAdmin
    }
  }
  const ttlMinutes = options.ttlMinutes ?? ctx.config.stackTtlMinutes
  const servers: Record<
    string,
    { module: string; commit: string; ref?: string }
  > = {}
  for (const server of SERVER_NAMES) {
    const spec = ctx.servers[server]
    const ref = options.refs?.[server]
    servers[server] =
      ref == null
        ? { module: spec.module, commit: spec.commit }
        : {
            module: spec.module,
            ref,
            commit: await resolveRef(ctx.cache, spec.module, ref)
          }
  }

  // Reap first (the caller's own leftovers), then a wanted name that is
  // held blocks, before anything is made:
  await reap(ctx)
  if (options.name != null) {
    const pair = (await poolPairs(ctx)).byName.get(options.name)
    if (pair?.state !== 'free')
      throw heldRefusal(options.name, pair, await ctx.machines.list())
  }
  const id = stackId(options.identifier, ctx.now(), ctx.suffix())
  options.onId?.(id)
  const createdAt = ctx.now().toISOString()
  ctx.say(`Bringing up ${id}.`)
  ctx.say(`Fixed rates: ${fixed.source}.`)
  ctx.say(`Coinrank: ${ranked.source}.`)
  ctx.say(
    delivery != null
      ? 'Push: deliver (the app key sends through Firebase).'
      : 'Push: capture-only.'
  )
  try {
    return await buildUnlessAborted(
      ctx,
      options.signal,
      async own =>
        await build(
          own,
          id,
          createdAt,
          servers,
          ttlMinutes,
          options,
          delivery,
          fixed.fixedRates,
          ranked.coinrank,
          captcha
        )
    )
  } catch (error) {
    ctx.say(`up failed: ${(error as Error).message}`)
    try {
      await down(ctx, id, { quiet: true })
    } catch (downError) {
      ctx.say(
        `down after the failed up also failed, so a machine of ${id} may still be up. stack down ${id} ends it now; else it goes with your next stack up or stack reap more than two hours after it was made, or at its TTL: ${
          (downError as Error).message
        }`
      )
    }
    throw error
  }
}

async function build(
  ctx: StackContext,
  id: string,
  createdAt: string,
  servers: Record<string, { module: string; commit: string; ref?: string }>,
  ttlMinutes: number,
  options: UpOptions,
  delivery: DeployInput['delivery'],
  fixedRates: FixedRates,
  coinrank: Coinrank,
  captcha: CaptchaModes
): Promise<StackRecord> {
  // 1. The image:
  const image = await stackImage(ctx, id)

  // 2. The stack's secrets:
  const secrets: StackSecrets = {
    couchPassword: secret(),
    controlToken: secret(),
    syncApiKey: secret(),
    // Held only in the control server's config; secret() remembers it, so
    // the redactor hides it from every line:
    pushAdminKey: secret(16)
  }
  // The stack's own key pairs, which only its handle holds:
  const apiKeys: StackApiKeys = {
    harness: { apiKey: secret(32), apiSecret: secret(32) },
    cli: { apiKey: secret(32), apiSecret: secret(32) }
  }

  // 3. A pool name and its machine:
  const { name, machine } = await claim(ctx, id, {
    wanted: options.name,
    image,
    ttlMinutes,
    onCreated: made => {
      ctx.say(
        `Created machine ${made.id} for ${id}; waiting until it is ready.`
      )
    }
  })
  const ip = machine.addressPair?.ip
  if (ip == null)
    throw new HarnessFault(`machine ${machine.id} came up with no address pair`)
  ctx.say(`machine ${machine.id} is up on ${name} (${ip}).`)
  const box = ctx.relayFor(machine.id)
  await box.waitForSsh(ctx.pollTries, ctx.pause)

  // 4. The certificate, once the name's hosts reach this machine:
  for (const service of ['control', 'login'] as const)
    await waitResolves(ctx, hostOf(service, name), ip)
  const certificate = await ensureCertificate(
    {
      s3: ctx.s3,
      spaceKey: ctx.spaceKey,
      bucket: ctx.bucket,
      now: ctx.now,
      say: ctx.say,
      remote: box,
      fetchFn: ctx.fetchFn,
      acmeFor: ctx.acmeFor,
      pause: ctx.pause,
      challengeTries: ctx.pollTries
    },
    name
  )

  // 5. Files, then the deploy:
  must(
    await box.ssh(
      `mkdir -p ${CONTROL_DIR}/e2e/stack ${WORLDS_DIR} ${UPLOAD_DIR}`
    ),
    'making the stack directories'
  )
  must(
    await box.syncTo(
      join(options.checkout, 'e2e', 'stack'),
      `${CONTROL_DIR}/e2e/stack`
    ),
    'copying the control server'
  )
  const worlds = join(options.checkout, 'e2e', 'fixtures', 'worlds')
  if (existsSync(worlds))
    must(await box.syncTo(worlds, WORLDS_DIR), 'copying the worlds')
  // Which GUI commit the control server and worlds came from, read as they
  // were copied; rsync copies the working tree, so mark uncommitted changes:
  let controlCommit: string | undefined
  const controlHead = await ctx.exec('git', ['rev-parse', 'HEAD'], {
    cwd: options.checkout
  })
  if (controlHead.code === 0) {
    const changes = await ctx.exec(
      'git',
      ['status', '--porcelain', '--', 'e2e/stack', 'e2e/fixtures/worlds'],
      { cwd: options.checkout }
    )
    const dirty = changes.code !== 0 || changes.stdout.trim() !== ''
    controlCommit = `${controlHead.stdout.trim()}${dirty ? '-dirty' : ''}`
  }
  const rebuild = SERVER_NAMES.filter(
    server => servers[server].commit !== ctx.servers[server].commit
  )
  if (rebuild.length > 0) {
    const scratch = ctx.scratchDir()
    try {
      for (const server of rebuild) {
        const { module, commit } = servers[server]
        const tarball = await archive(ctx.cache, module, commit, scratch)
        must(
          await box.copyTo(tarball, `${UPLOAD_DIR}/${server}.tar.gz`),
          `copying ${server}'s source`
        )
        must(
          await box.ssh(
            `cat > ${UPLOAD_DIR}/${server}.tar.gz.commit`,
            `${commit}\n`
          ),
          `recording ${server}'s commit`
        )
        ctx.say(
          `${server} runs ${module} at ${
            servers[server].ref ?? commit
          } (${commit.slice(0, 8)}).`
        )
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
  const deploy = deployScriptOf({
    name,
    servers: ctx.servers,
    rebuild,
    secrets,
    ipApiKey: options.ipApiKey,
    certificate,
    fixedRates,
    coinrank,
    captcha,
    delivery,
    edgeServersInternal: edgeServersInternalOf(
      await infoDefaultsOf(box, rebuild.includes('info')),
      name
    )
  })
  must(
    await box.ssh(
      'umask 077 && cat > /root/e2e-deploy.sh && bash /root/e2e-deploy.sh > /root/e2e-deploy.log 2>&1; code=$?; rm -f /root/e2e-deploy.sh /root/e2e-doc.json; tail -n 40 /root/e2e-deploy.log; exit $code',
      deploy
    ),
    'the deploy'
  )

  // 6. Health, keys, health, baseline:
  const control: ControlTarget = {
    url: `https://${hostOf('control', name)}`,
    token: secrets.controlToken
  }
  const client = controlClient(control, ctx.fetchFn)
  // Healthy means each server also answers through Caddy, not only that
  // systemd calls its unit active (a key route restarts login and info):
  const answering = {
    tries: ctx.pollTries,
    pause: ctx.pause,
    hosts: SERVER_NAMES.map(service => `https://${hostOf(service, name)}`),
    fetchFn: ctx.fetchFn
  }
  await waitHealthy(client, answering)
  await client.registerKey({ ...options.apiKeys.app, appId: APP_KEY_APP_ID })
  ctx.say("Registered the fixture's app key.")
  for (const role of ['harness', 'cli'] as const) {
    await client.registerKey({ ...apiKeys[role], appId: APP_KEY_APP_ID })
    ctx.say(`Registered the stack's own ${role} key.`)
  }
  const health = await waitHealthy(client, answering)
  await baselineCheck({
    loginUrl: `https://${hostOf('login', name)}`,
    key: apiKeys.harness,
    fetchFn: ctx.fetchFn
  })
  ctx.say(
    'The baseline check created and deleted an account with the harness key.'
  )

  // 7. The handle, last:
  const commits: Record<string, string> = {}
  for (const server of SERVER_NAMES)
    commits[server] = health.units?.[server]?.commit ?? servers[server].commit
  if (controlCommit != null) commits.control = controlCommit
  const record: StackRecord = {
    version: 3,
    id,
    name,
    machine: machine.id,
    hosts: {
      login: `https://${hostOf('login', name)}`,
      sync: `https://${hostOf('sync', name)}`,
      info: `https://${hostOf('info', name)}`,
      change: `https://${hostOf('change', name)}`,
      rates: `https://${hostOf('rates', name)}`,
      push: `https://${hostOf('push', name)}`,
      referral: `https://${hostOf('referral', name)}`,
      logs: `https://${hostOf('logs', name)}`,
      control: control.url
    },
    control,
    couch: { port: 5984, user: 'admin', password: secrets.couchPassword },
    commits,
    ...(delivery != null ? { push: 'deliver' as const } : {}),
    apiKeys,
    createdAt,
    upAt: ctx.now().toISOString(),
    expiresAt: iso(machine.expiresAt)
  }
  const text = `${JSON.stringify(record, null, 2)}\n`
  must(
    await box.ssh(
      `umask 077 && mkdir -p ${HANDLE_FILE.replace(
        /\/[^/]+$/,
        ''
      )} && cat > ${HANDLE_FILE}.new && chmod 600 ${HANDLE_FILE}.new && mv ${HANDLE_FILE}.new ${HANDLE_FILE}`,
      text
    ),
    'writing the handle'
  )
  const path = handlePath(ctx, id)
  writePrivate(path, text)
  ctx.say(`${id} is up on ${name}. Handle: ${path}`)
  return record
}

/** The info server's default edgeServersInternal, read on the machine from its source. */
async function infoDefaultsOf(box: Remote, rebuilt: boolean): Promise<any> {
  const file = 'src/defaultJson/dbInfo/edgeServersInternal.json'
  const read = await box.ssh(
    rebuilt
      ? `tar -xzOf ${UPLOAD_DIR}/info.tar.gz ${file}`
      : `cat ${serverDir('info')}/${file}`
  )
  must(read, "reading the info server's edgeServersInternal")
  try {
    return JSON.parse(read.stdout)
  } catch (error) {
    throw new HarnessFault(
      "the info server's edgeServersInternal on the stack is not JSON"
    )
  }
}

/** Waits until a host name resolves here to the stack's address pair. */
async function waitResolves(
  ctx: StackContext,
  host: string,
  ip: string
): Promise<void> {
  for (let i = 0; i < ctx.pollTries; ++i) {
    if ((await ctx.lookup(host)) === ip) return
    await ctx.pause()
  }
  throw new HarnessFault(`${host} never resolved to ${ip}`)
}

// ---- down ----

/**
 * Blocks unless every machine about to be destroyed carries the stack id's
 * label: nothing of another stack, or of no stack, goes with this one.
 */
export function guardMachines(id: string, machines: Machine[]): void {
  const stray = machines.filter(machine => !machine.labels.includes(id))
  if (stray.length > 0)
    throw new Blocked(
      `refusing to take down ${stray
        .map(machine => machine.id)
        .join(', ')} for ${id}: not labelled with it`
    )
}

/**
 * Takes the caller's stack down: copies its logs back, destroys its
 * machine (which frees its pair) and any other of the caller's machines
 * labelled with the id, re-reads each until Mason calls it destroyed, and
 * deletes the local handle copy. A stack another key brought up is refused
 * as an unknown id is.
 */
export async function down(
  ctx: StackContext,
  id: string,
  options: { quiet?: boolean } = {}
): Promise<void> {
  checkId(id)
  const mine = await ctx.machines.list()
  const labelled = mine.filter(machine => machine.labels.includes(id))
  // The machine the local handle copy names, if there is one:
  const cached = cachedMachine(ctx, id)
  const extra =
    cached == null || labelled.some(machine => machine.id === cached)
      ? []
      : mine.filter(machine => machine.id === cached)
  const doomed = [...labelled, ...extra]
  if (doomed.length === 0) {
    if (options.quiet === true) return
    throw notAmong(id, ctx.source)
  }
  guardMachines(id, doomed)
  const stack = doomed.find(machine => machine.labels.includes(STACK_LABEL))
  const problems: string[] = []

  // 1. The logs, while the machine is there:
  if (stack != null && stack.state === 'ready') {
    const box = ctx.relayFor(stack.id)
    const dir = join(ctx.logsDir, id)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    let copied = 0
    const units = [...serviceUnitsOf(ctx.servers), 'control' as const]
    for (const unit of units) {
      const got = await box.copyBack(logOf(unit), join(dir, `${unit}.log`))
      if (got.code !== 0) ctx.say(`Could not copy ${unit}'s log back.`)
      else ++copied
    }
    const caddy = await box.copyBack(
      '/var/log/caddy/edge-e2e-access.log',
      join(dir, 'caddy-access.log')
    )
    if (caddy.code !== 0) ctx.say("Could not copy Caddy's access log back.")
    else ++copied
    ctx.say(
      copied === 0
        ? "Copied none of the stack's logs back."
        : `Copied ${copied} of the stack's ${
            units.length + 1
          } logs to ${dir} (from ${LOGS}).`
    )
  }

  // 2 and 3. The stack's machine first (it frees the pair), then the rest:
  const order =
    stack == null ? doomed : [stack, ...doomed.filter(m => m !== stack)]
  for (const machine of order) {
    try {
      await ctx.machines.destroy(machine.id)
    } catch (error) {
      problems.push(`destroying ${machine.id}: ${(error as Error).message}`)
    }
  }

  // 4. Confirm each by id:
  let left: string[] = order.map(machine => machine.id)
  for (let i = 0; i < ctx.confirmTries && left.length > 0; ++i) {
    if (i > 0) await ctx.pause()
    const still: string[] = []
    for (const machineId of left) {
      try {
        const now = await ctx.machines.get(machineId)
        if (now.state !== 'destroyed') still.push(machineId)
      } catch (error) {
        if (wireStatusOf(error) !== 404) still.push(machineId)
      }
    }
    left = still
  }
  if (problems.length > 0 || left.length > 0)
    throw new HarnessFault(
      `${id} is not all gone: ${[
        ...problems,
        ...left.map(machineId => `${machineId} is not destroyed yet`)
      ].join('; ')}; run stack down again`
    )

  // 5. The local copy:
  rmSync(handlePath(ctx, id), { force: true })
  ctx.say(
    `${id} is down: ${order.map(machine => machine.id).join(', ')} destroyed${
      stack == null ? '' : `; ${nameOf(stack) ?? 'its name'} is free`
    }.`
  )
}

/** The machine the local handle copy names, if a copy exists. */
function cachedMachine(
  ctx: Pick<StackContext, 'stacksDir'>,
  id: string
): string | undefined {
  try {
    const record = JSON.parse(readFileSync(handlePath(ctx, id), 'utf8'))
    rememberRecord(record)
    return typeof record?.machine === 'string' ? record.machine : undefined
  } catch (error) {
    return undefined
  }
}

// ---- status and reap ----

/**
 * One line per pool name with its Mason address pair, as the caller's key
 * may see it, then the caller's own stack machines that hold no pool name
 * and its image builders.
 */
export async function status(ctx: StackContext): Promise<string[]> {
  const [{ byName }, mine] = await Promise.all([
    poolPairs(ctx),
    ctx.machines.list()
  ])
  const lines: string[] = []
  const shown = new Set<string>()
  for (const name of POOL) {
    const pair = byName.get(name)
    if (pair == null) {
      lines.push(`${name}: not imported`)
      continue
    }
    if (pair.state === 'free') {
      lines.push(`${name}: free`)
      continue
    }
    // Mason's pair holds a machine while `pending` (claimed) or `assigned`:
    if (pair.machine != null) {
      const own = mine.find(machine => machine.id === pair.machine)
      if (own != null) {
        shown.add(own.id)
        lines.push(
          `${name}: yours, machine ${own.id} (${own.state}), stack ${
            idOf(own) ?? '(no id)'
          }, "${own.purpose}", since ${iso(own.createdAt)}, ends ${iso(
            own.expiresAt
          )}`
        )
      } else {
        lines.push(`${name}: held by machine ${pair.machine ?? '(unknown)'}`)
      }
      continue
    }
    lines.push(
      `${name}: ${pair.state}${pair.reason == null ? '' : ` (${pair.reason})`}`
    )
  }
  for (const machine of mine) {
    if (shown.has(machine.id)) continue
    if (machine.labels.includes(STACK_LABEL))
      lines.push(
        `stack ${idOf(machine) ?? '(no id)'}: machine ${machine.id} (${
          machine.state
        }) holds no pool name, since ${iso(machine.createdAt)}, ends ${iso(
          machine.expiresAt
        )}`
      )
    else if (machine.labels.includes(IMAGE_LABEL))
      lines.push(
        `image builder ${machine.id} (${machine.state}) for ${
          idOf(machine) ?? '(no id)'
        }, since ${iso(machine.createdAt)}, ends ${iso(machine.expiresAt)}`
      )
  }
  return lines
}

/** The leftover age `EDGE_E2E_LEFTOVER_MS` sets, in milliseconds; a non-number is ignored. */
export function leftoverMsOf(env: NodeJS.ProcessEnv): number {
  const text = env.EDGE_E2E_LEFTOVER_MS
  const value = text == null || text.trim() === '' ? NaN : Number(text)
  return Number.isFinite(value) && value >= 0 ? value : LEFTOVER_MS
}

/**
 * Destroys, among the caller's own machines only, a stack machine with no
 * handle older than `leftoverMs` (a stack whose `up` died), and an image
 * builder older than two hours. An up stack is left to its TTL or its
 * `down`. Answers what it destroyed.
 */
export async function reap(ctx: StackContext): Promise<string[]> {
  const gone: string[] = []
  const now = ctx.now().getTime()
  for (const machine of await ctx.machines.list()) {
    const age = now - machine.createdAt
    const id = idOf(machine) ?? '(no id)'
    let why: string | undefined
    if (machine.labels.includes(STACK_LABEL)) {
      if (!(age > ctx.leftoverMs)) continue
      if (machine.state === 'ready') {
        const has = await ctx.relayFor(machine.id).ssh(`test -f ${HANDLE_FILE}`)
        if (has.code === 0) continue
        if (has.code !== 1) {
          ctx.say(
            `Could not tell whether ${id} (machine ${machine.id}) is up; left it.`
          )
          continue
        }
      }
      why = 'a stack machine with no handle'
    } else if (machine.labels.includes(IMAGE_LABEL)) {
      if (!(age > BUILDER_LEFTOVER_MS)) continue
      why = 'an image builder'
    } else continue
    try {
      await ctx.machines.destroy(machine.id)
      gone.push(`${id} (machine ${machine.id})`)
      ctx.say(
        `Reaped ${id}: ${why}, machine ${machine.id}, ${Math.round(
          age / 60000
        )} minutes old.`
      )
    } catch (error) {
      ctx.say(
        `reap could not destroy ${machine.id}: ${(error as Error).message}`
      )
    }
  }
  return gone
}

/** Real defaults for the lookup the waits use. */
export async function lookupV4(host: string): Promise<string | undefined> {
  try {
    return (await dnsLookup(host, { family: 4 })).address
  } catch (error) {
    return undefined
  }
}
