// Mason over `node:https` with its TLS pin: the runner's one transport, and
// the builds server's client on it. The builds server answers published-build lookups, run
// requests (the e2e build and module packs), joining a run already in
// flight, the wait, a pack run's record, and the build download. The devices
// target's test-devices routes ride the same transport from devices.ts, the
// only module that names them.
//
// With a pin (`sha256//<base64 SHA-256 of the SPKI>`), the TLS connection is
// made and its certificate checked before a request byte is written; without
// one, normal CA verification applies. A response answers its status, its
// headers and its body as bytes (a screenshot is a PNG, and some answers
// carry only a header); a request body may be text, bytes or a file stream
// (an app goes up byte for byte). The runner never names a Mason node: the
// requested commit's Masonfile selectors decide where each stage runs.

import { createHash, X509Certificate } from 'node:crypto'
import { createWriteStream, renameSync, rmSync } from 'node:fs'
import type { ClientRequest, IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { connect, type TLSSocket } from 'node:tls'

import { Blocked, HarnessFault } from '../../errors'
import { type MasonTarget, pinMismatchOf, workKeyOf } from '../../mason'
import { remember } from '../../redact'
import { ownSetupFailure } from '../cache'
import { sortedPins } from './tarball'

export interface MasonHttpRequest {
  method: string
  url: URL
  headers: Record<string, string>
  /** JSON text, bytes, or a file stream sent as it is read. */
  body?: string | Buffer | Readable
  pin?: string
  /** The block a certificate that does not match `pin` raises. */
  pinMismatch?: string
  /**
   * Reads the answer for this long once its headers arrive, then stops and
   * answers what it read (`GET …/stream` never ends on its own).
   */
  abortAfterMs?: number
  /**
   * How long the connection may go with nothing sent or received, from the
   * connect to the end of the answer's body, before the request fails with
   * ETIMEDOUT (default: no limit).
   */
  idleMs?: number
}

export interface MasonHttpResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
}

/** Sends one request to Mason (tests swap it for a fake). */
export type MasonTransport = (
  request: MasonHttpRequest
) => Promise<MasonHttpResponse>

/** A certificate's pin: `sha256//` + base64 SHA-256 of its SPKI. */
export function spkiPin(raw: Buffer): string {
  const spki = new X509Certificate(raw).publicKey.export({
    type: 'spki',
    format: 'der'
  })
  return `sha256//${createHash('sha256').update(spki).digest('base64')}`
}

export const PIN_MISMATCH = "Mason's certificate does not match its pin"

/** The error of a connection that went `ms` with nothing sent or received. */
export const idleError = (ms: number): Error =>
  Object.assign(new Error(`no answer for ${ms / 1000} s`), {
    code: 'ETIMEDOUT'
  })

/**
 * A TLS connection whose certificate matches the pin, checked before
 * anything is sent. A connect or handshake that goes `idleMs` with nothing
 * received fails.
 */
export async function pinnedSocket(
  url: URL,
  pin: string,
  mismatch = PIN_MISMATCH,
  idleMs?: number
): Promise<TLSSocket> {
  return await new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const socket = connect({
      host,
      port: Number(url.port === '' ? 443 : url.port),
      servername: isIP(host) === 0 ? host : undefined,
      rejectUnauthorized: false,
      ALPNProtocols: ['http/1.1']
    })
    if (idleMs != null)
      socket.setTimeout(idleMs, () => {
        socket.destroy(idleError(idleMs))
      })
    socket.once('error', reject)
    socket.once('secureConnect', () => {
      socket.setTimeout(0)
      const raw = socket.getPeerCertificate()?.raw
      if (raw == null || spkiPin(raw) !== pin) {
        socket.destroy()
        reject(new Blocked(mismatch))
        return
      }
      socket.off('error', reject)
      resolve(socket)
    })
  })
}

/** Fails a request that goes `idleMs` with nothing sent or received. */
function bounded(req: ClientRequest, idleMs: number | undefined): void {
  if (idleMs == null) return
  req.setTimeout(idleMs, () => {
    req.destroy(idleError(idleMs))
  })
}

/**
 * Reads a response to its end, or for `abortAfterMs` and then stops. A body
 * that goes `idleMs` with nothing received fails with ETIMEDOUT.
 */
