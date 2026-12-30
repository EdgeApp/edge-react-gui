// Devices across the devices target's mesh: listed and leased through the
// watched view of the client (masonOutage.ts `MasonWatch.mason`),
// matched against each role by Edge's capabilities (capabilities.ts),
// physical phones only (`kind: device`; never a simulator, an emulator or a
// cloud phone). `excludeDevices` (the settings' list plus
// `--exclude-devices`) are never candidates, and nor is a phone whose model
// models.json does not name, which could only block its run. Among the free
// matches, the device on the node with fewer active leases wins, then the
// lower id. A
// device another holder leases between the listing and this lease (Mason's
// `DEVICE_IN_USE`) is passed over for the next. A lease is renewed at two
// thirds of its window until it is released. The view rides out an outage;
// a renewal that fails all the same is tried again before the window ends.

import { randomUUID } from 'node:crypto'

import { masonCodeOf } from '../core/device'
import { describeNeed, matches, type Need } from './capabilities'
import type { ListedDevice } from './devices'
import { Blocked } from './errors'
import { modelNameOf } from './goldens'
import type { LeaseHandle, MasonView } from './masonOutage'
import { unlessAborted } from './signals'
import { waitForDevice, type WaitOptions } from './wait'

/** A device a person holds in their hand: never a simulator, an emulator or a cloud phone. */
export const isPhysical = (device: ListedDevice): boolean =>
  device.kind === 'device' && device.location !== 'cloud'

/** The node a mesh device is on. */
export const nodeOf = (device: ListedDevice): string =>
  device.hub ??
  (String(device.id).includes('@')
    ? String(device.id).split('@').slice(-1)[0]
    : 'local')

/** The device ids the settings' `excludeDevices` and `--exclude-devices` name, as one set. */
export function excludedSet(
  ...lists: Array<string[] | undefined>
): Set<string> {
  return new Set(lists.flatMap(list => list ?? []).map(String))
}

/** Whether the set names the device, by its mesh id or by its node's own id qualified with the node. */
export const isExcluded = (
  device: ListedDevice,
  excluded: Set<string> | undefined
): boolean =>
  excluded != null &&
  excluded.size > 0 &&
  (excluded.has(String(device.id)) ||
    (device.localId != null &&
      excluded.has(`${device.localId}@${nodeOf(device)}`)))

/**
 * The physical devices that meet the need, held or free, when every one of
 * them is excluded: their ids. Undefined when one is not excluded, or when
 * none matches at all.
 */
export function allMatchesExcluded(
  devices: ListedDevice[],
  need: Need,
  excluded: Set<string> | undefined
): string[] | undefined {
  if (excluded == null || excluded.size === 0) return undefined
  const matching = devices.filter(
    device => isPhysical(device) && matches(device, need)
  )
  if (
    matching.length === 0 ||
    matching.some(device => !isExcluded(device, excluded))
  )
    return undefined
  return [...new Set(matching.map(device => String(device.id)))].sort()
}

/** Whether a lease could take the device now. */
export const isFree = (device: ListedDevice): boolean =>
  device.ready !== false &&
  device.lease == null &&
  device.attached !== true &&
  device.busy !== true &&
  device.available !== false

/** How many devices each node has leased right now. */
export function leasesByNode(devices: ListedDevice[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const device of devices) {
    const node = nodeOf(device)
    counts.set(node, (counts.get(node) ?? 0) + (device.lease == null ? 0 : 1))
  }
  return counts
}

const byCodeUnit = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0

interface CandidateOptions {
  /** The ids another role of this run holds. */
  taken?: Set<string>
  /** The devices that are never candidates. */
  excluded?: Set<string>
}

/**
 * The physical devices that meet the need, held or free, in two: those a run
 * may take, and those it never does, because models.json does not name their
 * model. Every choice of a phone goes by this one rule.
 */
export function splitMatches(
  devices: ListedDevice[],
  need: Need,
  options: CandidateOptions = {}
): { usable: ListedDevice[]; unnamed: ListedDevice[] } {
  const { taken = new Set<string>(), excluded } = options
  const matching = devices.filter(
    device =>
      isPhysical(device) &&
      !taken.has(device.id) &&
      !isExcluded(device, excluded) &&
      matches(device, need)
  )
  const isNamed = (device: ListedDevice): boolean =>
    modelNameOf(device.model) != null
  return {
    usable: matching.filter(isNamed),
    unnamed: matching.filter(device => !isNamed(device))
  }
}

/**
 * The free physical devices that meet the need and that a run may take
 * (splitMatches), best first: on the node with the fewest active leases,
 * then by id.
 */
export function candidates(
  devices: ListedDevice[],
  need: Need,
  options: CandidateOptions = {}
): ListedDevice[] {
  return leastLoaded(
    splitMatches(devices, need, options).usable.filter(isFree),
    devices
  )
}

/** The devices, those on the node with the fewest active leases first, then by id. */
function leastLoaded(
  some: ListedDevice[],
  devices: ListedDevice[]
): ListedDevice[] {
  const counts = leasesByNode(devices)
  return [...some].sort((a, b) => {
    const load = (counts.get(nodeOf(a)) ?? 0) - (counts.get(nodeOf(b)) ?? 0)
    return load !== 0 ? load : byCodeUnit(String(a.id), String(b.id))
  })
}

