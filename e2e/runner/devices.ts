// The runner's one client of Mason's test devices, on the library's
// (`@edge.app/mason`, opened by masonClient.ts). It holds what a run has to
// remember between calls:
//
//   - the leases it took, by device: the library sends each with its
//     device's requests, and `install`, `renew` and the rest use its handle;
//   - the app file it installed on each device. Every attach names it
//     (`attachOptionsOf`) with `noAppInstall: true`, so `clearState` on a
//     physical iPhone (an uninstall and a reinstall) has the build to
//     reinstall. The library uploads the file and sends no byte the device's
//     node already holds.
//
// The library sends a read, an attach, a command, an install or a lease again
// for 3.5 s under one request id, so Mason runs it at most once. `renew`,
// `release`, `detach` and `uninstall` it sends once. A longer outage is
// masonOutage.ts's to ride out.
//
// `edgeDevice` turns the library's device into the one a spec drives
// (core/device.ts): a method for every command in mason-types' `COMMANDS`, so
// a new version of the package brings its new commands. A command's local
// input files are uploaded and its output files brought back by the library; a
// relative path is under the run's directory.
//
// Every failure of a call is the library's `MasonError`, but one of the run's
// own setup, which blocks (`outcomeOf`, masonCli.ts): a refused key, named
// with its source and the permission, a certificate that does not match the
// pin, a pin or key of no use, and a missing `mason` binary.

import { resolve as resolvePath } from 'node:path'

import type {
  CommandMethods,
  DeviceAttachOptions,
  MasonDevice as DeviceHandle
} from '@edge.app/mason'
import {
  COMMANDS,
  type DeviceInfo,
  type DeviceLease,
  type Lease as MasonLease
} from '@edge.app/mason-types/testing'

import { type EdgeDevice, engineCodeOf, masonCodeOf } from '../core/device'
import type { HandoffDevice } from '../core/harness'
import type { MasonTarget } from './mason'
import { masonError, openMason, outcomeOf } from './masonClient'

/**
 * The keys per second a physical iPhone types at. WebDriverAgent's default,
 * 60, drops keystrokes where the keyboard switches between its letter and
 * number layers ("e2e-hello-user" landed as "ee-hello-user" and
 * "e2ello-user"), and its driver does not read the field back to retype.
 */
export const IOS_TYPING_FREQUENCY = 10

/**
 * What the phone of a scenario that adds pictures, or shows a key, is attached
 * with: a shared phone's own pictures or the key may be on the screen, so a
 * failed step captures nothing, and Mason deletes the session's report, which
 * keeps its words for each failed step, at the detach. Mason takes a word it
 * does not know as `on-failure`, without an error.
 */
export const NO_CAPTURES = { artifacts: 'none', discardReports: true } as const

/**
 * A device as Mason lists it: its `DeviceInfo`, in which the runner relies
 * only on `id` (fakes and older masters leave the rest out).
 */
export type ListedDevice = Pick<DeviceInfo, 'id'> &
  Partial<Omit<DeviceInfo, 'id' | 'lease'>> & {
    lease?: Partial<DeviceLease>
  }

/** Mason's `Lease`, in which the runner relies only on `id` and `device`. */
export type Lease = Pick<MasonLease, 'id' | 'device'> & Partial<MasonLease>

/** The library's handle of one device, leased or attached. */
export type { DeviceHandle }

export interface DevicesOptions {
  /** The work target: its origin, pin and work key. */
  target: MasonTarget
  /**
   * The run's or lane's directory. Mason's home goes in it, and a command's
   * relative paths are under it unless `edgeDevice` is given another one.
   */
  runDir?: string
  env?: NodeJS.ProcessEnv
}

/** The attach options that follow from what a run installed on a device. */
export type InstalledAttach = HandoffDevice['attach']

