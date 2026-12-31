// The runner's one way to Mason's library: the only module that opens
// `@edge.app/mason`, and the only one that names a Mason route or header (a
// scan test holds that). From the work target (mason.ts: its origin, pin and
// work key) it opens the library's client on the devices target, the
// `<origin>/api/v2/test-devices` a master serves its nodes' phones under.
//
//   - Lazy, one per run or lane. Opening is synchronous, the first call
//     connects, and a failed connect is not kept, so the next call connects
//     again: an outage masonOutage.ts rides out covers the connect too.
//   - Mason home. The library records its leases and reads its config under
//     MASON_DAEMON_HOME and MASON_CONFIG. Both point into the run's own
//     directory from the first call until `close`, so the library neither
//     reads nor writes the developer's `~/.mason` (mason.ts has read the work
//     target from it before, when the environment names none). A command with
//     no run directory has a temporary home, removed at `close`.
//   - Binary. The library runs a `mason` binary to pack a file it uploads and
//     to write its lease file. It is the one masonCli.ts resolves, checked
//     before the connect, never PATH's.
//   - Redaction. The key is remembered before the first call.
//
// `openMaster` opens the library's client of the master itself (runs, builds,
// projects, secrets, test machines, addresses, snapshots), one for each key:
// the work key and, for the testing secrets, the tester key. It needs no home
// and no binary. Every call to the master goes through its `call`, the one
// place that knows a failure is the master's: it records the status answered
// as the error's `status`, which errors.ts's `wireStatusOf` reads.
//
// `outcomeOf` is what a failed call comes to for the runner. A refused key
// blocks, and so does a call that could not be sent (`unsentOf`): the
// certificate does not match the pin, the pin is no pin, or no header can
// carry the key. Each names the key's source. Any other failure is the
// library's own error.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import {
  ENV_CA,
  Mason,
  MasonError,
  MasonMaster,
  type MasterConnectOptions
} from '@edge.app/mason'
import type { ErrorCode } from '@edge.app/mason-types/testing'

import { ownSetupFailure } from './compositions/cache'
import { Blocked, HarnessFault, sentenceOf, wireStatusOf } from './errors'
import { type MasonTarget, pinMismatchOf, TESTER_KEY, workKeyOf } from './mason'
import { masonCliBin } from './masonCli'
import { remember } from './redact'

/** The route a master serves its nodes' test devices under. */
const DEVICES_ROUTE = '/api/v2/test-devices'

export interface MasonClientOptions {
  /** The work target: its origin, pin and work key. */
  target: MasonTarget
  /** Mason's home for this run; a temporary one, removed at `close`, when not given. */
  home?: string
  /** The caller's environment, which may name a `mason` binary (MASON_CLI_BIN). */
  env?: NodeJS.ProcessEnv
}

export interface MasonClient {
  /** The library's client on the devices target, connected at the first call. */
  devices: () => Promise<Mason>
  /**
   * Closes the client for good: it first releases any lease it still holds,
   * then the process's environment is put back and a temporary home removed.
   * A later `devices` call is refused and connects nothing.
   */
  close: () => Promise<void>
}

/** Opens the library's client on the work target, sending nothing yet. */
export function openMason(options: MasonClientOptions): MasonClient {
  const { target, env = process.env } = options
  remember(target.key)
  let connecting: Promise<Mason> | undefined
  let restore: (() => void) | undefined
  let closed = false

  /** Points the library at the home and the binary, until `restore`. */
  const enter = (binary: string): void => {
    if (restore != null) return
    const temporary = options.home == null
    const home = temporary
      ? mkdtempSync(join(tmpdir(), 'edge-e2e-mason-'))
      : resolve(options.home ?? '')
    mkdirSync(home, { recursive: true, mode: 0o700 })
    const put = (values: Array<[string, string | undefined]>): void => {
      for (const [name, value] of values)
        if (value == null) Reflect.deleteProperty(process.env, name)
        else process.env[name] = value
    }
    const set: Array<[string, string | undefined]> = [
      ['MASON_DAEMON_HOME', home],
      ['MASON_CONFIG', join(home, 'config.json')],
      ['MASON_CLI_BIN', binary],
      // The library takes a CA from here when it is given none, and refuses
      // one beside a pin. The work target has no CA:
      [ENV_CA, undefined]
    ]
    const before = set.map(([name]): [string, string | undefined] => [
      name,
      process.env[name]
    ])
    put(set)
    restore = () => {
      put(before)
      if (temporary) rmSync(home, { recursive: true, force: true })
      restore = undefined
    }
  }

  const connect = async (): Promise<Mason> => {
    const binary = await masonCliBin({ env })
    enter(binary)
    return await Mason.connect({
      url: `${target.origin}${DEVICES_ROUTE}`,
      token: target.key,
      pin: target.pin,
      bin: binary
    })
  }

  return {
    devices: async () => {
      // No outage, so nothing rides it out:
      if (closed) throw new HarnessFault('the Mason client is closed')
      connecting =
        connecting ??
        connect().catch((error: unknown) => {
          connecting = undefined
          throw error
        })
      return await connecting
    },
    close: async () => {
      closed = true
      const mason = await connecting?.catch(() => undefined)
      connecting = undefined
      try {
        await mason?.close()
      } finally {
        restore?.()
      }
    }
  }
}

