// Riding out a Mason outage. A node
// restarts its device engine, or the node that owns a device drops its mesh
// link: for a while a call answers `DAEMON_UNAVAILABLE`, `PEER_UNAVAILABLE`
// or HTTP 503. A call that is safe to send again (a listing, a lease, an
// attach, a read, a release) is then retried after one line said, backing
// off from 2 s, doubling to 30 s, for up to five minutes; past that it fails
// as it would have at once. No other error is ever retried.
//
// A step (an install, or any Mason command, by its method or through
// `command`) is never re-sent: Mason may have run it before it went away. Its
// outage is recorded instead (`MasonWatch.escaped`), so the run is a harness
// error naming it in `result.json`'s `runner.masonOutage`.

import { randomUUID } from 'node:crypto'

import type { EdgeDevice } from '../core/device'
import type { DevicesClient } from './devices'
import { HarnessFault, wireStatusOf } from './errors'

export const OUTAGE_MS = 5 * 60 * 1000

/** The waits between tries: 2 s, doubling, at most 30 s. */
export const BACKOFF_MS = [2_000, 4_000, 8_000, 16_000, 30_000]

export const OUTAGE_CODES = new Set(['DAEMON_UNAVAILABLE', 'PEER_UNAVAILABLE'])

/**
 * The outage an error stands for: its code, or `HTTP 503` for a 503 that
 * names no code of its own (a node's "the device engine is restarting"),
 * which the library gives the code DAEMON_UNAVAILABLE.
 * A 503 with another code (CAPTURE_UNAVAILABLE) is no outage.
 */
export function outageOf(error: unknown): string | undefined {
  const { code } = (error ?? {}) as { code?: unknown }
  if (
    wireStatusOf(error) === 503 &&
    (code == null || code === 'DAEMON_UNAVAILABLE')
  )
    return 'HTTP 503'
  if (typeof code === 'string' && OUTAGE_CODES.has(code)) return code
  return undefined
}

