// The runner's one client of Mason's test devices: the devices target's
// `/api/v2/test-devices/<path>`, which is the device engine's `/v1/<path>`
// with its bodies, error codes and headers unchanged (Mason docs/api.md
// section 18, engine/docs/daemon/rest.md). No other runner module names
// those routes or their `X-Maestro-` headers; a scan test holds that.
//
// It rides build/mason.ts's pinned transport to the work target (mason.ts),
// with the work key as the bearer (remembered for redaction the moment it is
// read):
//
//   - every request for a device carries the lease this client took on it
//     (`X-Maestro-Lease`);
//   - every command, install and lease carries an `X-Maestro-Request-Id`,
//     fresh per call. A transport retry of the same call (a reset or refused
//     connection, `PEER_UNAVAILABLE`, a gateway's 502 or 504 that is not the
//     engine's own `DEVICE_ERROR`) reuses it, up to 3 retries after 0.5, 1
//     and 2 s, so Mason runs the call at most once. A deliberate second
//     attempt is a new call, with a new id;
//   - an error answer becomes the library's `MasonError` carrying Mason's
//     `error.code`, read from `X-Maestro-Error-Code` when the answer has no
//     body, and a failed step's `result`. A 401 or a node's own 403 blocks,
//     naming the work key's source and the permission.
//
// `attach` answers an `EdgeDevice` (core/device.ts) with a method for every
// command in mason-types' `COMMANDS`, so a new version of the package brings
// its new commands. A command's local input files are uploaded and sent as
// blob refs. Every attach sends the blob this client installed on that device
// as `appFile`, with `noAppInstall: true`, so `clearState` on a physical
// iPhone (an uninstall and a reinstall) has the build to reinstall.
//
// Its shapes are Mason's, from `@edge.app/mason-types/testing`, and the
// library builds a command's value and its errors. Its HTTP stays
// the runner's own: `@edge.app/mason`'s `Mason.connect` reaches a target too,
// but its transport is not exported, so the tests' fake could not stand in
// for it, and the request-id rule, the refusals, redaction and the outage
// ride above all go through the runner's own transport.

import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { basename, resolve as resolvePath } from 'node:path'

import {
  buildValue,
  type CallOptions as CommandCallOptions,
  type CommandMethods,
  EXIT_CODES as ENGINE_CODES,
  MasonError
} from '@edge.app/mason'
import {
  COMMANDS,
  type CommandSpec,
  type DeviceInfo,
  type DeviceLease,
  type ErrorCode,
  type FileMark,
  type Lease as MasonLease,
  type StepResult
} from '@edge.app/mason-types/testing'

import type { EdgeDevice } from '../core/device'
import {
  httpsTransport,
  type MasonHttpResponse,
  type MasonTransport
} from './compositions/build/mason'
import { Blocked, wireStatusOf } from './errors'
import { type MasonTarget, pinMismatchOf, workKeyOf } from './mason'
import { remember } from './redact'

export const DEVICES_PREFIX = '/api/v2/test-devices'
const LEASE_HEADER = 'X-Maestro-Lease'
const REQUEST_ID_HEADER = 'X-Maestro-Request-Id'
const ERROR_CODE_HEADER = 'x-maestro-error-code'

/**
 * The keys per second a physical iPhone types at. WebDriverAgent's default,
 * 60, drops keystrokes where the keyboard switches between its letter and
 * number layers ("e2e-hello-user" landed as "ee-hello-user" and
 * "e2ello-user"), and its driver does not read the field back to retype.
 */
export const IOS_TYPING_FREQUENCY = 10

/**
 * A device as `GET devices` lists it: Mason's `DeviceInfo`, in which the
 * runner relies only on `id` (fakes and older masters leave the rest out).
 */
export type MasonDevice = Pick<DeviceInfo, 'id'> &
  Partial<Omit<DeviceInfo, 'id' | 'lease'>> & {
    lease?: Partial<DeviceLease>
  }

