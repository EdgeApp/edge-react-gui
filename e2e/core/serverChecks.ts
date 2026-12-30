import type { CouchDoc } from '../stack/couch'
import type { Platform } from './e2eSpec'
import { BlockedError, CheckpointFailure, HarnessError } from './result'

/**
 * What a scenario checks on its stack's servers: a read polled until the
 * stack answers it, and the app's requests in Caddy's access log
 * (`control.serverLog('caddy', since)`). A check that finds the app wrong
 * throws `CheckpointFailure`, the app's failure (exit 1). A check of a host
 * the stack does not run is blocked (exit 2), and a wait on the stack alone
 * that runs out is a `HarnessError` (exit 3); a stack or control error
 * comes through as it is, a harness error.
 */

export interface PollOptions {
  /** The reads, two seconds apart by default, for up to a minute. */
  tries?: number
  intervalMs?: number
  /** Why the last read did not answer, for the timeout's message. */
  why?: () => string
  /**
   * Whose wait it is. `app` (the default): the read waits on something the
   * app does, so running out is the app's failure. `stack`: the app has
   * done its part and the read waits on the stack's own servers, so
   * running out is a harness error.
   */
  waitsOn?: 'app' | 'stack'
  sleep?: (ms: number) => Promise<void>
}

/**
 * Calls `read` until it answers with neither undefined nor null, `tries`
 * times `intervalMs` apart. Running out names `what` and, with `why`, the
 * last read's reason: the app's failure, or with `waitsOn: 'stack'` a
 * harness error. Any error `read` throws comes through unchanged.
 */
export async function poll<T>(
  what: string,
  read: () => Promise<T | null | undefined>,
  opts: PollOptions = {}
): Promise<T> {
  const {
    tries = 30,
    intervalMs = 2000,
    why,
    waitsOn = 'app',
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = opts
  for (let i = 0; i < tries; ++i) {
    if (i > 0) await sleep(intervalMs)
    const found = await read()
    if (found != null) return found
  }
  // The reads are `intervalMs` apart, with no wait before the first:
  const reason = why?.() ?? ''
  const message = `No ${what} within ${((tries - 1) * intervalMs) / 1000} s${
    reason === '' ? '' : `: ${reason}`
  }`
  throw waitsOn === 'stack'
    ? new HarnessError(message)
    : new CheckpointFailure(message)
}

/**
 * Polls the login's push devices (`read`) for this launch's: not one an
 * earlier run left on a stack reused with --stack (`earlier`, read before
 * the launch), and one with a token. The app registers its device as it
 * signs in, with an empty token when Firebase gave it none, and the push
 * server skips such a device. So running out is the app's failure, and
 * its message names any device of this launch that has no token.
 */
export async function pollPushDevice(
  read: () => Promise<CouchDoc[]>,
  earlier: Set<string>,
  opts: Pick<PollOptions, 'tries' | 'intervalMs' | 'sleep'> = {}
): Promise<CouchDoc> {
  let tokenless: string[] = []
  return await poll(
    'push device with a token for the login',
    async () => {
      const fresh = (await read()).filter(doc => !earlier.has(doc._id))
      tokenless = fresh.filter(doc => !hasToken(doc)).map(doc => doc._id)
      return fresh.find(hasToken)
    },
    {
      ...opts,
      why: () =>
        tokenless.length === 0
          ? 'the app registered no device for the login'
          : `device ${tokenless.join(
              ', '
            )} registered with no token, as the app does when Firebase gives it none`
    }
  )
}

function hasToken(doc: CouchDoc): boolean {
  return typeof doc.deviceToken === 'string' && doc.deviceToken !== ''
}

export interface AccessLine {
  host: string
  method: string
  uri: string
  userAgent: string
  /** What the server answered, when the line has it. */
  status?: number
  /**
   * The app signed the request. Its signature is hidden in the log, so this
   * goes by the time it signs with it (`src/util/keysServer.ts`).
   */
  isSigned?: boolean
}

/**
 * The access log's requests, from Caddy's JSON lines. Any other line is
 * skipped, as is one whose request has no string host, method or URI.
 */
export function accessLines(text: string): AccessLine[] {
  const out: AccessLine[] = []
  for (const line of text.split('\n')) {
    try {
      const { request, status } = JSON.parse(line)
      const { host, method, uri } = request ?? {}
      if (
        typeof host !== 'string' ||
        typeof method !== 'string' ||
        typeof uri !== 'string'
      ) {
        continue
      }
      out.push({
        host,
        method,
        uri,
        userAgent: userAgentOf(request),
        ...(typeof status === 'number' ? { status } : {}),
        ...(request.headers?.['X-Timestamp'] == null ? {} : { isSigned: true })
      })
    } catch {}
  }
  return out
}

/**
 * Whether a request came from Node: the harness's own, or the CLI engine's
 * (edge-core-js's node-fetch, and Node's fetch), never the app's.
 */
export function fromNode(userAgent: string): boolean {
  return /node|undici/i.test(userAgent)
}

/** A request's `User-Agent`, from a Caddy JSON line's headers, or ''. */
export function userAgentOf(request: {
  headers?: Record<string, unknown>
}): string {
  const agent = request.headers?.['User-Agent']
  if (Array.isArray(agent)) return agent.join(' ')
  return typeof agent === 'string' ? agent : ''
}

/**
 * The app's (not the harness's or the CLI's, which run in Node) requests to
 * `hostUrl` for `path`, or for any path `path` matches, the query left out. A host
 * the stack does not run answers none.
 */
export function appRequests(
  lines: AccessLine[],
  hostUrl: string | undefined,
  method: string,
  path: string | RegExp
): AccessLine[] {
  if (hostUrl == null) return []
  const host = new URL(hostUrl).hostname
  return lines.filter(line => {
    const uri = line.uri.split('?')[0]
    return (
      line.host === host &&
      line.method === method &&
      (typeof path === 'string' ? uri === path : path.test(uri)) &&
      !fromNode(line.userAgent)
    )
  })
}

/**
 * The user agents of the app on each platform: its native requests (`okhttp`,
 * `CFNetwork`) and those of the web view the core runs in. A phone's browser is
 * told from a web view by the `wv` it lacks on Android, and by the `Safari/` it
 * has on an iPhone: crawlers send phone browsers' agents too.
 */
const APP_AGENTS: Record<Platform, RegExp> = {
  android: /okhttp|; wv\)/,
  ios: /CFNetwork|\biPhone\b(?!.*\bSafari\/)/
}

