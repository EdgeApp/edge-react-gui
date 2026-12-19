// Riding out a Mason outage. A node restarts its device engine, or the node
// that owns a device drops its mesh link, or the way to Mason breaks: for a
// while a call answers `DAEMON_UNAVAILABLE` or `PEER_UNAVAILABLE`, a gateway
// answers a bare 502, 503 or 504, or the connection is lost. A call that is
// safe to send again (a listing, a lease, a renewal, an attach, an
// uninstall, a read, a release) is then retried after one line said, backing
// off from 2 s, doubling to 30 s, for up to five minutes; past that it fails
// as it would have at once. No other error is ever retried: an unknown host,
// a refused certificate and a missing binary fail at once.
//
// A step (an install, or any Mason command, by its method or through
// `command`) is never re-sent: Mason may have run it before it went away. Its
// outage is recorded instead (`MasonWatch.escaped`), so the run is a harness
// error naming it in `result.json`'s `runner.masonOutage`.
//
// Everything that reaches a device in a run goes through one of a
// `MasonWatch`'s three: `mason` (mesh.ts and the harness), `client` (the
// setup's calls) and `edgeDevice` (the device a spec drives).

import { randomUUID } from 'node:crypto'

import type { DeviceAttachOptions } from '@edge.app/mason'

import type { EdgeDevice } from '../core/device'
import type {
  AttachedDevice,
  DevicesClient,
  Lease,
  MasonDevice
} from './devices'
import { wireStatusOf } from './errors'

export const OUTAGE_MS = 5 * 60 * 1000

/** The waits between tries: 2 s, doubling, at most 30 s. */
export const BACKOFF_MS = [2_000, 4_000, 8_000, 16_000, 30_000]

export const OUTAGE_CODES = new Set(['DAEMON_UNAVAILABLE', 'PEER_UNAVAILABLE'])

