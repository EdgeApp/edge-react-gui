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
// `release` and `uninstall` it sends once. A longer outage is
// masonOutage.ts's to ride out.
//
// `edgeDevice` turns the library's device into the one a spec drives
// (core/device.ts): a method for every command in mason-types' `COMMANDS`, so
// a new version of the package brings its new commands. A command's local
// input files are uploaded and its output files brought back by the library; a
// relative path is under the run's directory.
//
// Every failure is the library's `MasonError`, but a refused key, which
// blocks naming the key's source and the permission (`outcomeOf`).

import { resolve as resolvePath } from 'node:path'

import type {
  CommandMethods,
  DeviceAttachOptions,
  MasonDevice as LibraryDevice
} from '@edge.app/mason'
import {
  COMMANDS,
  type DeviceInfo,
  type DeviceLease,
  type Lease as MasonLease
} from '@edge.app/mason-types/testing'

import type { EdgeDevice } from '../core/device'
import type { HandoffDevice } from '../core/harness'
import { wireStatusOf } from './errors'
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
 * A device as Mason lists it: its `DeviceInfo`, in which the runner relies
 * only on `id` (fakes and older masters leave the rest out).
 */
export type MasonDevice = Pick<DeviceInfo, 'id'> &
  Partial<Omit<DeviceInfo, 'id' | 'lease'>> & {
    lease?: Partial<DeviceLease>
  }

/** Mason's `Lease`, in which the runner relies only on `id` and `device`. */
export type Lease = Pick<MasonLease, 'id' | 'device'> & Partial<MasonLease>

/** The library's device handle, as an attach answers it. */
export type AttachedDevice = LibraryDevice

export interface DevicesOptions {
  /** The work target: its origin, pin and work key. */
  target: MasonTarget
  /** The run's directory: Mason's home goes in it, and a command's relative paths are under it. */
  runDir?: string
  env?: NodeJS.ProcessEnv
}

/** The attach options that follow from what a run installed on a device. */
export type InstalledAttach = HandoffDevice['attach']

export interface DevicesClient {
  name: string
  list: () => Promise<MasonDevice[]>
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
  attach: (
    deviceId: string,
    opts: { platform: string; appId: string }
  ) => Promise<EdgeDevice>
  /** The library's own attach, for the harness, which names every option. */
  attachDevice: (opts: DeviceAttachOptions) => Promise<AttachedDevice>
  /** The device a spec drives, over one the library attached. */
  edgeDevice: (device: AttachedDevice) => EdgeDevice
  attachOptionsOf: (deviceId: string, platform: string) => InstalledAttach
  /** The lease this client holds on a device, if any. */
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
  device: AttachedDevice,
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
  /** The library's handle of each lease this client took, by device id. */
  const held = new Map<string, AttachedDevice>()
  /** The app file installed on each device. */
  const installed = new Map<string, string>()

  /** Makes one call of the library's, a refusal of the key mapped once. */
  const call = async <T>(
    name: string,
    make: () => Promise<T>,
    said = name
  ): Promise<T> => {
    try {
      return await make()
    } catch (error) {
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
  const handleOf = (deviceId: string): AttachedDevice => {
    const handle = held.get(deviceId)
    if (handle?.lease == null)
      throw masonError(
        'LEASE_REQUIRED',
        `this run holds no lease on ${deviceId}`
      )
    return handle
  }

  const edgeDevice = (device: AttachedDevice): EdgeDevice => {
    const command = async (
      name: string,
      value?: unknown,
      opts?: Record<string, unknown>
    ): ReturnType<EdgeDevice['command']> =>
      await call(
        'command',
        async () =>
          await device.command(name, value, {
            ...(runDir == null ? {} : { cwd: resolvePath(runDir) }),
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
        await call('screenshot', async () => await device.screenshot()),
      hierarchy: async () =>
        await call('hierarchy', async () => await device.hierarchy()),
      foregroundApp: async () => {
        const state = (await call(
          'state',
          async () => await device.state()
        )) as { foregroundApp?: unknown } | undefined
        return typeof state?.foregroundApp === 'string'
          ? state.foregroundApp
          : undefined
      },
      screenSize: async () => {
        const info = await call('info', async () => await device.platformInfo())
        return typeof info?.screenWidth === 'number' &&
          typeof info?.screenHeight === 'number'
          ? { width: info.screenWidth, height: info.screenHeight }
          : undefined
      },
      media: {
        artifact: async path =>
          await call('artifact', async () => await device.artifact(path)),
        stream: async opts =>
          await call('stream', async () => await readStream(device, opts))
      }
    }
  }

  const attachOptionsOf = (
    deviceId: string,
    platform: string
  ): InstalledAttach => {
    const appFile = installed.get(deviceId)
    return {
      ...(appFile == null ? {} : { appFile }),
      ...(platform === 'ios' ? { typingFrequency: IOS_TYPING_FREQUENCY } : {})
    }
  }

  const attachDevice = async (
    opts: DeviceAttachOptions
  ): Promise<AttachedDevice> => {
    const client = await connected()
    return await call('attach', async () => await client.attach(opts))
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
      // By its id, held or not: the library then forgets every handle of it.
      await call('release', async () => await client.release(leaseId))
    },
    detach: async deviceId => {
      const client = await connected()
      await call('detach', async () => {
        await client.detach(deviceId)
      })
    },
    install: async (deviceId, { app }) => {
      const file = resolvePath(app)
      const answer = await call(
        'install',
        async () => await handleOf(deviceId).installApp(file)
      )
      installed.set(deviceId, file)
      return answer
    },
    uninstall: async (deviceId, { appId }) => {
      await call('uninstall', async () => {
        await handleOf(deviceId).uninstallApp(appId)
      })
    },
    artifact: async (deviceId, path) =>
      await call(
        'artifact',
        async () => await handleOf(deviceId).artifact(path)
      ),
    stream: async (deviceId, opts) =>
      await call(
        'stream',
        async () => await readStream(handleOf(deviceId), opts)
      ),
    attach: async (deviceId, { platform, appId }) =>
      edgeDevice(
        await attachDevice({
          device: deviceId,
          platform,
          appId,
          noAppInstall: true,
          ...attachOptionsOf(deviceId, platform)
        })
      ),
    attachDevice,
    edgeDevice,
    attachOptionsOf,
    leaseOf: deviceId => held.get(deviceId)?.lease?.id,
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
    // nothing of the key:
    const { code } = error as { code?: unknown }
    out.push(
      code === 'DEVICE_NOT_FOUND' && wireStatusOf(error) == null
        ? {
            ok: true,
            line: 'testDevices.lease: present (the check leased nothing)'
          }
        : { ok: false, line: `testDevices.lease: ${(error as Error).message}` }
    )
  }
  return out
}