/**
 * The requests of the app on one phone to the stack's login, info or sync
 * server, the ones the first checkpoint's `pointedAt` takes: whether that phone
 * reaches the stack, for a check around a cut of its network.
 *
 * - The change server is left out. The signed-in app holds a WebSocket to it,
 *   which Caddy logs only when it ends, and a phone that is cut cannot close
 *   it, so its line comes minutes late.
 * - Only an agent of the phone's platform counts. A stack's servers are on the
 *   public internet, where scanners and crawlers ask them for `/` as desktop
 *   and phone browsers.
 */
export function stackRequests(
  text: string,
  hosts: { login: string; info: string; sync: string },
  platform: Platform
): AccessLine[] {
  const names = [hosts.login, hosts.info, hosts.sync].map(
    url => new URL(url).hostname
  )
  return accessLines(text).filter(
    line =>
      names.includes(line.host) && APP_AGENTS[platform].test(line.userAgent)
  )
}

/** Whether the app asked `hostUrl` for `path`. */
export function appAsked(
  lines: AccessLine[],
  hostUrl: string | undefined,
  method: string,
  path: string | RegExp
): boolean {
  return appRequests(lines, hostUrl, method, path).length > 0
}

/**
 * Fails the app unless it asked the stack for each
 * `[name, host, method, path]`. A host the stack does not run (a stack
 * older than that server) blocks the run first: the stack is what is
 * missing, not the app's request.
 */
export function requireAsked(
  lines: AccessLine[],
  asks: Array<[string, string | undefined, string, string | RegExp]>
): void {
  const absent = asks.filter(([, host]) => host == null).map(([name]) => name)
  if (absent.length > 0) {
    throw new BlockedError(
      `This stack runs no ${absent.join(
        ' or '
      )} server; bring up a stack from this checkout`
    )
  }
  const missing = asks
    .filter(([, host, method, path]) => !appAsked(lines, host, method, path))
    .map(([name, , method, path]) => `${method} ${path} on the ${name} host`)
  if (missing.length > 0) {
    throw new CheckpointFailure(`The app never sent ${missing.join(' or ')}`)
  }
}

/**
 * The swap plugins' exchange info (`/v1/exchangeInfo/<appId>`). A plugin
 * asks for it once its own checks accept the quote request, before it asks
 * any provider, so the request proves the stack's info server whatever the
 * provider then answers (the stack's exchange info names stale thornodes,
 * so a thorchain quote fails after it). On `swapQuote`'s BTC-to-ETH quote,
 * a request for the receiving amount ("to"), thorchain, mayaprotocol and
 * swapkit ask. lifi asks only on a "from" request, such as the swap scene's
 * second search after a "to" request no plugin could route, and xrpdex only
 * on an XRP pair. rango, which would ask too, is off on a stack
 * (`stackSwapPlugins` in src/util/e2eStack.ts). The GUI's THORChain Savers stake plugins
 * ask for the same path (`v1/exchangeInfo/edge`) when a wallet's staking
 * state loads, but nothing on the swap path after Next loads it, so after
 * Next only a swap plugin asks for it.
 */
export const EXCHANGE_INFO = /^\/v1\/exchangeInfo\/[^/]+$/