async function readResponse(
  response: IncomingMessage,
  abortAfterMs?: number,
  idleMs?: number
): Promise<MasonHttpResponse> {
  return await new Promise((resolve, reject) => {
    if (idleMs != null)
      response.setTimeout(idleMs, () => {
        response.destroy(idleError(idleMs))
      })
    const chunks: Buffer[] = []
    let settled = false
    const settle = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks)
      })
    }
    const timer =
      abortAfterMs == null
        ? undefined
        : setTimeout(() => {
            settle()
            response.destroy()
          }, abortAfterMs)
    response.on('data', (chunk: Buffer) => {
      if (!settled) chunks.push(chunk)
    })
    response.on('end', settle)
    // A stream the server cuts off answers what it sent:
    response.on('close', settle)
    response.on('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
  })
}

/** The real transport: HTTPS, pinned when a pin is given. */
export const httpsTransport: MasonTransport = async request => {
  const socket =
    request.pin == null
      ? undefined
      : await pinnedSocket(
          request.url,
          request.pin,
          request.pinMismatch,
          request.idleMs
        )
  return await new Promise((resolve, reject) => {
    const req = httpsRequest(
      request.url,
      {
        method: request.method,
        headers: request.headers,
        ...(socket == null ? {} : { createConnection: () => socket })
      },
      response => {
        // The answer's headers are in; its body has an idle time of its own:
        req.setTimeout(0)
        readResponse(response, request.abortAfterMs, request.idleMs).then(
          resolve,
          reject
        )
      }
    )
    bounded(req, request.idleMs)
    req.on('error', reject)
    const { body } = request
    if (body instanceof Readable) {
      // A request that fails stops reading the file, and lets it go:
      req.on('error', () => body.destroy())
      body.on('error', error => {
        req.destroy(error)
      })
      body.pipe(req)
    } else {
      req.end(body)
    }
  })
}

const REDIRECTS = [301, 302, 303, 307, 308]

/** How long a build download may go with no bytes before it is broken off. */
export const DOWNLOAD_IDLE_MS = 2 * 60 * 1000

/**
 * Opens a GET and answers its response once the headers arrive; one that
 * goes `idleMs` with nothing sent or received before then fails.
 */
async function openGet(
  url: URL,
  options: {
    headers: Record<string, string>
    socket?: TLSSocket
    ca?: string
    idleMs?: number
  }
): Promise<IncomingMessage> {
  const { socket } = options
  return await new Promise((resolve, reject) => {
    const req = httpsRequest(
      url,
      {
        method: 'GET',
        headers: options.headers,
        ...(socket == null ? {} : { createConnection: () => socket }),
        ...(options.ca == null ? {} : { ca: options.ca })
      },
      response => {
        req.setTimeout(0)
        resolve(response)
      }
    )
    bounded(req, options.idleMs)
    req.on('error', reject)
    req.end()
  })
}

/**
 * The error an answer's body gives. A body that goes `idleMs` with nothing
 * received, or breaks off, is said as such.
 */
const errorText = async (
  response: IncomingMessage,
  idleMs?: number
): Promise<string> => {
  let text: string
  try {
    text = (await readResponse(response, undefined, idleMs)).body.toString(
      'utf8'
    )
  } catch (error) {
    return `its body broke off (${
      error instanceof Error ? error.message : String(error)
    })`
  }
  try {
    return String(JSON.parse(text)?.error ?? '')
  } catch (error) {
    return text.trim().slice(0, 200)
  }
}

/**
 * Downloads a build from the builds server to `path`: `GET /api/v2/builds/<id>/download`
 * with the key and the pin, then the one redirect the builds server answers for a build
 * kept in a Space, to the signed URL with normal CA verification and no
 * `Authorization`. The body streams to `part` (default `<path>.part`),
 * renamed once whole. Each step, from the connect and the handshake through
 * both requests' headers to the end of the body (an error answer's too), is
 * broken off once it goes `idleMs` (default DOWNLOAD_IDLE_MS) with nothing
 * received, so a stalled download fails rather than holding its build's
 * lock; a body still arriving past `timeoutMs` (none by default) is broken
 * off too. The signed URL is never logged or put in an
 * error. `ca` replaces the system CAs for the redirect's host (tests only).
 */
