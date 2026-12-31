// Riding out a Mason outage. A node restarts its device engine, or the node
// that owns a device drops its mesh link, or the way to Mason breaks: for a
// while a call answers `DAEMON_UNAVAILABLE` or `PEER_UNAVAILABLE`, a gateway
// answers a bare 502, 503 or 504, or the connection is lost. A call that is
// safe to send again (a listing, a lease, a renewal, an attach, an
// uninstall, a read, a release) is then retried after one line said, backing
// off from 2 s, doubling to 30 s, for up to five minutes; past that it fails
// as it would have at once. The run is then ending, so its later safe calls
// fail at once too, but a release or a listing of leases, which rides 30 s.
// No other error is ever retried: an unknown host, a refused certificate and
// a missing binary fail at once.
//
// A step (an install, or any Mason command, by its method or through
// `command`) is never re-sent: Mason may have run it before it went away. Its
// outage is recorded instead (`MasonWatch.escaped`), so the run is a harness
// error naming it in `result.json`'s `runner.masonOutage`. An outage that
// setup recovered from is the exception: the log keeps it, and the run's
// status does not (`MasonWatch.startScenario`).
//
// Everything that reaches a device in a run goes through one of a
// `MasonWatch`'s three: `mason` (mesh.ts and the harness), `client` (the
// setup's calls) and `edgeDevice` (the device a spec drives).

import { randomUUID } from 'node:crypto'

import type { DeviceAttachOptions } from '@edge.app/mason'

import { type EdgeDevice, masonCodeOf } from '../core/device'
import type {
  DeviceHandle,
  DevicesClient,
  Lease,
  ListedDevice
} from './devices'
import { HarnessFault, wireStatusOf } from './errors'
import { unlessAborted } from './signals'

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
 * Whether an error's words may be read for a lost connection. The library
 * keeps the failure of a call that met no answer as its error's `cause`, or,
 * for a TLS handshake that did not finish, says it under
 * `DAEMON_UNAVAILABLE`. Mason answers that code too, and its words are read
 * all the same: it means away either way. Any other code is an answer of
 * Mason's, whose words can be the app's own or a spec's: a step that looked
 * for "fetch failed" says so when it fails.
 */
const wordsTell = (error: any): boolean =>
  error.name !== 'MasonError' || error.code === 'DAEMON_UNAVAILABLE'

/**
 * Why a call failed on the network: the lost connection's code, from the
 * error or its `cause` (where the library keeps it), or `ETIMEDOUT` for the
 * library's own time limit. Undefined for any other error, a call its caller
 * ended (`INTERRUPTED`) and an answer of Mason's, whatever its words are,
 * among them. The exception is an answer of `DAEMON_UNAVAILABLE` whose words
 * are a lost connection's (`wordsTell`), so a code here does not prove that
 * the call met no answer.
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
    if (!wordsTell(at)) continue
    const message = String(at.message ?? '')
    if (TIME_LIMIT.test(message)) return 'ETIMEDOUT'
    if (/socket hang up|fetch failed/.test(message)) return 'ECONNRESET'
  }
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
 * Whether an attach that cleans up after a scenario is worth another try: an
 * outage, or any other failure to reach Mason. The library gives each of those
 * `DAEMON_UNAVAILABLE`, a host that does not resolve for a moment among them,
 * which `outageOf` leaves out since minutes of waiting do not mend it.
 */
export const mayAttachAgain = (error: unknown): boolean =>
  outageOf(error) != null || masonCodeOf(error) === 'DAEMON_UNAVAILABLE'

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

