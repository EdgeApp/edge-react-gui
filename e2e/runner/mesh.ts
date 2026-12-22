// Devices across the devices target's mesh: listed and leased through the
// watched view of the client (masonOutage.ts `MasonWatch.mason`),
// matched against each role by Edge's capabilities (capabilities.ts),
// physical phones only (`kind: device`; never a simulator, an emulator or a
// cloud phone). `excludeDevices` (the settings' list plus
// `--exclude-devices`) are never candidates. A device is free only when
// Mason lists it `available`. Among the free matches, the
// device on the node with fewer active leases wins, then the lower id. A
// device another holder leases between the listing and this lease (Mason's
// `DEVICE_IN_USE`) is passed over for the next. A lease is renewed at two
// thirds of its window until it is released. The view rides out an outage;
// a renewal that fails all the same is tried again before the window ends.

import { randomUUID } from 'node:crypto'

import { masonCodeOf } from '../core/device'
import { describeNeed, matches, type Need } from './capabilities'
import type { ListedDevice } from './devices'
import { Blocked } from './errors'
import type { LeaseHandle, MasonView } from './masonOutage'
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

const byCodeUnit = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0

/**
 * Whether a lease could take the device now. Mason omits `available` when it
 * is false, so only a device it calls available is free.
 */
export const isFree = (device: ListedDevice): boolean =>
  device.ready !== false &&
  device.lease == null &&
  device.attached !== true &&
  device.busy !== true &&
  device.available === true

/**
 * A prepared phone's state as Mason lists it, read structurally: masters
 * newer than the pinned types add `since` and `recovery`.
 */
interface ListedPrep {
  state?: unknown
  step?: unknown
  reason?: unknown
  since?: unknown
  recovery?: {
    usbAttempts?: unknown
    coreDeviceReset?: { state?: unknown }
  }
}

/** The longest text one part of a reason quotes from Mason. */
const QUOTE_MAX = 60

/** Shortens text to `max` characters, ending a cut one with an ellipsis. */
export const clip = (text: string, max: number = QUOTE_MAX): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text

/** The value as text when it is a string with something in it. */
const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== ''
    ? clip(value.trim())
    : undefined

const objectOf = (value: unknown): Record<string, unknown> | undefined =>
  value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

/**
 * Why a lease could not take the device now, in a few words: undefined when
 * it is free. Each part Mason gives is said: its lease (holder and label),
 * attached, busy, its preparation (`preparing (<step>)`, or `not ready since
 * <since>: <reason>`), its USB recovery attempts and a CoreDevice reset; one
 * with none of those is `unavailable`.
 */
export function whyNotFree(device: ListedDevice): string | undefined {
  if (isFree(device)) return undefined
  const parts: string[] = []
  const { lease } = device
  if (lease != null) {
    const holder = textOf(lease.holder)
    const label = textOf(lease.label)
    parts.push(
      `leased${holder == null ? '' : ` by ${holder}`}${
        label == null ? '' : ` (${label})`
      }`
    )
  }
  if (device.attached === true) parts.push('attached')
  if (device.busy === true) parts.push('busy')
  const prep: ListedPrep | undefined = objectOf(
    (device as { prep?: unknown }).prep
  )
  const state = textOf(prep?.state)
  if (state === 'preparing') {
    const step = textOf(prep?.step)
    parts.push(step == null ? 'preparing' : `preparing (${step})`)
  } else if (state === 'failed' || device.ready === false) {
    const since = textOf(prep?.since)
    const reason = textOf(prep?.reason)
    parts.push(
      `not ready${since == null ? '' : ` since ${since}`}${
        reason == null ? '' : `: ${reason}`
      }`
    )
  }
  const recovery = objectOf(prep?.recovery)
  const usbAttempts = recovery?.usbAttempts
  if (typeof usbAttempts === 'number' && usbAttempts > 0)
    parts.push(
      `${usbAttempts} USB recovery attempt${usbAttempts === 1 ? '' : 's'}`
    )
  const reset = textOf(objectOf(recovery?.coreDeviceReset)?.state)
  if (reset != null) parts.push(`CoreDevice reset ${reset}`)
  return parts.length === 0 ? 'unavailable' : parts.join(', ')
}

/** The most devices a blocked role's message names. */
const WHY_MAX = 8

/**
 * Why each physical match of the need that is not excluded was not free in
 * the listing: `<id>: <why>`, by id, joined with `; `. Undefined when every
 * match was free, or none was listed.
 */
export function whyNoneFree(
  devices: ListedDevice[],
  need: Need,
  excluded?: Set<string>
): string | undefined {
  const lines = devices
    .filter(
      device =>
        isPhysical(device) &&
        matches(device, need) &&
        !isExcluded(device, excluded)
    )
    .map(device => ({ id: String(device.id), why: whyNotFree(device) }))
    .filter(({ why }) => why != null)
    .sort((a, b) => byCodeUnit(a.id, b.id))
    .map(({ id, why }) => `${id}: ${String(why)}`)
  if (lines.length === 0) return undefined
  const more = lines.length - WHY_MAX
  return more > 0
    ? `${lines.slice(0, WHY_MAX).join('; ')}; and ${more} more`
    : lines.join('; ')
}

/** How many devices each node has leased right now. */
export function leasesByNode(devices: ListedDevice[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const device of devices) {
    const node = nodeOf(device)
    counts.set(node, (counts.get(node) ?? 0) + (device.lease == null ? 0 : 1))
  }
  return counts
}

/**
 * The free physical devices that meet the need, best first: on the node
 * with the fewest active leases, then by id. `taken` are ids another role
 * of this run holds; `excluded` are never candidates.
 */
export function candidates(
  devices: ListedDevice[],
  need: Need,
  options: { taken?: Set<string>; excluded?: Set<string> } = {}
): ListedDevice[] {
  const { taken = new Set<string>(), excluded } = options
  const counts = leasesByNode(devices)
  return devices
    .filter(
      device =>
        isPhysical(device) &&
        isFree(device) &&
        !taken.has(device.id) &&
        !isExcluded(device, excluded) &&
        matches(device, need)
    )
    .sort((a, b) => {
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
 * and why each match in the last listing was not free.
 */
export async function procureDevice(
  mason: Pick<MasonView, 'devices' | 'lease'>,
  need: Need,
  options: LeaseOptions & {
    /** The target's name, for the message. */
    target: string
    taken?: Set<string>
    wait: WaitOptions
  }
): Promise<Held> {
  let listed: ListedDevice[] = []
  const find = async (): Promise<Held | undefined> => {
    const devices = await mason.devices()
    listed = devices
    const excludedMatches = allMatchesExcluded(devices, need, options.excluded)
    if (excludedMatches != null) {
      throw new Blocked(
        `no physical ${describeNeed(
          need
        )} that is not excluded (excluded: ${excludedMatches.join(', ')})`
      )
    }
    return await leaseFirstFree(
      mason,
      candidates(devices, need, {
        taken: options.taken,
        excluded: options.excluded
      }),
      options
    )
  }
  return await waitForDevice(
    find,
    `${describeNeed(need)} on ${options.target}`,
    {
      ...options.wait,
      say: options.say,
      why: () => whyNoneFree(listed, need, options.excluded)
    }
  )
}