export interface DevicesClient {
  name: string
  list: () => Promise<ListedDevice[]>
  /**
   * `requestId` names this one attempt: a caller that asks again after an
   * answer was lost sends the same one, so Mason answers the grant it already
   * made instead of DEVICE_IN_USE. Another device, or another try after a
   * refusal, takes a fresh one.
   */
  lease: (
    device: string,
    opts: { ttlSec: number; label: string; requestId?: string }
  ) => Promise<Lease>
  /** The target's live leases. */
  leases: () => Promise<Lease[]>
  renew: (leaseId: string, ttlSec?: number) => Promise<Lease>
  /** Ends a lease, held by this client or not; one already gone resolves. */
  release: (leaseId: string) => Promise<void>
  detach: (deviceId: string) => Promise<void>
  /** Uploads a local app file to the device's node and installs it. */
  install: (
    deviceId: string,
    opts: { app: string }
  ) => Promise<{ appId?: string }>
  uninstall: (deviceId: string, opts: { appId: string }) => Promise<void>
  artifact: (deviceId: string, path: string) => Promise<Buffer>
  stream: (
    deviceId: string,
    opts: { seconds: number; fps?: number }
  ) => Promise<Buffer>
  /** `noCaptures` attaches with `NO_CAPTURES`. */
  attach: (
    deviceId: string,
    opts: { platform: string; appId: string; noCaptures?: boolean }
  ) => Promise<EdgeDevice>
  /** The library's own attach, for the harness, which names every option. */
  attachDevice: (opts: DeviceAttachOptions) => Promise<DeviceHandle>
  /**
   * The device a spec drives, over one the library attached. A relative path
   * of its commands is under `dir`, the client's run directory when absent: a
   * lane's scenarios share a client, and each has a directory of its own. Only
   * the unwatched client takes `dir`: a `MasonWatch`'s leaves it out.
   */
  edgeDevice: (device: DeviceHandle, dir?: string) => EdgeDevice
  /** `noCaptures` attaches with `NO_CAPTURES`. */
  attachOptionsOf: (
    deviceId: string,
    platform: string,
    opts?: { noCaptures?: boolean }
  ) => InstalledAttach
  /** The lease this client holds on a device, if any; one Mason has answered is over is none. */
  leaseOf: (deviceId: string) => string | undefined
  /** Ends what it still holds and closes its connections. */
  close: () => Promise<void>
}

/** The calls that need only `testDevices.read`; every other needs the lease permission. */
const READS = new Set(['connect', 'list', 'leases'])

/** The permission a `DevicesClient` call needs. */
export const permissionOf = (call: string): string =>
  READS.has(call) ? 'testDevices.read' : 'testDevices.lease'

/** Reads the device's live screen for `seconds` from when it opens. */
async function readStream(
  device: DeviceHandle,
  opts: { seconds: number; fps?: number }
): Promise<Buffer> {
  const stop = new AbortController()
  const video = await device.stream({
    fps: opts.fps ?? 15,
    audio: false,
    signal: stop.signal
  })
  const timer = setTimeout(() => {
    stop.abort()
  }, opts.seconds * 1000)
  const chunks: Uint8Array[] = []
  try {
    // The library ends the body on a whole MP4 box:
    const reader = video.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks)
      chunks.push(value)
    }
  } catch (error) {
    // A stream cut off is worth what it sent; each chunk is whole boxes:
    if (chunks.length === 0) throw error
    return Buffer.concat(chunks)
  } finally {
    clearTimeout(timer)
  }
}