export interface Timers {
  setTimeout: (fn: () => void, ms: number) => any
  clearTimeout: (timer: any) => void
  /** The time, in ms (`Date.now`, unless a test keeps its own). */
  now?: () => number
}

/** Whether Mason says the lease is over, which no renewal mends. */
const leaseEnded = (error: unknown): boolean =>
  masonCodeOf(error) === 'LEASE_EXPIRED'

/** When a lease is renewed, in twelfths of its window: the first try, then those after a failure. */
const FIRST_TWELFTH = 8
const RETRY_TWELFTHS = [9, 10, 11]

/**
 * Renews the handle's lease at two thirds of its window, until stopped. The
 * handle's `renew` is the watched one, so an outage is ridden out inside the
 * window. Use never extends a lease, so a renewal that fails is said and
 * tried again at the next twelfth of the window, the last one a twelfth
 * before it ends. One renewal is sent at a time: the next is timed once it
 * has settled.
 *
 * Mason counts a window from when it took the call, and an answer can come
 * minutes later, after an outage. So each window is counted from when its
 * call was begun: the lease's from `begun`, and a renewal's from its own
 * start. A first try that is due by then is sent at once.
 */
export function renewEvery(
  handle: Pick<LeaseHandle, 'renew'>,
  ttlSec: number,
  timers: Timers = globalThis,
  say: (line: string) => void = () => undefined,
  begun?: number
): { stop: () => void } {
  const now = timers.now ?? Date.now
  const twelfthMs = (ttlSec * 1000) / 12
  let windowStart = 0
  let stopped = false
  let timer: any

  const tryAt = (at: number): void => {
    timer = timers.setTimeout(() => {
      attempt().catch(() => undefined)
    }, Math.max(0, Math.ceil(at - now())))
    timer?.unref?.()
  }

  /** Starts a window, and times its first try. */
  const open = (from: number): void => {
    windowStart = from
    tryAt(from + FIRST_TWELFTH * twelfthMs)
  }

  /** Times the next try after a failure; false when none is left. */
  const retry = (): boolean => {
    const at = RETRY_TWELFTHS.map(
      count => windowStart + count * twelfthMs
    ).find(due => due > now())
    if (at == null) return false
    tryAt(at)
    return true
  }

  const attempt = async (): Promise<void> => {
    const from = now()
    try {
      await handle.renew({ ttlSec })
      if (stopped) return
      open(from)
    } catch (error) {
      if (stopped) return
      const next = leaseEnded(error)
        ? 'it has ended'
        : retry()
        ? 'trying again before it ends'
        : 'no tries left before it ends'
      say(
        `renewing the lease failed (${
          error instanceof Error ? error.message : String(error)
        }); ${next}`
      )
    }
  }

  open(begun ?? now())
  return {
    stop: () => {
      stopped = true
      timers.clearTimeout(timer)
    }
  }
}

/** A device this run leased, kept renewed until `release`. */
export interface Held {
  handle: LeaseHandle
  device: ListedDevice
  release: () => Promise<void>
}

export interface LeaseOptions {
  ttlSec: number
  /** The lease's holder text, which Mason keeps as its label. */
  holder: string
  timers?: Timers
  say?: (line: string) => void
  role?: string
  excluded?: Set<string>
  /**
   * Once aborted, no lease is asked for: the call ends with its reason. A
   * request already sent is waited for, and answers what it got.
   */
  signal?: AbortSignal
}

/** Takes a lease on the device (no attach) and keeps it renewed. */
export async function leaseDevice(
  mason: Pick<MasonView, 'lease'>,
  device: ListedDevice,
  options: LeaseOptions & { requestId?: string }
): Promise<Held> {
  const { ttlSec, holder, requestId, timers, say } = options
  const begun = (timers?.now ?? Date.now)()
  const handle = await mason.lease({
    device: device.id,
    ttlSec,
    holder,
    requestId
  })
  const renewal = renewEvery(handle, ttlSec, timers, say, begun)
  return {
    handle,
    device,
    release: async () => {
      renewal.stop()
      await handle.release()
    }
  }
}

/** Whether a lease failed because another holder took the device first. */
export const leasedElsewhere = (error: unknown): boolean =>
  masonCodeOf(error) === 'DEVICE_IN_USE'

/**
 * Leases the first of `devices` (best first) Mason still gives. One another
 * holder leased since the listing is passed over, said, for the next; any
 * other failure is thrown. One `excluded` names is never leased. Answers
 * undefined when another holder took every one. Each device is a new attempt,
 * so each takes a request id of its own.
 */