/** What a call was, for the message of its refusal. */
export interface MasonCall {
  target: MasonTarget
  /** The call, as people say it (`the devices target lease`, `the run list`). */
  call: string
  /** The permission the call needs. */
  permission: string
}

/** What the devices client's transport meets on a key no header can carry. */
const isBadKey = (error: MasonError): boolean =>
  (error as { cause?: { code?: unknown } }).cause?.code ===
    'ERR_INVALID_CHAR' && error.reason.includes('["Authorization"]')

/**
 * The block a call comes to before Mason has read it: a certificate that does
 * not match the pin, a pin that is no pin, or a key no header can carry.
 * `keyName` is how messages name the key the call was sent with. Undefined
 * for any other failure. It is a failure of this run's own setup, so a claim
 * never passes it to its waiters.
 */
export function unsentOf(
  error: unknown,
  target: MasonTarget,
  keyName = workKeyOf(target)
): Error | undefined {
  if (!(error instanceof MasonError)) return undefined
  const { code, reason } = error
  if (
    code === 'DAEMON_UNAVAILABLE' &&
    reason === `${target.origin}'s certificate does not match the pin`
  )
    return ownSetupFailure(new Blocked(pinMismatchOf(target)))
  // The devices client says this one in Node's words, the master's in its own:
  if (isBadKey(error))
    return ownSetupFailure(
      new Blocked(`${keyName}: it holds a character that no header can carry`)
    )
  if (code !== 'USAGE') return undefined
  if (reason.startsWith('pin: '))
    return ownSetupFailure(
      new Blocked(`the pin of ${workKeyOf(target)}: ${reason.slice(5)}`)
    )
  if (reason.startsWith('token: '))
    return ownSetupFailure(new Blocked(`${keyName}: ${reason.slice(7)}`))
  return undefined
}

/**
 * What a failed call comes to. A 401, or a 403 that is Mason's own and not an
 * engine's `FORBIDDEN`, is `Blocked`, naming the call, the key's source and
 * the permission, and so is a call that could not be sent (`unsentOf`). Each
 * is a failure of this run's own setup, so a claim never passes it to its
 * waiters. Anything else is the error itself.
 */
export function outcomeOf(error: unknown, of: MasonCall): unknown {
  const { target, call, permission } = of
  const status = wireStatusOf(error)
  if (status === 401 || status === 403) {
    const sentence = sentenceOf(error)
    return ownSetupFailure(
      new Blocked(
        `${
          new URL(target.origin).hostname
        } answered ${status} to ${call}: ${workKeyOf(
          target
        )} needs ${permission}${
          sentence === `HTTP ${status}` ? '' : ` (${sentence})`
        }`
      )
    )
  }
  return unsentOf(error, target) ?? error
}

/** A client of the master with one key. */
export interface Master {
  /** The work target: its origin, pin and work key. */
  target: MasonTarget
  /** How a message names the key its calls are sent with. */
  keyName: string
  /**
   * Makes one call. A failure the master answered is thrown with its
   * `status`; one that met no answer has none.
   */
  call: <T>(make: (client: MasonMaster) => Promise<T>) => Promise<T>
  /** Ends the client and its idle sockets. */
  close: () => void
}