/** Mason's `Lease`, in which the runner relies only on `id` and `device`. */
export type Lease = Pick<MasonLease, 'id' | 'device'> & Partial<MasonLease>

export interface DevicesOptions {
  /** The work target: its origin, pin and work key. */
  target: MasonTarget
  transport?: MasonTransport
  sleep?: (ms: number) => Promise<void>
  newId?: () => string
  /** The waits before each transport retry of one call. */
  retryMs?: number[]
}

export interface DevicesClient {
  name: string
  list: () => Promise<MasonDevice[]>
  /**
   * `requestId` names the logical lease: a caller that asks again after an
   * outage sends the same one, so Mason answers the grant it already made
   * instead of DEVICE_IN_USE.
   */
  lease: (
    device: string,
    opts: { ttlSec: number; label: string; requestId?: string }
  ) => Promise<Lease>
  /** The target's live leases (`GET leases`). */
  leases: () => Promise<Lease[]>
  renew: (leaseId: string, ttlSec?: number) => Promise<Lease>
  release: (leaseId: string) => Promise<void>
  detach: (deviceId: string) => Promise<void>
  /** Uploads a file to the device's node; answers its `blob:` ref. */
  upload: (deviceId: string, file: string) => Promise<string>
  install: (
    deviceId: string,
    opts: { app: string }
  ) => Promise<{ appId?: string }>
  /** Uninstalls an app (`DELETE …/apps/{appId}`). */
  uninstall: (
    deviceId: string,
    opts: { appId: string; platform: string }
  ) => Promise<void>
  artifact: (deviceId: string, path: string) => Promise<Buffer>
  stream: (
    deviceId: string,
    opts: { seconds: number; fps?: number }
  ) => Promise<Buffer>
  attach: (
    deviceId: string,
    opts: { platform: string; appId: string }
  ) => Promise<EdgeDevice>
  /** The lease this client holds on a device, if any. */
  leaseOf: (deviceId: string) => string | undefined
}

/** The harness's attach client (`Live.mason`). */
export interface MasonClient {
  attach: (
    deviceId: string,
    opts: { platform: 'ios' | 'android'; appId: string }
  ) => Promise<EdgeDevice>
}

/** A path segment, keeping the `@` of a mesh id readable. */
const segment = (text: string): string =>
  encodeURIComponent(text).replace(/%40/g, '@')

const headerOf = (
  answer: MasonHttpResponse,
  name: string
): string | undefined => {
  const value = answer.headers[name] ?? answer.headers[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : value
}

const jsonOf = (answer: MasonHttpResponse): any => {
  const text = answer.body.toString('utf8')
  if (text === '') return undefined
  try {
    return JSON.parse(text)
  } catch (error) {
    return undefined
  }
}

/** A header's code, when it is one of the engine's. */
const knownCode = (code: string | undefined): ErrorCode | undefined =>
  code != null && Object.prototype.hasOwnProperty.call(ENGINE_CODES, code)
    ? (code as ErrorCode)
    : undefined

/**
 * The failed step an error answer carries, for the error's `result`: its
 * numbers (`data`) and the files it wrote (`outputs`), which Mason gives
 * beside the error or in its details.
 */
const resultOf = (json: any): StepResult | undefined => {
  const details = json?.error?.details
  const data: unknown = json?.data ?? details?.data
  const outputs: unknown = json?.outputs ?? details?.outputs
  if (data == null && outputs == null && json?.step == null) return undefined
  return {
    ...json,
    ...(data == null ? {} : { data }),
    ...(Array.isArray(outputs) ? { outputs: outputs.map(String) } : {})
  }
}

/** The error code of an answer: its envelope's, else its header's. */
export function errorCodeOf(answer: MasonHttpResponse): string | undefined {
  const envelope = jsonOf(answer)?.error
  if (envelope != null && typeof envelope === 'object') {
    if (typeof envelope.code === 'string') return envelope.code
  }
  return headerOf(answer, ERROR_CODE_HEADER)
}

/** The network failures a retry of the same call may ride out. */
const NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'ECONNABORTED'
])