/** The network failures of a connection that broke or never came. */
const NETWORK_CODES = new Set([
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

/** The library's messages for its own time limit, which has no code. */
const TIME_LIMIT =
  /\bno (?:response|free connection) within \d+ms|did not finish the TLS handshake within \d+ms/

/**
 * Why a call failed on the network: the lost connection's code, from the
 * error or its `cause` (where the library keeps it), or `ETIMEDOUT` for the
 * library's own time limit. Undefined for any other error, a call its caller
 * ended (`INTERRUPTED`) among them.
 */
export function networkCode(error: unknown): string | undefined {
  if ((error as { code?: unknown } | undefined)?.code === 'INTERRUPTED')
    return undefined
  for (
    let at: any = error, depth = 0;
    at != null && depth < 4;
    at = at.cause, depth++
  ) {
    if (typeof at.code === 'string' && NETWORK_CODES.has(at.code))
      return at.code
    if (TIME_LIMIT.test(String(at.message ?? ''))) return 'ETIMEDOUT'
  }
  const message = String((error as Error | undefined)?.message ?? '')
  if (/socket hang up|fetch failed/.test(message)) return 'ECONNRESET'
  return undefined
}

/** The code the library gives a bare answer of each status that means away. */
const AWAY_STATUSES: Record<number, string> = {
  502: 'DEVICE_ERROR',
  503: 'DAEMON_UNAVAILABLE',
  504: 'INTERNAL'
}

/**
 * The outage an error stands for: `HTTP <status>` for a 502, 503 or 504 that
 * names no code of its own (a gateway's, or a node's "the device engine is
 * restarting"), a lost connection's code (networkCode), or the code
 * `DAEMON_UNAVAILABLE` or `PEER_UNAVAILABLE` that Mason itself answered.
 * A 503 with another code (CAPTURE_UNAVAILABLE) is no outage, nor is a host
 * that does not resolve, nor any other failure with a `cause`, such as a
 * refused certificate: waiting does not mend those.
 */
export function outageOf(error: unknown): string | undefined {
  const { code, cause } = (error ?? {}) as { code?: unknown; cause?: unknown }
  const status = wireStatusOf(error)
  if (
    status != null &&
    status in AWAY_STATUSES &&
    (code == null || code === AWAY_STATUSES[status])
  )
    return `HTTP ${status}`
  const lost = networkCode(error)
  if (lost != null) return lost === 'ENOTFOUND' ? undefined : lost
  if (typeof code === 'string' && OUTAGE_CODES.has(code) && cause == null)
    return code
  return undefined
}

/**
 * Why a call to the master may be asked again: `HTTP <status>` for a 502, 503
 * or 504, or the code of a connection that was lost or never made. An unknown
 * host is ridden here, as it is not for a device. Any other answer, a refused
 * certificate and a call its caller ended are none.
 */
export function masterAwayOf(error: unknown): string | undefined {
  const status = wireStatusOf(error)
  if (status == null) return networkCode(error)
  return status in AWAY_STATUSES ? `HTTP ${status}` : undefined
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
  'uninstall',
  'artifact',
  'screenshot',
  'screenSize',
  'hierarchy',
  'foregroundApp'
])

/** A lease taken through the watch: its renewal and release are watched too. */
export interface LeaseHandle {
  /** The device's id. */
  id: string
  lease: Lease
  renew: (opts: { ttlSec: number }) => Promise<Lease>
  release: () => Promise<void>
}

/**
 * The watched view of the connected client, for code that leases (mesh.ts)
 * or attaches (the harness). It has no transport and holds no lease of its
 * own: each call goes to the run's `DevicesClient`.
 */
export interface MasonView {
  lease: (opts: {
    device: string
    ttlSec: number
    holder: string
    requestId?: string
  }) => Promise<LeaseHandle>
  attach: (opts?: DeviceAttachOptions) => Promise<AttachedDevice>
  release: (leaseId: string) => Promise<void>
  leases: () => Promise<Lease[]>
  devices: () => Promise<MasonDevice[]>
  detach: (deviceId: string) => Promise<void>
}

export interface MasonOutage {
  code: string
  call: string
  during: string
}

/** The client's calls the watch wraps as they are; `lease` and the attaches get more. */
const WATCHED = [
  'list',
  'leases',
  'renew',
  'release',
  'detach',
  'install',
  'uninstall',
  'artifact',
  'stream',
  'attach'
] as const

/**
 * A run's watch on its devices client: `client`, `mason` and every device
 * attached through them ride out an outage on the calls safe to send again.
 * It records `escaped`, the first outage that reached the caller: one that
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

  /** The devices target refused the key (401 or 403): the run is blocked. */
  refused?: string
  /** Once a call has ridden out the whole limit, the next fail at once: the run is ending. */
  private gaveUp = false
  readonly client: DevicesClient
  readonly mason: MasonView
  private readonly options: RideOptions
  private readonly raw: DevicesClient

  constructor(client: DevicesClient, options: RideOptions) {
    this.options = options
    this.raw = client
    const watched: DevicesClient = { ...client }
    for (const name of WATCHED) {
      const fn = client[name] as (...args: unknown[]) => Promise<unknown>
      Object.assign(watched, {
        [name]: async (...args: unknown[]) =>
          await this.call(
            name,
            async () => await fn(...args),
            `the devices target ${name}`
          )
      })
    }
    // One request id per logical lease, kept through every retry, so a grant
    // whose answer was lost to the outage is answered again, not refused:
    watched.lease = async (device, opts) => {
      const sent = { ...opts, requestId: opts.requestId ?? randomUUID() }
      try {
        return await this.call(
          'lease',
          async () => await client.lease(device, sent),
          'the devices target lease'
        )
      } catch (error) {
        // A grant found again and then not read stays held, and the library
        // names it. It is ended before anything else is leased:
        const granted = (error as { details?: { lease?: unknown } } | undefined)
          ?.details?.lease
        if (typeof granted === 'string')
          await watched.release(granted).catch((releaseError: unknown) => {
            options.say?.(
              `could not release ${device} (lease ${granted}): ${messageOf(
                releaseError
              )}`
            )
          })
        throw error
      }
    }
    watched.attachDevice = async opts =>
      await this.call(
        'attach',
        async () => await client.attachDevice(opts),
        'the devices target attach'
      )
    const attach = watched.attach
    watched.attach = async (deviceId, opts) =>
      this.device(deviceId, await attach(deviceId, opts))
    watched.edgeDevice = device => this.edgeDevice(device)
    this.client = watched

    this.mason = {
      lease: async ({ device, ttlSec, holder, requestId }) => {
        const lease = await watched.lease(device, {
          ttlSec,
          label: holder,
          requestId
        })
        return {
          id: lease.device,
          lease,
          renew: async opts => await watched.renew(lease.id, opts.ttlSec),
          release: async () => {
            await watched.release(lease.id)
          }
        }
      },
      attach: async (opts = {}) => await watched.attachDevice(opts),
      release: async leaseId => {
        await watched.release(leaseId)
      },
      leases: async () => await watched.leases(),
      devices: async () => await watched.list(),
      detach: async deviceId => {
        await watched.detach(deviceId)
      }
    }
  }

  /** The device a spec drives, over one attached through the view, its calls watched. */
  readonly edgeDevice = (device: AttachedDevice): EdgeDevice =>
    this.device(device.id, this.raw.edgeDevice(device))

  /**
   * The device, its calls watched as the client's are and labelled with its
   * id. `command` is labelled with the command it names.
   */
  device(deviceId: string, device: EdgeDevice): EdgeDevice {
    const out: any = { ...device }
    for (const [name, value] of Object.entries(device)) {
      if (typeof value !== 'function') continue
      const fn = value as (...args: unknown[]) => Promise<unknown>
      out[name] = async (...args: unknown[]) =>
        await this.call(
          name,
          async () => await fn(...args),
          `${deviceId} ${name === 'command' ? String(args[0]) : name}`
        )
    }
    out.media = {
      artifact: async (path: string) =>
        await this.call(
          'artifact',
          async () => await device.media.artifact(path),
          `${deviceId} artifact`
        ),
      stream: async (opts: { seconds: number; fps?: number }) =>
        await this.call(
          'stream',
          async () => await device.media.stream(opts),
          `${deviceId} stream`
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