export interface MasterOptions {
  /** The work target: its origin, pin and work key. */
  target: MasonTarget
  /** The key, when it is not the work key (the tester key). */
  key?: string
  /** Opens the library's client (tests shorten its waits). */
  connect?: (options: MasterConnectOptions) => MasonMaster
}

/** Whether a failure is a 2xx answer that is not JSON. */
export const isNotJson = (error: unknown): boolean =>
  error instanceof MasonError &&
  error.code === 'INTERNAL' &&
  error.reason.endsWith(': the answer is not JSON')

/**
 * Records the status the master answered on its error, and says it in the
 * message. A failure that is no answer gets none, though the library derives
 * an `httpStatus` for it too: one with a `cause`, one its caller or a stall
 * ended, and one of the connection itself, whose reason the library begins
 * with the master's origin (the pin, the handshake, a broken answer).
 *
 * The exception is the Space a build's download redirects to. The library
 * throws its failures with no `cause` and a reason that begins with the
 * Space's origin, so they get a status Mason never answered: 503 for a Space
 * that could not be reached, 500 for one that refused. Both are 500 or more,
 * which `downloadBuild` reads as no answer of the builds server's.
 */
function answered(error: unknown, origin: string): unknown {
  if (
    !(error instanceof MasonError) ||
    (error as { cause?: unknown }).cause != null ||
    error.code === 'INTERRUPTED' ||
    error.code === 'DOWNLOAD_STALLED' ||
    error.reason.startsWith(origin)
  )
    return error
  const status = error.httpStatus
  Object.assign(error, { status })
  if (!isNotJson(error))
    error.message = `Mason answered ${status}: ${sentenceOf(error)}`
  return error
}

/** Opens the library's client of the work target's master, sending nothing yet. */
export function openMaster(options: MasterOptions): Master {
  const { target, key = target.key } = options
  const connect = options.connect ?? (opts => MasonMaster.connect(opts))
  remember(key)
  let client: MasonMaster | undefined
  return {
    target,
    keyName: options.key == null ? workKeyOf(target) : TESTER_KEY,
    call: async make => {
      client =
        client ?? connect({ url: target.origin, token: key, pin: target.pin })
      try {
        return await make(client)
      } catch (error) {
        throw answered(error, target.origin)
      }
    },
    close: () => {
      client?.close()
    }
  }
}

/**
 * Downloads a build to `path`, which holds it only once it is whole: the
 * library writes `<path>.part-<uuid>` beside it, and removes that on a
 * failure. The download is broken off after `stallMs` with nothing received
 * (the library's 120 s, unless a test shortens it), and after `timeoutMs` in
 * all. A refused key or pin blocks; any other failure is a `HarnessFault`.
 * The signed URL a build in a Space is read from is in no message.
 */
export async function downloadBuild(
  master: Master,
  id: number,
  path: string,
  limits: { timeoutMs: number; stallMs?: number }
): Promise<{ bytes: number }> {
  const { timeoutMs, stallMs } = limits
  const what = `the download of build ${id}`
  const ended = new AbortController()
  const cap = setTimeout(() => {
    ended.abort()
  }, timeoutMs)
  try {
    const { bytes } = await master.call(
      async client =>
        await client.builds.download(id, path, {
          signal: ended.signal,
          stallMs
        })
    )
    return { bytes }
  } catch (error) {
    const outcome = outcomeOf(error, {
      target: master.target,
      call: what,
      permission: 'builds.read'
    })
    if (outcome instanceof Blocked) throw outcome
    if (ended.signal.aborted)
      throw new HarnessFault(
        `${what} broke off: it was not whole after ${timeoutMs / 1000} s`
      )
    // Below 500 the builds server itself answered; from there on it can be
    // the Space's failure (`answered`), so the message names neither:
    const status = wireStatusOf(error)
    throw new HarnessFault(
      status != null && status < 500
        ? `the builds server answered ${status} to ${what}: ${sentenceOf(
            error
          )}`
        : `${what} failed: ${sentenceOf(error)}`
    )
  } finally {
    clearTimeout(cap)
  }
}

/** The library's error for a call the runner itself cannot make. */
export const masonError = (code: ErrorCode, message: string): Error =>
  MasonError.of(code, message)