/** How long a release or a listing of leases rides out an outage once another call has given up. */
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
  /** Ends the ride when aborted: nothing is sent again, and its reason is thrown. */
  signal?: AbortSignal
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
    delays = BACKOFF_MS,
    signal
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
          )}); retrying for up to ${spanOf(limitMs)}`
        )
      const wait = Math.min(
        delays[Math.min(attempt, delays.length - 1)],
        limitMs - waited
      )
      await unlessAborted(signal, async () => {
        await sleep(wait)
      })
      waited += wait
    }
  }
}

/**
 * The client's calls that are safe to send again: reads, and taking or
 * letting go of what was asked for. An `uninstall` carries no request id, so
 * Mason may run it twice. That is safe only because its one caller,
 * apps.ts's `installBuild`, passes over the answer for an app already gone.
 */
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
  attach: (opts?: DeviceAttachOptions) => Promise<DeviceHandle>
  release: (leaseId: string) => Promise<void>
  leases: () => Promise<Lease[]>
  devices: () => Promise<ListedDevice[]>
  detach: (deviceId: string) => Promise<void>
}

export interface MasonOutage {
  code: string
  call: string
  during: string
}

/** The client's members that make no call, and the two calls the watch wraps by hand. */
type Unwrapped =
  | 'name'
  | 'edgeDevice'
  | 'attachOptionsOf'
  | 'leaseOf'
  | 'close'
  | 'lease'
  | 'attachDevice'

/**
 * The client's calls the watch wraps as they are (`attach` gets more after).
 * The type names every other member, so a call added to `DevicesClient` does
 * not compile until it is placed here or in `Unwrapped`.
 */
const WATCHED: Record<Exclude<keyof DevicesClient, Unwrapped>, true> = {
  list: true,
  leases: true,
  renew: true,
  release: true,
  detach: true,
  install: true,
  uninstall: true,
  artifact: true,
  stream: true,
  attach: true
}

/**
 * A run's watch on its devices client: `client`, `mason` and every device
 * attached through them ride out an outage on the calls safe to send again.
 * It records `escaped`, the first outage that reached the caller: one that
 * outlasted the limit, or one on a step, which is never re-sent.
 */
export class MasonWatch {
  /**
   * What the run is doing. A call's outage is recorded with what the run was
   * doing when the call began (`runner.masonOutage.during`).
   */
  during = 'setup'
  /** Whether the scenario has started, so that setup is over. */
  private started = false
  escaped?: MasonOutage & {
    message: string
    resent: boolean
    /** The limit the call rode out before it gave up. */
    limitMs: number
  }

  /**
   * Set once a lane's scenario has ended, and by `takeOver`: the devices the
   * scenario was given then refuse every call, so code a stray error left
   * running cannot drive the phone the lane's next scenario is on. The
   * runner's own calls, through `client`, go on.
   */
  ended = false
  /** The scenario's device calls that were sent and have not answered. */
  private readonly inFlight = new Set<Promise<unknown>>()

  /**
   * A devices call met a block: a refused key (401 or 403), a certificate
   * that does not match the pin, a pin or key of no use, or no `mason`
   * binary. The run is blocked.
   */
  refused?: string
  /**
   * Once a call has ridden out the whole limit, the next fail at once, and a
   * release or a listing of leases rides RELEASE_RIDE_MS: the run is ending.
   * A setup that recovered did not end it, so `startScenario` clears this.
   */
  private gaveUp = false
  readonly client: DevicesClient
  readonly mason: MasonView
  private readonly options: RideOptions
  private readonly raw: DevicesClient

  constructor(client: DevicesClient, options: RideOptions) {
    this.options = options
    this.raw = client
    const watched: DevicesClient = { ...client }
    for (const name of Object.keys(WATCHED) as Array<keyof typeof WATCHED>) {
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
        let letGo = false
        return {
          id: lease.device,
          lease,
          // Asked before each send, so a renewal still waiting out an outage
          // when the lease is let go sends nothing more:
          renew: async opts =>
            await this.call(
              'renew',
              async () => {
                if (letGo) throw new Error(`the lease ${lease.id} was let go`)
                return await client.renew(lease.id, opts.ttlSec)
              },
              'the devices target renew'
            ),
          release: async () => {
            letGo = true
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
  readonly edgeDevice = (device: DeviceHandle): EdgeDevice =>
    this.device(device.id, this.raw.edgeDevice(device), true)

  /**
   * Takes the phones from the scenario, whatever its code still does: every
   * later call of its devices is refused, a retry of one that rides an outage
   * too. `idle` resolves once those in flight have ended, for as long as its
   * caller cares to wait. `client` is the one underneath, which rides no
   * outage, so its caller learns at once that Mason is away.
   */
  readonly takeOver = (): { client: DevicesClient; idle: Promise<void> } => {
    this.ended = true
    const idle = Promise.allSettled([...this.inFlight]).then(() => {})
    return { client: this.raw, idle }
  }

  /**
   * The device, its calls watched as the client's are and labelled with its
   * id. `command` is labelled with the command it names. `isScenarios` marks
   * the one a scenario was given, which `ended` stops.
   */
  device(
    deviceId: string,
    device: EdgeDevice,
    isScenarios = false
  ): EdgeDevice {
    /** Calls through the watch. Each send, a retry too, asks whether it still may. */
    const watched = async <T>(
      name: string,
      send: () => Promise<T>,
      said: string
    ): Promise<T> => {
      const label = `${deviceId} ${said}`
      if (!isScenarios) return await this.call(name, send, label)
      return await this.call(
        name,
        async () => {
          if (this.ended)
            throw new HarnessFault(
              `${label}: the scenario that sent it has ended`
            )
          const sent = send()
          this.inFlight.add(sent)
          try {
            return await sent
          } finally {
            this.inFlight.delete(sent)
          }
        },
        label
      )
    }
    const out: any = { ...device }
    for (const [name, value] of Object.entries(device)) {
      if (typeof value !== 'function') continue
      const fn = value as (...args: unknown[]) => Promise<unknown>
      out[name] = async (...args: unknown[]) =>
        await watched(
          name,
          async () => await fn(...args),
          name === 'command' ? String(args[0]) : name
        )
    }
    out.media = {
      artifact: async (path: string) =>
        await watched(
          'artifact',
          async () => await device.media.artifact(path),
          'artifact'
        ),
      stream: async (opts: { seconds: number; fps?: number }) =>
        await watched(
          'stream',
          async () => await device.media.stream(opts),
          'stream'
        )
    }
    return out
  }

  /**
   * Setup is over and the scenario starts. Setup throws on what it cannot
   * recover from, so an outage it met and got here after was recovered from:
   * it is said, then forgotten with the giving up that came of it, and the
   * scenario's calls ride an outage in full. A setup call still in flight
   * (a lease's renewal) records nothing when it fails later. A block
   * (`refused`) is no outage, and stays.
   */
  startScenario(): void {
    if (this.escaped != null) this.sayRecovered(this.escaped)
    this.escaped = undefined
    this.gaveUp = false
    this.started = true
    this.during = 'scenario'
  }

  private sayRecovered(outage: MasonOutage): void {
    this.options.say?.(
      `Mason was away (${outage.code}) during ${outage.call} in setup (${outage.during}), which recovered: it does not decide the run`
    )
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
    // What the run was doing when the call began, since it can outlive that:
    const { during, started } = this
    const resent = release || (SAFE_CALLS.has(name) && !this.gaveUp)
    const limitMs =
      release && this.gaveUp
        ? Math.min(RELEASE_RIDE_MS, this.options.limitMs ?? OUTAGE_MS)
        : this.options.limitMs
    try {
      return resent
        ? await rideOut(send, {
            ...this.options,
            limitMs,
            what: label,
            // The run's cleanup still rides, to let its leases go:
            signal: release ? undefined : this.options.signal
          })
        : await send()
    } catch (error) {
      if ((error as Error | undefined)?.name === 'Blocked' && !release)
        this.refused = this.refused ?? (error as Error).message
      const code = outageOf(error)
      if (code != null && started !== this.started) {
        // A setup call that outlived setup:
        this.sayRecovered({ code, call: label, during })
      } else if (code != null) {
        if (resent) this.gaveUp = true
        this.escaped = this.escaped ?? {
          code,
          call: label,
          during,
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