export function devicesClient(options: DevicesOptions): DevicesClient {
  const { target, runDir, env } = options
  const mason = openMason({
    target,
    env,
    home: runDir == null ? undefined : resolvePath(runDir, 'mason-home')
  })
  /**
   * The library's handle of each lease this client took, by device id: the
   * one it was asked for and the handle's own, since the library normalizes
   * the id it is given and the two can differ.
   */
  const held = new Map<string, DeviceHandle>()
  /** The app file installed on each device. */
  const installed = new Map<string, string>()

  /**
   * What each device was last attached with. Mason keeps the options of a
   * session it already has, so an attach that wants others detaches first. The
   * app file is one: an iPhone's clearState installs the session's own.
   */
  const attachedWith = new Map<string, string>()

  /** The leases Mason has answered are over. */
  const ended = new Set<string>()

  /**
   * Makes one call of the library's, a refusal of the key mapped once. One
   * that needs a device's lease names the device as `deviceId`, so an answer
   * that the lease is over is remembered: the library's handle keeps the
   * lease all the same. `said` is the call in a message, if not its name.
   */
  const call = async <T>(
    name: string,
    make: () => Promise<T>,
    { deviceId, said = name }: { deviceId?: string; said?: string } = {}
  ): Promise<T> => {
    try {
      return await make()
    } catch (error) {
      const lease = deviceId == null ? undefined : held.get(deviceId)?.lease
      if (lease != null && masonCodeOf(error) === 'LEASE_EXPIRED')
        ended.add(lease.id)
      throw outcomeOf(error, {
        target,
        call: `the devices target ${said}`,
        permission: permissionOf(name)
      })
    }
  }

  const connected = async (): ReturnType<typeof mason.devices> =>
    await call('connect', mason.devices)

  /** The handle of the lease this client holds on a device. */
  const handleOf = (deviceId: string): DeviceHandle => {
    const handle = held.get(deviceId)
    if (handle?.lease == null)
      throw masonError(
        'LEASE_REQUIRED',
        `this run holds no lease on ${deviceId}`
      )
    return handle
  }

  const edgeDevice = (device: DeviceHandle, dir = runDir): EdgeDevice => {
    const on = async <T>(
      name: string,
      make: () => Promise<T>,
      said?: string
    ): Promise<T> => await call(name, make, { deviceId: device.id, said })
    const command = async (
      name: string,
      value?: unknown,
      opts?: Record<string, unknown>
    ): ReturnType<EdgeDevice['command']> =>
      await on(
        'command',
        async () =>
          await device.command(name, value, {
            ...(dir == null ? {} : { cwd: resolvePath(dir) }),
            ...opts
          }),
        name
      )
    const commands = Object.fromEntries(
      Object.keys(COMMANDS).map(name => [
        name,
        async (value?: unknown, opts?: Record<string, unknown>) =>
          await command(name, value, opts)
      ])
    ) as CommandMethods
    return {
      ...commands,
      command,
      screenshot: async () =>
        await on('screenshot', async () => await device.screenshot()),
      hierarchy: async () =>
        await on('hierarchy', async () => await device.hierarchy()),
      foregroundApp: async () => {
        const state = (await on('state', async () => await device.state())) as
          | { foregroundApp?: unknown }
          | undefined
        return typeof state?.foregroundApp === 'string'
          ? state.foregroundApp
          : undefined
      },
      screenSize: async () => {
        const info = await on('info', async () => await device.platformInfo())
        return typeof info?.screenWidth === 'number' &&
          typeof info?.screenHeight === 'number'
          ? { width: info.screenWidth, height: info.screenHeight }
          : undefined
      },
      media: {
        artifact: async path =>
          await on('artifact', async () => await device.artifact(path)),
        stream: async opts =>
          await on('stream', async () => await readStream(device, opts))
      }
    }
  }

  const attachOptionsOf = (
    deviceId: string,
    platform: string,
    { noCaptures = false }: { noCaptures?: boolean } = {}
  ): InstalledAttach => {
    const appFile = installed.get(deviceId)
    return {
      ...(appFile == null ? {} : { appFile }),
      ...(platform === 'ios' ? { typingFrequency: IOS_TYPING_FREQUENCY } : {}),
      ...(noCaptures ? NO_CAPTURES : {})
    }
  }

  const detach = async (deviceId: string): Promise<void> => {
    const client = await connected()
    try {
      await call(
        'detach',
        async () => {
          await client.detach(deviceId)
        },
        { deviceId }
      )
    } catch (error) {
      // The session had already ended, so the next attach has none to detach:
      if (masonCodeOf(error) === 'DEVICE_NOT_ATTACHED')
        attachedWith.delete(deviceId)
      throw error
    }
    attachedWith.delete(deviceId)
  }

  const attachDevice = async (
    opts: DeviceAttachOptions
  ): Promise<DeviceHandle> => {
    const client = await connected()
    const { device: deviceId } = opts
    const { appFile, artifacts, alertMonitor } = opts
    const wanted = JSON.stringify({ appFile, artifacts, alertMonitor })
    if (deviceId != null) {
      const has = attachedWith.get(deviceId)
      if (has != null && has !== wanted)
        await detach(deviceId).catch((error: unknown) => {
          // The session had already ended:
          if (masonCodeOf(error) !== 'DEVICE_NOT_ATTACHED') throw error
        })
      // Before the attach, whose answer can be lost:
      attachedWith.set(deviceId, wanted)
    }
    return await call('attach', async () => await client.attach(opts), {
      deviceId
    })
  }

  return {
    // The target's name, for messages (`no free ios-phone on <name>`):
    name: new URL(target.origin).hostname,
    list: async () => {
      const client = await connected()
      return await call('list', async () => await client.devices())
    },
    lease: async (device, { ttlSec, label, requestId }) => {
      const client = await connected()
      const handle = await call(
        'lease',
        async () =>
          await client.lease({
            device,
            ttlSec,
            holder: label,
            requestId,
            attach: false
          })
      )
      held.set(device, handle)
      held.set(handle.id, handle)
      // A lease() answers a handle that holds its lease:
      return handle.lease as Lease
    },
    leases: async () => {
      const client = await connected()
      return await call('leases', async () => await client.leases())
    },
    renew: async (leaseId, ttlSec) => {
      const handle = [...held.values()].find(item => item.lease?.id === leaseId)
      const lease = await call(
        'renew',
        async () => await handle?.renew({ ttlSec })
      )
      if (lease == null)
        throw masonError('LEASE_EXPIRED', `this run holds no lease ${leaseId}`)
      return lease
    },
    release: async leaseId => {
      const client = await connected()
      const leased = [...held].filter(([, item]) => item.lease?.id === leaseId)
      // By its id, held or not: the library then forgets every handle of it.
      await call('release', async () => await client.release(leaseId))
      // The session ends with its lease:
      for (const [deviceId] of leased) attachedWith.delete(deviceId)
    },
    detach,
    install: async (deviceId, { app }) => {
      const file = resolvePath(app)
      const answer = await call(
        'install',
        async () => await handleOf(deviceId).installApp(file),
        { deviceId }
      )
      installed.set(deviceId, file)
      return answer
    },
    uninstall: async (deviceId, { appId }) => {
      await call(
        'uninstall',
        async () => {
          await handleOf(deviceId).uninstallApp(appId)
        },
        { deviceId }
      )
    },
    artifact: async (deviceId, path) =>
      await call(
        'artifact',
        async () => await handleOf(deviceId).artifact(path),
        { deviceId }
      ),
    stream: async (deviceId, opts) =>
      await call(
        'stream',
        async () => await readStream(handleOf(deviceId), opts),
        { deviceId }
      ),
    attach: async (deviceId, { platform, appId, noCaptures }) =>
      edgeDevice(
        await attachDevice({
          device: deviceId,
          platform,
          appId,
          noAppInstall: true,
          ...attachOptionsOf(deviceId, platform, { noCaptures })
        })
      ),
    attachDevice,
    edgeDevice,
    attachOptionsOf,
    leaseOf: deviceId => {
      const id = held.get(deviceId)?.lease?.id
      return id == null || ended.has(id) ? undefined : id
    },
    close: mason.close
  }
}