export async function downloadTo(options: {
  url: URL
  key: string
  pin?: string
  pinMismatch?: string
  path: string
  part?: string
  idleMs?: number
  /** How long the body may take to arrive in all. */
  timeoutMs?: number
  ca?: string
  /** How a refusal names the key (`your work key (<source>)`). */
  keyName?: string
}): Promise<{ bytes: number }> {
  remember(options.key)
  const idleMs = options.idleMs ?? DOWNLOAD_IDLE_MS
  const socket =
    options.pin == null
      ? undefined
      : await pinnedSocket(
          options.url,
          options.pin,
          options.pinMismatch,
          idleMs
        )
  let response = await openGet(options.url, {
    headers: { authorization: `Bearer ${options.key}` },
    socket,
    idleMs
  })
  const what = `the download of ${options.url.pathname}`
  if (REDIRECTS.includes(response.statusCode ?? 0)) {
    const location = response.headers.location
    response.resume()
    if (location == null)
      throw new HarnessFault(
        `the builds server redirected ${what} to no location`
      )
    const target = new URL(location, options.url)
    remember(target.search)
    // No Authorization, and the system's CAs (or the test's):
    response = await openGet(target, {
      headers: {},
      ca: options.ca,
      idleMs
    }).catch((error: unknown) => {
      throw new HarnessFault(
        `the signed storage of ${what} failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    })
    if (response.statusCode !== 200) {
      const status = response.statusCode ?? 0
      response.resume()
      throw new HarnessFault(
        `the signed storage answered ${status} to ${what}${
          REDIRECTS.includes(status)
            ? ' (a second redirect is not followed)'
            : ''
        }`
      )
    }
  } else if (response.statusCode !== 200) {
    const status = response.statusCode ?? 0
    const why = await errorText(response, idleMs)
    if (status === 401 || status === 403)
      throw new Blocked(
        `Mason answered ${status} to ${what}: ${
          options.keyName ?? 'the key'
        } needs builds.read`
      )
    throw new HarnessFault(
      `the builds server answered ${status} to ${what}: ${why}`
    )
  }
  const part = options.part ?? `${options.path}.part`
  let bytes = 0
  let idle: NodeJS.Timeout | undefined
  const touched = (): void => {
    clearTimeout(idle)
    idle = setTimeout(() => {
      response.destroy(new Error(`nothing arrived for ${idleMs / 1000} s`))
    }, idleMs)
  }
  touched()
  response.on('data', (chunk: Buffer) => {
    bytes += chunk.length
    touched()
  })
  const { timeoutMs } = options
  const cap =
    timeoutMs == null
      ? undefined
      : setTimeout(() => {
          response.destroy(
            new Error(`it was still arriving after ${timeoutMs / 1000} s`)
          )
        }, timeoutMs)
  try {
    await pipeline(response, createWriteStream(part, { mode: 0o600 }))
  } catch (error) {
    rmSync(part, { force: true })
    throw new HarnessFault(`${what} broke off: ${(error as Error).message}`)
  } finally {
    clearTimeout(idle)
    clearTimeout(cap)
  }
  renameSync(part, options.path)
  return { bytes }
}

/** How long a read rides out the builds server being away, and the waits between tries. */
export const BUILDS_OUTAGE_MS = 5 * 60 * 1000
export const BUILDS_BACKOFF_MS = [2_000, 4_000, 8_000, 16_000, 30_000]

/** The network failures of a connection that broke or never came. */
const BUILDS_NETWORK_CODES = new Set([
  'ENOTFOUND',
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT'
])

/** Why a call failed on the network (its code), or undefined for any other error. */
export function networkCode(error: unknown): string | undefined {
  for (
    let at: any = error, depth = 0;
    at != null && depth < 4;
    at = at.cause, depth++
  ) {
    if (typeof at.code === 'string' && BUILDS_NETWORK_CODES.has(at.code))
      return at.code
  }
  const message = String((error as Error | undefined)?.message ?? '')
  if (/socket hang up|fetch failed/.test(message)) return 'ECONNRESET'
  return undefined
}

/** The builds server stayed away past the ride: a harness error naming the outage. */
export class BuildsOutage extends HarnessFault {
  code: string
  minutes: number
  constructor(code: string, minutes: number, what: string) {
    super(
      `the builds server was unreachable for ${minutes}m (${code}) during ${what}`
    )
    this.code = code
    this.minutes = minutes
  }
}

/**
 * Sends a read; while it fails on the network or the builds server's gateway answers
 * 502, 503 or 504, says one line, backs off from 2 s doubling to 30 s, and
 * tries again, for up to `limitMs`; says one line when the builds server is back. Past
 * the limit it throws `BuildsOutage`.
 */
export async function rideBuilds(
  send: () => Promise<MasonHttpResponse>,
  options: {
    what: string
    sleep: (ms: number) => Promise<void>
    clock: () => number
    say: (line: string) => void
    limitMs?: number
  }
): Promise<MasonHttpResponse> {
  const limitMs = options.limitMs ?? BUILDS_OUTAGE_MS
  let started: number | undefined
  let waited = 0
  for (let attempt = 0; ; attempt++) {
    let why: string | undefined
    try {
      const answer = await send()
      if (![502, 503, 504].includes(answer.status)) {
        if (started != null)
          options.say(
            `the builds server is back after ${formatDuration(
              Math.max(options.clock() - started, waited)
            )} (${options.what})`
          )
        return answer
      }
      why = `HTTP ${answer.status}`
    } catch (error) {
      why = networkCode(error)
      if (why == null) throw error
    }
    started = started ?? options.clock()
    const gone = Math.max(options.clock() - started, waited)
    if (gone >= limitMs)
      throw new BuildsOutage(why, Math.round(limitMs / 60_000), options.what)
    if (attempt === 0)
      options.say(
        `the builds server is away (${why}) during ${
          options.what
        }; retrying for up to ${Math.round(limitMs / 60_000)} min`
      )
    const wait = Math.min(
      BUILDS_BACKOFF_MS[Math.min(attempt, BUILDS_BACKOFF_MS.length - 1)],
      limitMs - gone
    )
    await options.sleep(wait)
    waited += wait
  }
}

/**
 * How long a builds server call may go with nothing sent or received before
 * it fails (a read then rides it out as an outage): a call made under a
 * composition's claim never holds it for longer.
 */
export const MASON_IDLE_MS = 2 * 60 * 1000

export interface MasonClient {
  /** The work target's origin, for run links. */
  url: string
  /**
   * Sends a request, answering the status and JSON. 401 and 403 block,
   * naming the work key's source and the permission the route needs.
   */
  call: (
    method: string,
    path: string,
    permission: string,
    body?: unknown
  ) => Promise<{ status: number; json: any }>
}

export function masonClient(options: {
  target: MasonTarget
  request?: MasonTransport
  /** The outage ride's clock and sleep (tests inject them), and its log. */
  sleep?: (ms: number) => Promise<void>
  clock?: () => number
  say?: (line: string) => void
  /** How long a read rides out the builds server being away. */
  outageMs?: number
}): MasonClient {
  const {
    target,
    request = httpsTransport,
    sleep = async ms => {
      await new Promise(resolve => setTimeout(resolve, ms))
    },
    clock = Date.now,
    say = () => undefined,
    outageMs = BUILDS_OUTAGE_MS
  } = options
  const { key, pin } = target
  const base = target.origin
  remember(key)
  return {
    url: base,
    call: async (method, path, permission, body) => {
      const headers: Record<string, string> = {
        accept: 'application/json',
        authorization: `Bearer ${key}`
      }
      let text: string | undefined
      if (body !== undefined) {
        text = JSON.stringify(body)
        headers['content-type'] = 'application/json'
      }
      const send = async (): Promise<MasonHttpResponse> =>
        await request({
          method,
          url: new URL(`${base}${path}`),
          headers,
          body: text,
          pin,
          pinMismatch: pinMismatchOf(target),
          idleMs: MASON_IDLE_MS
        })
      // Reads ride out the builds server being away; a POST is sent once (it may have
      // been taken), and its caller decides what to do next:
      const answer =
        method === 'GET'
          ? await rideBuilds(send, {
              what: `GET ${path.split('?')[0]}`,
              sleep,
              clock,
              say,
              limitMs: outageMs
            })
          : await send()
      // The only reader of a transport answer here: it decodes the bytes.
      const decoded = answer.body.toString('utf8')
      if (answer.status === 401 || answer.status === 403) {
        // This run's key, not the shared work: a claim does not pass it on.
        throw ownSetupFailure(
          new Blocked(
            `Mason answered ${answer.status} to ${method} ${
              path.split('?')[0]
            }: ${workKeyOf(target)} needs ${permission}`
          )
        )
      }
      let json: any
      try {
        json = decoded === '' ? undefined : JSON.parse(decoded)
      } catch (error) {
        json = { error: decoded.trim().slice(0, 200) }
      }
      return { status: answer.status, json }
    }
  }
}

async function getOk(client: MasonClient, path: string): Promise<any> {
  const answer = await client.call(
    'GET',
    path,
    path.startsWith('/api/v2/builds') ? 'builds.read' : 'runs.read'
  )
  if (answer.status !== 200) {
    throw new HarnessFault(
      `Mason answered ${answer.status} to GET ${path}: ${String(
        answer.json?.error ?? ''
      )}`
    )
  }
  return answer.json
}

// ---- builds ----------------------------------------------------------------

export const GUI_PROJECT = 'edge-react-gui'
export const PLATFORMS = ['ios', 'android'] as const
export type Platform = (typeof PLATFORMS)[number]

/** A published build, in the fields the runner reads. */
export interface MasonBuild {
  id: number
  platform: string
  variant: string
  branch: string
  commit: string
  /** The id of the app the build installs, as Mason recorded it from the build. */
  bundleId?: string
  publishedAt: number
  run: string | null
}

export type E2eBuilds = Partial<Record<Platform, MasonBuild>>

/** Whether both platforms have a build. */
export const isComplete = (
  builds: E2eBuilds
): builds is Record<Platform, MasonBuild> =>
  builds.ios != null && builds.android != null

function newestPerPlatform(rows: MasonBuild[]): E2eBuilds {
  const out: E2eBuilds = {}
  for (const row of rows) {
    if (!(PLATFORMS as readonly string[]).includes(row.platform)) continue
    const platform = row.platform as Platform
    const have = out[platform]
    if (have == null || row.publishedAt > have.publishedAt) out[platform] = row
  }
  return out
}

/**
 * The e2e builds of `app` at a commit on a branch, newest per platform: a
 * develop build is never reused for a production run, nor the reverse. A
 * build whose app Mason did not record is not reused.
 */
export async function findE2eBuilds(
  client: MasonClient,
  branch: string,
  commit: string,
  app: string
): Promise<E2eBuilds> {
  const rows: MasonBuild[] = await getOk(
    client,
    `/api/v2/builds?project=${GUI_PROJECT}&branch=${encodeURIComponent(
      branch
    )}&variant=e2e&limit=50`
  )
  return newestPerPlatform(
    rows.filter(row => row.commit === commit && row.bundleId === app)
  )
}

/** The e2e builds a finished run published; a missing platform is a harness error. */
export async function runBuilds(
  client: MasonClient,
  run: string
): Promise<Record<Platform, MasonBuild>> {
  const builds = newestPerPlatform(
    await getOk(
      client,
      `/api/v2/builds?run=${encodeURIComponent(run)}&variant=e2e`
    )
  )
  for (const platform of PLATFORMS) {
    if (builds[platform] == null) {
      throw new HarnessFault(
        `Mason run ${run} published no ${platform} e2e build`
      )
    }
  }
  return builds as Record<Platform, MasonBuild>
}

// ---- requests ----------------------------------------------------------------

const E2E_PARAM = /\be2e\s*:\s*\{[^}]*type\s*:\s*'boolean'/
const PRODUCTION_PARAM = /\bproduction\s*:\s*\{[^}]*type\s*:\s*'boolean'/

/** The app an e2e build is, unless the run asks for production. */
export const DEVELOP_APP = 'app.edge.develop'
/** The app a `--production` e2e build is, and any e2e build of a Masonfile without the production param. */
export const PRODUCTION_APP = 'co.edgesecure.app'

/** An e2e run's request params, and the app its builds are. */
export interface E2eRequest {
  app: string
  params: Record<string, unknown>
}

/**
 * The params an e2e build request sends, and the app it builds, by the
 * GUI commit's Masonfile. A Masonfile with the production param builds the
 * develop app unless asked for production; the request always says which,
 * so a develop request never joins a production run in flight. One without
 * it (before the develop app) builds the production app, and cannot be
 * asked for it.
 */
export function e2eRequestOf(
  masonfile: string,
  production: boolean,
  ref: string
): E2eRequest {
  if (!PRODUCTION_PARAM.test(masonfile)) {
    if (production)
      throw new Blocked(
        `${ref} has no production e2e build: its Masonfile declares no production param (its e2e builds are always ${PRODUCTION_APP}); drop --production`
      )
    return { app: PRODUCTION_APP, params: { e2e: true } }
  }
  return {
    app: production ? PRODUCTION_APP : DEVELOP_APP,
    params: { e2e: true, production }
  }
}

/** The block for a GUI ref whose Masonfile has no e2e param. */
export const noE2e = (ref: string): Blocked =>
  new Blocked(
    `${ref} has no e2e build variant: its Masonfile declares no e2e param`
  )

/**
 * The branches whose Masonfile refuses the e2e variant (Masonfile.ts's
 * E2E_REFUSED_BRANCHES, refuseE2eOn): the store branches, and coinhub.
 */
export const E2E_REFUSED_BRANCHES = ['master', 'beta', 'staging', 'coinhub']

/**
 * The refused branches whose tree is not Edge's: coinhub's project builds
 * CoinHub's wallet, which the develop app's deploy patches do not apply to,
 * so a build branch made from it keeps that project and fails on a worker.
 */
const OTHER_APP_BRANCHES = ['coinhub']

/**
 * Blocks a build on a branch its Masonfile refuses the e2e variant on,
 * before Mason is asked (and before any pack or push): the run's setup would
 * fail on a worker, a harness error after a queued run. A build of the GUI
 * ref itself (`ownRef`) is blocked on every refused branch. A build branch
 * (`ref` is the GUI ref it was made from) is blocked when made from coinhub,
 * whose project it keeps, but not when made from a store branch: Mason
 * refuses a store branch by its name, which an `e2e-build_…` branch does not
 * carry, and its tree is Edge's. A Masonfile without the production param,
 * from before the refusal, refuses no branch.
 */
export function refuseE2eBranch(
  masonfile: string,
  ref: string,
  options: { ownRef: boolean }
): void {
  const refused = options.ownRef ? E2E_REFUSED_BRANCHES : OTHER_APP_BRANCHES
  if (PRODUCTION_PARAM.test(masonfile) && refused.includes(ref))
    throw new Blocked(
      `${ref} refuses the e2e variant: its Masonfile builds e2e on no store branch, nor coinhub (refuseE2eOn); run e2e from another branch`
    )
}

/** Blocks unless the GUI commit's Masonfile declares the e2e param. */
export function requireE2eParam(
  masonfile: string | undefined,
  ref: string
): asserts masonfile is string {
  if (masonfile == null || !E2E_PARAM.test(masonfile)) throw noE2e(ref)
}

export interface RunRequest {
  project: string
  branch: string
  commit: string
  params: Record<string, unknown>
}

export type RunKind = 'build' | 'pack'

/** Requests a run, answering its id. `ref` names the GUI ref in the no-e2e block. */
export async function requestRun(
  client: MasonClient,
  run: RunRequest,
  kind: RunKind,
  ref: string
): Promise<string> {
  const answer = await client.call('POST', '/api/v2/runs', 'runs.request', run)
  if (answer.status >= 200 && answer.status < 300) {
    const id = answer.json?.id
    if (typeof id !== 'string')
      throw new HarnessFault(`Mason answered a ${kind} request with no run id`)
    return id
  }
  const error = String(answer.json?.error ?? '')
  if (
    answer.status === 400 &&
    error.includes('Unknown parameter e2e') &&
    kind === 'build'
  )
    throw noE2e(ref)
  throw new HarnessFault(
    `Mason refused the ${kind} request (${answer.status}): ${error}`
  )
}

const sameValue = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

/**
 * A queued or running run for the same project, branch and commit whose
 * params hold every requested param with the requested value. Mason stores
 * a run's params with its workflow's defaults filled in, so the match is a
 * subset, never equality.
 */
export async function activeRun(
  client: MasonClient,
  run: RunRequest,
  options: { finished?: boolean } = {}
): Promise<string | undefined> {
  // Queued first: a run that moves from queued to running between the two
  // listings is then still found. After a lost request, a run that already
  // finished for the same commit and params is the one asked for, too.
  const statuses = ['queued', 'running']
  if (options.finished === true) statuses.push('succeeded', 'unstable')
  for (const status of statuses) {
    const rows: any[] = await getOk(
      client,
      `/api/v2/runs?project=${encodeURIComponent(
        run.project
      )}&branch=${encodeURIComponent(run.branch)}&status=${status}`
    )
    const match = rows.find(
      row =>
        (row.requested_commit ?? row.commit_sha) === run.commit &&
        Object.entries(run.params).every(([name, value]) =>
          sameValue(row.params?.[name], value)
        )
    )
    if (match != null) return String(match.id)
  }
  return undefined
}

export interface WaitContext {
  client: MasonClient
  say: (line: string) => void
  now: () => Date
  /** Waits between polls (30 seconds). */
  pause: () => Promise<void>
  timeoutMinutes: number
}

/** `1m05s`, or `12s`. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return minutes === 0
    ? `${rest}s`
    : `${minutes}m${String(rest).padStart(2, '0')}s`
}

const FINISHED = ['succeeded', 'unstable']
const FAILED = ['failed', 'cancelled', 'timed_out', 'interrupted']

/** Polls a run until it finishes, fails or the limit passes. */
export async function waitRun(
  ctx: WaitContext,
  kind: RunKind,
  id: string,
  ref: string
): Promise<any> {
  const start = ctx.now().getTime()
  for (;;) {
    let run: any
    try {
      run = await getOk(ctx.client, `/api/v2/runs/${encodeURIComponent(id)}`)
    } catch (error) {
      if (error instanceof BuildsOutage)
        throw new HarnessFault(
          `the builds server was unreachable for ${error.minutes}m (${error.code}) while waiting on Mason run ${id}`
        )
      throw error
    }
    const status = String(run?.status)
    if (FINISHED.includes(status)) {
      const took =
        typeof run.started === 'number' && typeof run.finished === 'number'
          ? run.finished - run.started
          : ctx.now().getTime() - start
      ctx.say(`Mason run ${id} ${status} in ${formatDuration(took)}`)
      return run
    }
    if (FAILED.includes(status)) {
      const reason = String(run.reason ?? status)
      if (kind === 'build' && reason.includes('Unknown parameter e2e'))
        throw noE2e(ref)
      throw new HarnessFault(
        `${kind} failed (Mason run ${id}): ${reason} ${ctx.client.url}/runs/${id}`
      )
    }
    if (ctx.now().getTime() - start >= ctx.timeoutMinutes * 60000) {
      throw new HarnessFault(
        `${kind} did not finish in ${ctx.timeoutMinutes} minutes (Mason run ${id})`
      )
    }
    await ctx.pause()
  }
}

/** Joins a matching run in flight, or requests one; answers its id and which. */
export async function startRun(
  ctx: WaitContext,
  run: RunRequest,
  kind: RunKind,
  ref: string
): Promise<{ id: string; joined: boolean }> {
  const joined = await activeRun(ctx.client, run)
  if (joined != null) {
    ctx.say(`joining Mason run ${joined}`)
    return { id: joined, joined: true }
  }
  let id: string
  try {
    id = await requestRun(ctx.client, run, kind, ref)
  } catch (error) {
    // A request that failed on the network may have been taken: look for
    // it before asking again, so the run is never requested twice.
    const code = networkCode(error)
    if (code == null) throw error
    ctx.say(
      `the ${kind} request failed on the network (${code}); looking for it on the builds server before asking again`
    )
    const taken = await activeRun(ctx.client, run, { finished: true })
    if (taken != null) {
      ctx.say(`joining Mason run ${taken}`)
      return { id: taken, joined: true }
    }
    id = await requestRun(ctx.client, run, kind, ref)
  }
  ctx.say(`requested Mason run ${id} (${kind} ${run.project} ${run.branch})`)
  return { id, joined: false }
}

/** Joins a matching run in flight, or requests one; answers its id. */
export async function ensureRun(
  ctx: WaitContext,
  run: RunRequest,
  kind: RunKind,
  ref: string
): Promise<string> {
  return (await startRun(ctx, run, kind, ref)).id
}

// ---- packs -----------------------------------------------------------------

/** The Masonfile's pack record: the upload stage's output. */
export interface MasonPackRecord {
  url: string
  sha512: string
  version: string
  commit: string
  pins: Record<string, string>
  uploaded: boolean
}

export interface PackRequest {
  /** The builds server's project slug. */
  project: string
  /** The module's ref when it is a branch, else the project's default branch. */
  branch: string
  commit: string
  /** The pins packed into it, by package name. */
  pins: Record<string, string>
  /** Each pin's sha512 integrity, by package name, which the pack checks its lockfile against. */
  pinsIntegrity: Record<string, string>
  /** The tarball URL the pack must answer. */
  url: string
  /** The module's ref, for messages. */
  ref: string
}

/** The run request for a pack: `pack` true, and the sorted pins and their sha512s as JSON. */
export const packRunRequest = (pack: PackRequest): RunRequest => ({
  project: pack.project,
  branch: pack.branch,
  commit: pack.commit,
  params: {
    pack: true,
    pins: JSON.stringify(sortedPins(pack.pins)),
    pinsIntegrity: JSON.stringify(sortedPins(pack.pinsIntegrity))
  }
})

const shown = (value: unknown): string =>
  value === undefined ? 'missing' : JSON.stringify(value)

/**
 * The pack record a finished pack run answers, from its `upload` stage's
 * output: its URL, commit and pins must be the requested ones and its
 * sha512 an integrity, or it is a harness error naming the field.
 */
export function packRecordOf(
  run: any,
  id: string,
  pack: PackRequest
): MasonPackRecord {
  const stages: any[] = Array.isArray(run?.stages) ? run.stages : []
  const output = stages.find(stage => stage?.name === 'upload')?.output
  const fail = (field: string, value: unknown, expected: string): never => {
    throw new HarnessFault(
      `Mason run ${id}'s pack record ${field} is ${shown(
        value
      )}, expected ${expected}`
    )
  }
  if (output == null || typeof output !== 'object')
    fail('(the upload stage output)', output, 'a pack record')
  if (output.url !== pack.url) fail('url', output.url, pack.url)
  if (output.commit !== pack.commit) fail('commit', output.commit, pack.commit)
  const pins = sortedPins(pack.pins)
  const got =
    output.pins != null && typeof output.pins === 'object'
      ? JSON.stringify(sortedPins(output.pins))
      : undefined
  if (got !== JSON.stringify(pins))
    fail('pins', output.pins, JSON.stringify(pins))
  const sha512: unknown = output.sha512
  if (typeof sha512 !== 'string' || !sha512.startsWith('sha512-'))
    fail('sha512', sha512, 'sha512-…')
  if (typeof output.version !== 'string')
    fail('version', output.version, 'a version')
  return {
    url: output.url,
    sha512: output.sha512,
    version: output.version,
    commit: output.commit,
    pins,
    uploaded: output.uploaded === true
  }
}

/** Requests a pack on the builds server, or joins the same pack in flight. */
export async function startPack(
  ctx: WaitContext,
  pack: PackRequest
): Promise<{ id: string; joined: boolean }> {
  return await startRun(ctx, packRunRequest(pack), 'pack', pack.ref)
}

/** Waits for a pack run and answers its checked record. */
export async function finishPack(
  ctx: WaitContext,
  id: string,
  pack: PackRequest
): Promise<MasonPackRecord> {
  const run = await waitRun(ctx, 'pack', id, pack.ref)
  return packRecordOf(run, id, pack)
}

/**
 * Packs a module on the builds server: requests `pack` with its pins (or joins the same
 * pack in flight), waits for it, and answers its checked record.
 */
export async function requestPack(
  ctx: WaitContext,
  pack: PackRequest
): Promise<{ record: MasonPackRecord; run: string; joined: boolean }> {
  const { id, joined } = await startPack(ctx, pack)
  return { record: await finishPack(ctx, id, pack), run: id, joined }
}
