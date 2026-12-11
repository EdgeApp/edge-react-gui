// Devices across the devices target's mesh: listed through devices.ts,
// matched against each role by Edge's capabilities (capabilities.ts),
// physical phones only (`kind: device`; never a simulator, an emulator or a
// cloud phone). `excludeDevices` (the settings' list plus
// `--exclude-devices`) are never candidates. Among the free matches, the
// device on the node with fewer active leases wins, then the lower id. A
// device another holder leases between the listing and this lease (Mason's
// `DEVICE_IN_USE`) is passed over for the next. A lease is renewed at two
// thirds of its window until it is released.

import { describeNeed, matches, type Need } from './capabilities'
import type { DevicesClient, Lease, MasonDevice } from './devices'
import { Blocked } from './errors'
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
  setTimeout?: (fn: () => void, ms: number) => any
  clearTimeout?: (timer: any) => void
}

/** Renewal tries after the first, each a twelfth of the window apart: all before it ends. */
export const RENEW_RETRIES = 3

/**
 * Renews a lease at two thirds of its window, until stopped. A failed
 * renewal is said and tried again a twelfth of the window later, up to
 * three more times, so the last try still lands before the lease ends.
 */
export function renewEvery(
  renew: () => Promise<unknown>,
  ttlSec: number,
  timers: Timers = globalThis,
  say: (line: string) => void = () => undefined
): { stop: () => void; everyMs: number; retryMs: number } {
  const everyMs = Math.max(1, Math.floor((ttlSec * 1000 * 2) / 3))
  const retryMs = Math.max(1, Math.floor((ttlSec * 1000) / 12))
  const setTimer = timers.setTimeout ?? globalThis.setTimeout
  const clearTimer = timers.clearTimeout ?? globalThis.clearTimeout
  let stopped = false
  let retry: any
  const attempt = (left: number): void => {
    renew().catch((error: unknown) => {
      if (stopped) return
      const message = error instanceof Error ? error.message : String(error)
      if (left === 0) {
        say(
          `renewing the lease failed (${message}); no tries left before it ends`
        )
        return
      }
      say(
        `renewing the lease failed (${message}); trying again in ${Math.round(
          retryMs / 1000
        )} s`
      )
      retry = setTimer(() => {
        attempt(left - 1)
      }, retryMs)
      retry?.unref?.()
    })
  }
  const timer = timers.setInterval(() => {
    attempt(RENEW_RETRIES)
  }, everyMs)
  timer?.unref?.()
  return {
    stop: () => {
      stopped = true
      timers.clearInterval(timer)
      if (retry != null) clearTimer(retry)
    },
    everyMs,
    retryMs
  }
}

/** A device this run leased, kept renewed until `release`. */
export interface Held {
  device: MasonDevice
  lease: Lease
  release: () => Promise<void>
}

export interface LeaseOptions {
  ttlSec: number
  label: string
  timers?: Timers
  say?: (line: string) => void
  role?: string
  excluded?: Set<string>
}

/** Takes a lease on the device (no attach) and keeps it renewed. */
export async function leaseDevice(
  client: Pick<DevicesClient, 'lease' | 'renew' | 'release'>,
  device: MasonDevice,
  options: LeaseOptions
): Promise<Held> {
  const lease = await client.lease(device.id, {
    ttlSec: options.ttlSec,
    label: options.label
  })
  const renewal = renewEvery(
    async () => await client.renew(lease.id, options.ttlSec),
    options.ttlSec,
    options.timers,
    options.say
  )
  return {
    device,
    lease,
    release: async () => {
      renewal.stop()
      await client.release(lease.id)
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
 * undefined when another holder took every one.
 */
export async function leaseFirstFree(
  client: Pick<DevicesClient, 'lease' | 'renew' | 'release'>,
  devices: MasonDevice[],
  options: LeaseOptions
): Promise<Held | undefined> {
  const say = options.say ?? (() => undefined)
  for (const device of devices) {
    if (isExcluded(device, options.excluded)) continue
    try {
      return await leaseDevice(client, device, options)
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
  client: Pick<DevicesClient, 'name' | 'list' | 'lease' | 'renew' | 'release'>,
  need: Need,
  options: LeaseOptions & { taken?: Set<string>; wait: WaitOptions }
): Promise<Held> {
  const find = async (): Promise<Held | undefined> => {
    const devices = await client.list()
    const excludedMatches = allMatchesExcluded(devices, need, options.excluded)
    if (excludedMatches != null) {
      throw new Blocked(
        `no physical ${describeNeed(
          need
        )} that is not excluded (excluded: ${excludedMatches.join(', ')})`
      )
    }
    return await leaseFirstFree(
      client,
      candidates(devices, need, {
        taken: options.taken,
        excluded: options.excluded
      }),
      options
    )
  }
  return await waitForDevice(find, `${describeNeed(need)} on ${client.name}`, {
    ...options.wait,
    say: options.say
  })
}