/** A device id no node lists, for the lease permission's check. */
export const NO_SUCH_DEVICE = 'edge-e2e-secrets-check@no-such-node'

/**
 * Checks the work key against the devices target, granting nothing: a
 * listing (testDevices.read), then a lease of a device that cannot
 * exist, which a key with testDevices.lease is refused as
 * `DEVICE_NOT_FOUND`. Answers one line per check; a refusal names the
 * permission the key lacks.
 */
export async function checkDevicesKey(
  client: Pick<DevicesClient, 'list' | 'lease' | 'release'>
): Promise<Array<{ ok: boolean; line: string }>> {
  const out: Array<{ ok: boolean; line: string }> = []
  try {
    const devices = await client.list()
    out.push({
      ok: true,
      line: `testDevices.read: ${devices.length} device(s) listed`
    })
  } catch (error) {
    out.push({
      ok: false,
      line: `testDevices.read: ${(error as Error).message}`
    })
  }
  try {
    const lease = await client.lease(NO_SUCH_DEVICE, {
      ttlSec: 60,
      label: 'edge-e2e secrets check'
    })
    // Never expected; let go of it at once:
    await client.release(lease.id)
    out.push({
      ok: false,
      line: `testDevices.lease: ${NO_SUCH_DEVICE} was granted`
    })
  } catch (error) {
    // The library gives a 404 that names no code this one too, which says
    // nothing of the key, so the code has to be the engine's own:
    out.push(
      engineCodeOf(error) === 'DEVICE_NOT_FOUND'
        ? {
            ok: true,
            line: 'testDevices.lease: present (the check leased nothing)'
          }
        : { ok: false, line: `testDevices.lease: ${(error as Error).message}` }
    )
  }
  return out
}
