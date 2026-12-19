// Devices across the devices target's mesh: listed and leased through the
// watched view of the client (masonOutage.ts `MasonWatch.mason`),
// matched against each role by Edge's capabilities (capabilities.ts),
// physical phones only (`kind: device`; never a simulator, an emulator or a
// cloud phone). `excludeDevices` (the settings' list plus
// `--exclude-devices`) are never candidates. Among the free matches, the
// device on the node with fewer active leases wins, then the lower id. A
// device another holder leases between the listing and this lease (Mason's
// `DEVICE_IN_USE`) is passed over for the next. A lease is renewed at two
// thirds of its window until it is released. The view rides out an outage,
// so nothing here sends a call again.

import { randomUUID } from 'node:crypto'

import { describeNeed, matches, type Need } from './capabilities'
import type { MasonDevice } from './devices'
import { Blocked } from './errors'
import type { LeaseHandle, MasonView } from './masonOutage'
import { waitForDevice, type WaitOptions } from './wait'

/** A device a person holds in their hand: never a simulator, an emulator or a cloud phone. */
export const isPhysical = (device: MasonDevice): boolean =>
  device.kind === 'device' && device.location !== 'cloud'

/** The node a mesh device is on. */
export const nodeOf = (device: MasonDevice): string =>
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
  device: MasonDevice,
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
  devices: MasonDevice[],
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
export const isFree = (device: MasonDevice): boolean =>
  device.ready !== false &&
  device.lease == null &&
  device.attached !== true &&
  device.busy !== true &&
  device.available !== false

/** How many devices each node has leased right now. */
export function leasesByNode(devices: MasonDevice[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const device of devices) {
    const node = nodeOf(device)
    counts.set(node, (counts.get(node) ?? 0) + (device.lease == null ? 0 : 1))
  }
  return counts
}

const byCodeUnit = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0

/**
 * The free physical devices that meet the need, best first: on the node
 * with the fewest active leases, then by id. `taken` are ids another role
 * of this run holds; `excluded` are never candidates.
 */
export function candidates(
  devices: MasonDevice[],
  need: Need,
  options: { taken?: Set<string>; excluded?: Set<string> } = {}
): MasonDevice[] {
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
  setInterval: (fn: () => void, ms: number) => any
  clearInterval: (timer: any) => void
}

/**
 * Renews the handle's lease at two thirds of its window, until stopped. The
 * handle's `renew` is the watched one, so an outage is ridden out inside the
 * window. A renewal that fails is said and left to the next tick.
 */
export function renewEvery(
  handle: Pick<LeaseHandle, 'renew'>,
  ttlSec: number,
  timers: Timers = globalThis,
  say: (line: string) => void = () => undefined
): { stop: () => void } {
  let stopped = false
  const timer = timers.setInterval(() => {
    handle.renew({ ttlSec }).catch((error: unknown) => {
      if (stopped) return
      say(
        `renewing the lease failed (${
          error instanceof Error ? error.message : String(error)
        })`
      )
    })
  }, Math.max(1, Math.floor((ttlSec * 1000 * 2) / 3)))
  timer?.unref?.()
  return {
    stop: () => {
      stopped = true
      timers.clearInterval(timer)
    }
  }
}

/** A device this run leased, kept renewed until `release`. */
export interface Held {
  handle: LeaseHandle
  device: MasonDevice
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
  device: MasonDevice,
  options: LeaseOptions & { requestId?: string }
): Promise<Held> {
  const { ttlSec, holder, requestId } = options
  const handle = await mason.lease({
    device: device.id,
    ttlSec,
    holder,
    requestId
  })
  const renewal = renewEvery(handle, ttlSec, options.timers, options.say)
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
  (error as { code?: string } | undefined)?.code === 'DEVICE_IN_USE'

/**
 * Leases the first of `devices` (best first) Mason still gives. One another
 * holder leased since the listing is passed over, said, for the next; any
 * other failure is thrown. One `excluded` names is never leased. Answers
 * undefined when another holder took every one. Each device is a new attempt,
 * so each takes a request id of its own.
 */
export async function leaseFirstFree(
  mason: Pick<MasonView, 'lease'>,
  devices: MasonDevice[],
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
 * `wait.minutes` for one; then blocks with `no free <class> on <target>`.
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
  const find = async (): Promise<Held | undefined> => {
    const devices = await mason.devices()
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
      say: options.say
    }
  )
}