export async function leaseFirstFree(
  mason: Pick<MasonView, 'lease'>,
  devices: ListedDevice[],
  options: LeaseOptions
): Promise<Held | undefined> {
  const say = options.say ?? (() => undefined)
  for (const device of devices) {
    if (isExcluded(device, options.excluded)) continue
    options.signal?.throwIfAborted()
    try {
      return await leaseDevice(mason, device, {
        ...options,
        requestId: randomUUID()
      })
    } catch (error) {
      if (!leasedElsewhere(error)) throw error
      say(
        `${options.role ?? 'device'}: ${
          device.id
        } was leased by another holder after the listing (DEVICE_IN_USE); trying the next free match`
      )
    }
  }
  return undefined
}

/**
 * A role's device: lists the target, blocks at once when every match is
 * excluded (naming them), else leases the best free match, waiting up to
 * `wait.minutes` for one; then blocks with `no free <class> on <target>`,
 * and the phones it passed over, with why: their models (splitMatches), or,
 * for a run that shapes its phones' networks, that Mason lists them as ones
 * it cannot shape. One it lists as shapeable may still not be, which the
 * run's proof finds out (network.ts).
 */
export async function procureDevice(
  mason: Pick<MasonView, 'devices' | 'lease'>,
  need: Need,
  options: LeaseOptions & {
    /** The target's name, for the message. */
    target: string
    taken?: Set<string>
    /** The run shapes the phone's network. */
    shapesNetwork?: boolean
    wait: WaitOptions
  }
): Promise<Held> {
  const {
    taken,
    excluded,
    shapesNetwork = false,
    say = () => undefined
  } = options
  /** Why each phone was passed over, by id: said once, though each listing has it again. */
  const passedOver = new Map<string, string>()
  const find = async (): Promise<Held | undefined> => {
    const devices = await unlessAborted(
      options.signal,
      async () => await mason.devices()
    )
    const excludedMatches = allMatchesExcluded(devices, need, options.excluded)
    if (excludedMatches != null) {
      throw new Blocked(
        `no physical ${describeNeed(
          need
        )} that is not excluded (excluded: ${excludedMatches.join(', ')})`
      )
    }
    const passOver = (id: string, reason: string): void => {
      if (passedOver.has(id)) return
      const why = `${id}, ${reason}`
      passedOver.set(id, why)
      say(`${options.role ?? 'device'}: passing over ${why}`)
    }
    const { usable, unnamed } = splitMatches(devices, need, { taken, excluded })
    for (const { id, model } of unnamed)
      passOver(
        id,
        model == null
          ? 'which reports no model'
          : `whose model ${model} e2e/runner/models.json does not name`
      )
    const isFit = ({ trafficShaping }: ListedDevice): boolean =>
      !shapesNetwork || trafficShaping === true
    for (const device of usable) {
      if (isFit(device)) continue
      const { trafficShapingReason: reason } = device
      passOver(
        device.id,
        `whose network Mason cannot shape${
          reason == null ? '' : ` (${reason})`
        }`
      )
    }
    return await leaseFirstFree(
      mason,
      candidates(devices, need, { taken, excluded }).filter(isFit),
      options
    )
  }
  return await waitForDevice(
    find,
    `${describeNeed(need)} on ${options.target}`,
    {
      ...options.wait,
      blockNote: () =>
        passedOver.size === 0
          ? ''
          : `; passed over ${[...passedOver.values()].join('; ')}`,
      say: options.say,
      signal: options.signal
    }
  )
}

/**
 * Whether the device is one of the mesh's plain browsers. Those with a GPU are
 * few, and kept for the work that needs one.
 */
const isPlainBrowser = (device: ListedDevice): boolean =>
  device.platform === 'web' &&
  device.kind === 'browser' &&
  device.features?.includes('gpu') !== true

/**
 * The browser's pre-check, before any build, stack or lease: a target that
 * lists no plain browser, or only excluded ones, blocks now. One that is only
 * busy does not: procurement waits for it.
 */
export function checkBrowserListed(
  listing: ListedDevice[],
  excluded: Set<string>,
  target: string
): void {
  const browsers = listing.filter(isPlainBrowser)
  if (browsers.length === 0) throw new Blocked(`no browser on ${target}`)
  if (browsers.every(device => isExcluded(device, excluded)))
    throw new Blocked(
      `no browser that is not excluded on ${target} (excluded: ${browsers
        .map(({ id }) => id)
        .sort(byCodeUnit)
        .join(', ')})`
    )
}

/**
 * A shared browser for a scenario with `browser: true`: the best free plain
 * one, waited for as a phone is, then `no free browser on <target>`.
 */
export async function procureBrowser(
  mason: Pick<MasonView, 'devices' | 'lease'>,
  options: LeaseOptions & { target: string; wait: WaitOptions }
): Promise<Held> {
  const { excluded, say, signal, target } = options
  const find = async (): Promise<Held | undefined> => {
    const devices = await unlessAborted(
      signal,
      async () => await mason.devices()
    )
    const free = devices.filter(
      device =>
        isPlainBrowser(device) &&
        isFree(device) &&
        !isExcluded(device, excluded)
    )
    return await leaseFirstFree(mason, leastLoaded(free, devices), {
      role: 'browser',
      ...options
    })
  }
  return await waitForDevice(find, `browser on ${target}`, {
    ...options.wait,
    say,
    signal
  })
}
