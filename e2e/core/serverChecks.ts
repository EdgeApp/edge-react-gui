import { CheckpointFailure } from './result'

/**
 * What a scenario checks on its stack's servers: a read polled until the
 * stack answers it, and the app's requests in Caddy's access log
 * (`control.serverLog('caddy', since)`). A check that finds the app wrong
 * throws `CheckpointFailure`, the app's failure (exit 1); a stack or control
 * error comes through as it is, a harness error.
 */

export interface PollOptions {
  /** The reads, two seconds apart by default, for up to a minute. */
  tries?: number
  intervalMs?: number
  /** Why the last read did not answer, for the timeout's message. */
  why?: () => string
  sleep?: (ms: number) => Promise<void>
}

/**
 * Calls `read` until it answers, `tries` times `intervalMs` apart. Running
 * out is the app's failure, naming `what` and, with `why`, the last read's
 * reason. Any error `read` throws comes through unchanged.
 */
export async function poll<T>(
  what: string,
  read: () => Promise<T | undefined>,
  opts: PollOptions = {}
): Promise<T> {
  const {
    tries = 30,
    intervalMs = 2000,
    why,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = opts
  for (let i = 0; i < tries; ++i) {
    if (i > 0) await sleep(intervalMs)
    const found = await read()
    if (found !== undefined) return found
  }
  const reason = why?.() ?? ''
  throw new CheckpointFailure(
    `No ${what} within ${(intervalMs * tries) / 1000} s${
      reason === '' ? '' : `: ${reason}`
    }`
  )
}

export interface AccessLine {
  host: string
  method: string
  uri: string
  userAgent: string
}

/** The access log's requests, from Caddy's JSON lines; any other line is skipped. */
export function accessLines(text: string): AccessLine[] {
  const out: AccessLine[] = []
  for (const line of text.split('\n')) {
    try {
      const { request } = JSON.parse(line)
      const agent = request.headers?.['User-Agent'] ?? []
      out.push({
        host: request.host,
        method: request.method,
        uri: request.uri,
        userAgent: Array.isArray(agent) ? agent.join(' ') : String(agent)
      })
    } catch {}
  }
  return out
}

/**
 * The app's (not the harness's, which runs in Node) requests to `hostUrl`
 * for `path`, or for any path `path` matches, the query left out. A host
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
      !/node|undici/i.test(line.userAgent)
    )
  })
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
 * `[name, host, method, path]`.
 */
export function requireAsked(
  lines: AccessLine[],
  asks: Array<[string, string | undefined, string, string | RegExp]>
): void {
  const missing = asks
    .filter(([, host, method, path]) => !appAsked(lines, host, method, path))
    .map(([name, , method, path]) => `${method} ${path} on the ${name} host`)
  if (missing.length > 0) {
    throw new CheckpointFailure(`The app never sent ${missing.join(' or ')}`)
  }
}

/**
 * The swap plugins' exchange info: lifi, rango, xrpdex, thorchain,
 * mayaprotocol and swapkit each ask for it (`/v1/exchangeInfo/<appId>`) as
 * their first quote starts, before any provider is asked, so the request
 * proves the stack's info server whatever the provider then answers (the
 * stack's exchange info names stale thornodes, so a thorchain quote fails
 * after it). The GUI's THORChain Savers stake plugins ask for the same path
 * (`v1/exchangeInfo/edge`) when a wallet's staking state loads, but nothing
 * on the swap path after Next loads it, so after Next only a swap plugin
 * asks for it.
 */
export const EXCHANGE_INFO = /^\/v1\/exchangeInfo\/[^/]+$/