export const isNetworkFailure = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return (
    (code != null && NETWORK_CODES.has(code)) ||
    String((error as Error | undefined)?.message).includes('socket hang up')
  )
}

/** Whether an answer is one a retry of the same call may ride out. */
export function retryableAnswer(answer: MasonHttpResponse): boolean {
  const code = errorCodeOf(answer)
  if (code === 'PEER_UNAVAILABLE') return true
  // A gateway's 502 or 504, never the engine's own DEVICE_ERROR:
  return (answer.status === 502 || answer.status === 504) && code == null
}

/** The permission a route needs (Mason api.md section 18). */
export function permissionOf(method: string, path: string): string {
  if (method === 'GET' || method === 'HEAD') {
    if (
      /^(devices(\/[^/]+(\/info)?)?|leases(\/[^/]+)?|events|status|hub)$/.test(
        path
      )
    )
      return 'testDevices.read'
  }
  return 'testDevices.lease'
}

interface CallOptions {
  body?: unknown
  raw?: Buffer
  device?: string
  /** True for a fresh request id, or the id itself. */
  requestId?: boolean | string
  abortAfterMs?: number
  accept?: string
}

export function devicesClient(options: DevicesOptions): DevicesClient {
  const {
    target,
    transport = httpsTransport,
    sleep = async ms => {
      await new Promise(resolve => setTimeout(resolve, ms))
    },
    newId = randomUUID,
    retryMs = [500, 1000, 2000]
  } = options
  const { key, pin } = target
  const base = target.origin
  remember(key)
  // The target's name, for messages (`no free ios-phone on <name>`):
  const name = new URL(base).hostname
  const pinMismatch = pinMismatchOf(target)
  const leases = new Map<string, string>()
  const blobs = new Map<string, string>()

  const fail = (
    method: string,
    path: string,
    answer: MasonHttpResponse
  ): Error => {
    const json = jsonOf(answer)
    const envelope = json?.error
    const code = errorCodeOf(answer)
    const where = `${method} ${path.split('?')[0]}`
    // The node's own refusal of the key (its body is `{ error: "…" }`):
    if (
      answer.status === 401 ||
      (answer.status === 403 && (code == null || typeof envelope === 'string'))
    ) {
      return new Blocked(
        `${name} answered ${answer.status} to ${where}: ${workKeyOf(
          target
        )} needs ${permissionOf(method, path)}${
          typeof envelope === 'string' ? ` (${envelope})` : ''
        }`
      )
    }
    // The library's own error, as `MasonDevice` throws it. An answer whose
    // body names no code has the prefix `HTTP <status>: ` in its reason:
    return MasonError.fromResponse(
      answer.status,
      answer.body.toString('utf8'),
      resultOf(json),
      knownCode(headerOf(answer, ERROR_CODE_HEADER))
    )
  }

  /** Sends one call, retrying the same call (same request id) through a blip. */
  const call = async (
    method: string,
    path: string,
    opts: CallOptions = {}
  ): Promise<MasonHttpResponse> => {
    const headers: Record<string, string> = {
      accept: opts.accept ?? 'application/json',
      authorization: `Bearer ${key}`
    }
    const lease = opts.device == null ? undefined : leases.get(opts.device)
    if (lease != null) headers[LEASE_HEADER] = lease
    if (opts.requestId === true) headers[REQUEST_ID_HEADER] = newId()
    else if (typeof opts.requestId === 'string')
      headers[REQUEST_ID_HEADER] = opts.requestId
    let body: string | Buffer | undefined = opts.raw
    if (opts.body !== undefined) {
      body = JSON.stringify(opts.body)
      headers['content-type'] = 'application/json'
    }
    for (let attempt = 0; ; attempt++) {
      let answer: MasonHttpResponse
      try {
        answer = await transport({
          method,
          url: new URL(`${base}${DEVICES_PREFIX}/${path}`),
          headers,
          body,
          pin,
          pinMismatch,
          abortAfterMs: opts.abortAfterMs
        })
      } catch (error) {
        if (!isNetworkFailure(error) || attempt >= retryMs.length) throw error
        await sleep(retryMs[attempt])
        continue
      }
      if (answer.status < 300) return answer
      if (retryableAnswer(answer) && attempt < retryMs.length) {
        await sleep(retryMs[attempt])
        continue
      }
      throw fail(method, path, answer)
    }
  }

  const jsonCall = async (
    method: string,
    path: string,
    opts: CallOptions = {}
  ): Promise<any> => jsonOf(await call(method, path, opts)) ?? {}

  const devicePath = (deviceId: string, rest: string): string =>
    `devices/${segment(deviceId)}/${rest}`

  const sha256File = async (file: string): Promise<string> =>
    await new Promise((resolve, reject) => {
      const hash = createHash('sha256')
      createReadStream(file)
        .on('data', chunk => hash.update(chunk))
        .on('end', () => {
          resolve(hash.digest('hex'))
        })
        .on('error', reject)
    })

  const upload = async (deviceId: string, file: string): Promise<string> => {
    const sha = await sha256File(file)
    const size = statSync(file).size
    const ref = `blob:sha256:${sha}/${basename(file)}`
    const blobPath = devicePath(deviceId, `blobs/${sha}`)
    for (let attempt = 0; ; attempt++) {
      try {
        // HEAD answers what the node holds: the whole blob, or a partial
        // upload's offset to resume from.
        const head = await transport({
          method: 'HEAD',
          url: new URL(`${base}${DEVICES_PREFIX}/${blobPath}`),
          headers: {
            authorization: `Bearer ${key}`,
            ...(leases.has(deviceId)
              ? { [LEASE_HEADER]: leases.get(deviceId)! }
              : {})
          },
          pin,
          pinMismatch
        })
        if (head.status === 200) return ref
        if (head.status !== 404 || errorCodeOf(head) != null) {
          if (retryableAnswer(head) || head.status === 503)
            throw Object.assign(new Error(`HEAD answered ${head.status}`), {
              code: 'ECONNRESET',
              answer: head,
              method: 'HEAD'
            })
          throw fail('HEAD', blobPath, head)
        }
        const reported = Number(headerOf(head, 'upload-offset') ?? 0)
        const offset = Math.min(Number.isNaN(reported) ? 0 : reported, size)
        const headers: Record<string, string> = {
          authorization: `Bearer ${key}`,
          'content-type': 'application/octet-stream',
          'content-length': String(size - offset)
        }
        if (leases.has(deviceId)) headers[LEASE_HEADER] = leases.get(deviceId)!
        if (offset > 0)
          headers['content-range'] = `bytes ${offset}-${size - 1}/${size}`
        const put = await transport({
          method: 'PUT',
          url: new URL(`${base}${DEVICES_PREFIX}/${blobPath}`),
          headers,
          body: createReadStream(file, { start: offset }),
          pin,
          pinMismatch
        })
        if (put.status < 300 && jsonOf(put)?.complete !== false) return ref
        if (put.status < 300 || retryableAnswer(put) || put.status === 503)
          throw Object.assign(new Error(`PUT answered ${put.status}`), {
            code: 'ECONNRESET',
            answer: put,
            method: 'PUT'
          })
        throw fail('PUT', blobPath, put)
      } catch (error) {
        if (!isNetworkFailure(error)) throw error
        if (attempt >= retryMs.length) {
          // The last answer Mason gave, as its own error (a 503 rides the outage):
          const { answer, method } = error as {
            answer?: MasonHttpResponse
            method?: string
          }
          if (answer != null && answer.status >= 300)
            throw fail(method ?? 'PUT', blobPath, answer)
          throw error
        }
        await sleep(retryMs[attempt])
      }
    }
  }

  /** One input of a command: a local file is uploaded, and its ref sent. */
  const inputOf = async (
    deviceId: string,
    mark: FileMark | undefined,
    value: unknown,
    cwd: string
  ): Promise<unknown> => {
    if (mark?.kind !== 'path') return value
    if (Array.isArray(value)) {
      const out: unknown[] = []
      for (const item of value)
        out.push(await inputOf(deviceId, mark, item, cwd))
      return out
    }
    if (
      typeof value !== 'string' ||
      value.startsWith('blob:') ||
      (mark.suffix != null && !value.endsWith(mark.suffix))
    )
      return value
    const file = resolvePath(cwd, value)
    return existsSync(file) && statSync(file).isFile()
      ? await upload(deviceId, file)
      : value
  }

  /**
   * A command's value with its input files uploaded: each field `COMMANDS`
   * marks `path`, or a bare value (or list) that stands for such a field. A
   * ref, or a file that does not exist, is sent as given. An output field
   * (assertScreenshot's `captureOut`) is too: Mason writes it under the
   * call's outputs, which the harness reads through `artifact`.
   */
  const withUploads = async (
    deviceId: string,
    commandName: string,
    value: unknown,
    cwd: string
  ): Promise<unknown> => {
    const spec = (COMMANDS as Record<string, CommandSpec | undefined>)[
      commandName
    ]
    const files = spec?.files
    if (spec == null || files == null || value == null) return value
    if (typeof value !== 'object' || Array.isArray(value)) {
      const mark = spec.bareField == null ? undefined : files[spec.bareField]
      return await inputOf(deviceId, mark, value, cwd)
    }
    const out: Record<string, unknown> = {}
    for (const [field, item] of Object.entries(value))
      out[field] = await inputOf(deviceId, files[field], item, cwd)
    return out
  }

  /**
   * Runs one command by name, as the library's `MasonDevice.command` does:
   * `opts` holds more of the step's fields, and the library's per-call
   * options, of which this transport has no `signal`.
   */
  const command = async (
    deviceId: string,
    commandName: string,
    value?: unknown,
    opts: Record<string, unknown> = {}
  ): Promise<StepResult> => {
    const { wait, cwd, signal, ...rest }: CommandCallOptions = opts
    if (signal != null)
      throw new TypeError(`${commandName}: signal is not supported`)
    const fields = Object.fromEntries(
      Object.entries(rest).filter(([, item]) => item !== undefined)
    )
    const body = await withUploads(
      deviceId,
      commandName,
      buildValue(commandName, value, fields),
      cwd ?? process.cwd()
    )
    const route = `commands/${segment(commandName)}`
    return await jsonCall(
      'POST',
      devicePath(deviceId, wait === false ? `${route}?wait=false` : route),
      { body: body ?? undefined, device: deviceId, requestId: true }
    )
  }

  const artifact = async (deviceId: string, path: string): Promise<Buffer> =>
    (
      await call(
        'GET',
        devicePath(
          deviceId,
          `artifacts/${path.split('/').map(segment).join('/')}`
        ),
        { device: deviceId, accept: '*/*' }
      )
    ).body

  const stream = async (
    deviceId: string,
    opts: { seconds: number; fps?: number }
  ): Promise<Buffer> =>
    (
      await call(
        'GET',
        devicePath(deviceId, `stream?fps=${opts.fps ?? 15}&audio=false`),
        {
          device: deviceId,
          accept: 'video/mp4',
          abortAfterMs: opts.seconds * 1000
        }
      )
    ).body

  const edgeDevice = (deviceId: string): EdgeDevice => {
    const commands = Object.fromEntries(
      Object.keys(COMMANDS).map(commandName => [
        commandName,
        async (value?: unknown, opts?: Record<string, unknown>) =>
          await command(deviceId, commandName, value, opts)
      ])
    ) as CommandMethods
    return {
      ...commands,
      command: async (commandName, value, opts) =>
        await command(deviceId, commandName, value, opts),
      screenshot: async () =>
        (
          await call('GET', devicePath(deviceId, 'screenshot'), {
            device: deviceId,
            accept: 'image/png'
          })
        ).body,
      hierarchy: async () =>
        (
          await jsonCall('GET', devicePath(deviceId, 'hierarchy'), {
            device: deviceId
          })
        ).data,
      foregroundApp: async () => {
        const state = (
          await jsonCall('GET', devicePath(deviceId, 'state'), {
            device: deviceId
          })
        ).data
        return typeof state?.foregroundApp === 'string'
          ? state.foregroundApp
          : undefined
      },
      screenSize: async () => {
        const info = (
          await jsonCall('GET', devicePath(deviceId, 'info'), {
            device: deviceId
          })
        ).data
        return typeof info?.screenWidth === 'number' &&
          typeof info?.screenHeight === 'number'
          ? { width: info.screenWidth, height: info.screenHeight }
          : undefined
      },
      media: {
        artifact: async path => await artifact(deviceId, path),
        stream: async opts => await stream(deviceId, opts)
      }
    }
  }

  return {
    name,
    list: async () => (await jsonCall('GET', 'devices')).devices ?? [],
    lease: async (device, opts) => {
      const answer = await jsonCall('POST', 'leases', {
        body: { device, ttlSec: opts.ttlSec, holder: opts.label },
        requestId: opts.requestId ?? true
      })
      const lease: Lease = answer.lease
      leases.set(device, lease.id)
      if (lease.device != null) leases.set(lease.device, lease.id)
      return lease
    },
    leases: async () => (await jsonCall('GET', 'leases')).leases ?? [],
    renew: async (leaseId, ttlSec) =>
      (
        await jsonCall('POST', `leases/${segment(leaseId)}/renew`, {
          body: ttlSec == null ? {} : { ttlSec }
        })
      ).lease,
    release: async leaseId => {
      await call('DELETE', `leases/${segment(leaseId)}`)
      for (const [device, id] of [...leases])
        if (id === leaseId) leases.delete(device)
    },
    detach: async deviceId => {
      await call('POST', devicePath(deviceId, 'detach'), { device: deviceId })
    },
    upload,
    install: async (deviceId, opts) => {
      const answer = await jsonCall('POST', devicePath(deviceId, 'apps'), {
        body: { app: opts.app },
        device: deviceId,
        requestId: true
      })
      blobs.set(deviceId, opts.app)
      return { appId: answer.appId }
    },
    uninstall: async (deviceId, opts) => {
      await call(
        'DELETE',
        devicePath(
          deviceId,
          `apps/${segment(opts.appId)}?platform=${segment(opts.platform)}`
        ),
        { device: deviceId, requestId: true }
      )
    },
    artifact,
    stream,
    attach: async (deviceId, opts) => {
      const appFile = blobs.get(deviceId)
      await jsonCall('POST', devicePath(deviceId, 'attach'), {
        body: {
          platform: opts.platform,
          appId: opts.appId,
          ...(appFile == null ? {} : { appFile }),
          ...(opts.platform === 'ios'
            ? { typingFrequency: IOS_TYPING_FREQUENCY }
            : {}),
          noAppInstall: true
        },
        device: deviceId
      })
      return edgeDevice(deviceId)
    },
    leaseOf: deviceId => leases.get(deviceId)
  }
}

/** The harness's attach client over a devices client: the leases and blobs it holds. */
export const masonDevices = (client: {
  attach: DevicesClient['attach']
}): MasonClient => ({
  attach: async (deviceId, opts) => await client.attach(deviceId, opts)
})

/** A device id no node lists, for the lease permission's check. */
export const NO_SUCH_DEVICE = 'edge-e2e-secrets-check@no-such-node'

/**
 * Checks the work key against the devices routes, granting nothing:
 * `GET devices` (testDevices.read), then a lease of a device that cannot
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