/** A limit as people say it: `30 s`, or `5 min`. */
export const spanOf = (ms: number): string =>
  ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`

/** How long a release rides out an outage once another call has given up. */
export const RELEASE_RIDE_MS = 30_000

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export interface RideOptions {
  what?: string
  say?: (line: string) => void
  sleep: (ms: number) => Promise<void>
  clock?: () => number
  limitMs?: number
  delays?: number[]
}

/**
 * Runs `once`; while it rejects with an outage, says one line and runs it
 * again after the next backoff, until `limitMs` has gone by (by `clock`, or
 * by the waits slept, whichever is further). Then the last outage error is
 * thrown. Any other error is thrown at once.
 */
export async function rideOut<T>(
  once: () => Promise<T>,
  options: RideOptions
): Promise<T> {
  const {
    what = 'a Mason call',
    say = () => undefined,
    sleep,
    clock = Date.now,
    limitMs = OUTAGE_MS,
    delays = BACKOFF_MS
  } = options
  let started: number | undefined
  let waited = 0
  for (let attempt = 0; ; attempt++) {
    try {
      return await once()
    } catch (error) {
      const code = outageOf(error)
      if (code == null) throw error
      started = started ?? clock()
      if (Math.max(clock() - started, waited) >= limitMs) throw error
      if (attempt === 0)
        say(
          `${what}: Mason is away (${code}: ${messageOf(
            error
          )}); retrying for up to ${Math.round(limitMs / 60_000)} min`
        )
      const wait = Math.min(
        delays[Math.min(attempt, delays.length - 1)],
        limitMs - waited
      )
      await sleep(wait)
      waited += wait
    }
  }
}

/** The client's calls that are safe to send again: reads, and taking or letting go of what was asked for. */
export const SAFE_CALLS = new Set([
  'list',
  'leases',
  'lease',
  'renew',
  'release',
  'attach',
  'detach',
  'upload',
  'artifact',
  'screenshot',
  'screenSize',
  'hierarchy',
  'foregroundApp'
])

/** What a call on a phone answers once its lease has ended or been released. */
const LEASE_LOST_CODES = new Set(['LEASE_REQUIRED', 'LEASE_EXPIRED'])

export interface MasonOutage {
  code: string
  call: string
  during: string
}

/**
 * A run's watch on its devices client: `client` (and every device it
 * attaches) rides out an outage on the calls safe to send again, and
 * records `escaped`, the first outage that reached the caller: one that
 * outlasted the limit, or one on a step, which is never re-sent.
 */
export class MasonWatch {
  /** What the run is doing, for `runner.masonOutage.during`. */
  during = 'setup'
  escaped?: MasonOutage & {
    message: string
    resent: boolean
    /** The limit the call rode out before it gave up. */
    limitMs: number
  }

  /**
   * Set once a lane's scenario has ended: its devices then refuse every call,
   * so code a stray error left running cannot drive the phone the lane's next
   * scenario is on.
   */
  ended = false

  /** A call answered that its lease is gone, so no later one can work on that phone. */
  leaseLost = false

  /** The devices target refused the key (401 or 403): the run is blocked. */
  refused?: string
  /** Once a call has ridden out the whole limit, the next fail at once: the run is ending. */
  private gaveUp = false
  readonly client: DevicesClient
  private readonly options: RideOptions

  constructor(client: DevicesClient, options: RideOptions) {
    this.options = options
    const wrapped: any = { ...client }
    for (const [name, value] of Object.entries(client)) {
      if (typeof value !== 'function') continue
      const fn = value as (...args: unknown[]) => Promise<unknown>
      wrapped[name] = async (...args: unknown[]) =>
        await this.call(
          name,
          async () => await fn(...args),
          `the devices target ${name}`
        )
    }
    if (typeof client.leaseOf === 'function') wrapped.leaseOf = client.leaseOf
    // One request id per logical lease, kept through every retry, so a grant
    // whose answer was lost to the outage is answered again, not refused:
    const lease = client.lease
    wrapped.lease = async (
      device: string,
      opts: { ttlSec: number; label: string; requestId?: string }
    ) => {
      const sent = { ...opts, requestId: opts.requestId ?? randomUUID() }
      return await this.call(
        'lease',
        async () => await lease(device, sent),
        'the devices target lease'
      )
    }
    const attach = wrapped.attach as DevicesClient['attach']
    wrapped.attach = async (
      deviceId: string,
      opts: { platform: string; appId: string }
    ) => this.device(deviceId, await attach(deviceId, opts))
    this.client = wrapped
  }

  /**
   * The device, its calls watched as the client's are and labelled with its
   * id. `command` is labelled with the command it names.
   */
  device(deviceId: string, device: EdgeDevice): EdgeDevice {
    const live = (label: string): string => {
      if (this.ended)
        throw new HarnessFault(`${label}: the scenario that sent it has ended`)
      return label
    }
    const out: any = { ...device }
    for (const [name, value] of Object.entries(device)) {
      if (typeof value !== 'function') continue
      const fn = value as (...args: unknown[]) => Promise<unknown>
      out[name] = async (...args: unknown[]) =>
        await this.call(
          name,
          async () => await fn(...args),
          live(`${deviceId} ${name === 'command' ? String(args[0]) : name}`)
        )
    }
    out.media = {
      artifact: async (path: string) =>
        await this.call(
          'artifact',
          async () => await device.media.artifact(path),
          live(`${deviceId} artifact`)
        ),
      stream: async (opts: { seconds: number; fps?: number }) =>
        await this.call(
          'stream',
          async () => await device.media.stream(opts),
          live(`${deviceId} stream`)
        )
    }
    return out
  }

  async call<T>(
    name: string,
    send: () => Promise<T>,
    label: string
  ): Promise<T> {
    // A release (and the end's listing of leases) always rides, on a short
    // limit once another call gave up, so the run's leases are let go even
    // at its end:
    const release = name === 'release' || name === 'leases'
    const resent = release || (SAFE_CALLS.has(name) && !this.gaveUp)
    const limitMs =
      release && this.gaveUp
        ? Math.min(RELEASE_RIDE_MS, this.options.limitMs ?? OUTAGE_MS)
        : this.options.limitMs
    try {
      return resent
        ? await rideOut(send, { ...this.options, limitMs, what: label })
        : await send()
    } catch (error) {
      if (
        (error as Error | undefined)?.name === 'Blocked' &&
        !release &&
        name !== 'leases'
      )
        this.refused = this.refused ?? (error as Error).message
      if (LEASE_LOST_CODES.has(String((error as { code?: unknown })?.code)))
        this.leaseLost = true
      const code = outageOf(error)
      if (code != null) {
        if (resent && !release) this.gaveUp = true
        this.escaped = this.escaped ?? {
          code,
          call: label,
          during: this.during,
          message: messageOf(error),
          resent,
          limitMs: limitMs ?? OUTAGE_MS
        }
      }
      throw error
    }
  }

  /** The outage that reached the run, for `runner.masonOutage`. */
  outage(): MasonOutage | undefined {
    if (this.escaped == null) return undefined
    const { code, call, during } = this.escaped
    return { code, call, during }
  }

  /** Why the run stopped, naming the outage that reached it. */
  reason(original?: string): string | undefined {
    const escaped = this.escaped
    if (escaped == null) return original
    const how = escaped.resent
      ? `still away after ${spanOf(escaped.limitMs)}`
      : 'away mid-step, which is not sent again'
    return `Mason was away (${escaped.code}) during ${escaped.call}, ${how}: ${
      escaped.message
    }${
      original == null || original === escaped.message
        ? ''
        : `; the scenario: ${original}`
    }`
  }
}
