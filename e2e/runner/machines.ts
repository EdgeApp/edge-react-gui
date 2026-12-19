// Mason's test machines, address pairs and snapshots, on the work key
// (mason.ts `workTarget`) over the one pinned transport (build/mason.ts).
// Mason makes each machine on its own cloud account, reaches it through its
// SSH relay (exec.ts `relayRemote`), and ends it at its TTL whatever happens
// here. No cloud token is held on this side.
//
//   machinesClient({ target })
//     .create / .get / .list / .destroy / .logs   one machine
//     .waitFor(id, states) / .make(request)       a machine once it is ready
//     .addresses({ available })                   the address pairs
//     .snapshot(name) / .takeSnapshot / .waitSnapshot   images
//
// A read that fails on the network, or that a gateway answers 502, 503 or
// 504, is asked again three times. A write is never repeated: a create that
// may have happened is not made twice. Any other answer of 400 or more is a
// `MasonError` with Mason's status and its own sentence; the caller turns
// the sentences it knows into a `Blocked`.

import { httpsTransport, type MasonTransport } from './compositions/build/mason'
import { HarnessFault, MasonError } from './errors'
import { type MasonTarget, pinMismatchOf } from './mason'
import { networkCode } from './masonOutage'

/** A Mason test machine's states. */
export type MachineState =
  | 'creating'
  | 'initializing'
  | 'ready'
  | 'init-failed'
  | 'destroying'
  | 'destroyed'
  | 'snapshotting'
  | 'restoring'

/**
 * The states of a machine that is still there. Mason's list holds every
 * machine the key ever owned, `destroying` and `destroyed` included; the
 * runner acts on these alone.
 */
export const LIVE_STATES: MachineState[] = [
  'creating',
  'initializing',
  'ready',
  'init-failed',
  'snapshotting',
  'restoring'
]

/** A test machine, as Mason answers it (the fields the runner reads). */
export interface Machine {
  id: string
  state: MachineState
  reason?: string
  region: string
  purpose: string
  labels: string[]
  owner: string
  createdAt: number
  expiresAt: number
  addressPair?: { name: string; ip: string }
  fromSnapshot?: string
}

/** A machine request (Mason's `TestMachineRequest`, the fields the runner sends). */
export interface MachineRequest {
  platform?: { os: string; version?: string; arch?: string; lts?: boolean }
  fromSnapshot?: string
  minCores?: number
  minMemoryGb?: number
  ttlMinutes: number
  purpose: string
  labels?: string[]
  initScript?: string
  addressPairName?: string
  /** The provider region to place a machine with no address pair in (Mason 2.3.0). */
  region?: string
}

/** An address pair: a DNS name and its reserved IP. */
export interface AddressPair {
  name: string
  ip: string
  account: string
  region: string
  state: 'free' | 'pending' | 'assigned' | 'outside' | 'invalid' | string
  machine?: string
  reason?: string
}

/** A snapshot, by id and by the name of a live one. */
export interface Snapshot {
  id: string
  name: string
  machine: string
  region: string
  regions: string[]
  state: 'creating' | 'available' | 'failed' | 'deleted' | string
  mode?: string
  reason?: string
}

/** How many times a read is asked again, and the pause between. */
export const READ_RETRIES = 3
export const READ_PAUSE_MS = 1000
const RETRY_STATUSES = new Set([502, 503, 504])

/** How long a machine may take to be ready: Mason gives up on SSH after 15 minutes. */
export const READY_TIMEOUT_MS = 20 * 60 * 1000
/**
 * How long a ready machine may still lack the address pair it was made on:
 * Mason has answered machines ready before attaching their pair.
 */
export const PAIR_TIMEOUT_MS = 2 * 60 * 1000
/** How long a snapshot may take: Mason fails one an hour after it started. */
export const SNAPSHOT_TIMEOUT_MS = 70 * 60 * 1000

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

export interface MachinesOptions {
  target: MasonTarget
  transport?: MasonTransport
  sleep?: (ms: number) => Promise<void>
  clock?: () => number
  /** How often a wait asks again. */
  pollMs?: number
}

export interface Machines {
  /** One call, its JSON answered; 400 or more throws `MasonError`. */
  call: (method: string, path: string, body?: unknown) => Promise<any>
  create: (request: MachineRequest) => Promise<Machine>
  get: (id: string) => Promise<Machine>
  /** The work key's own live machines (never `?all`). */
  list: () => Promise<Machine[]>
  destroy: (id: string) => Promise<Machine>
  logs: (id: string) => Promise<{ chunks?: Array<{ data: string }> }>
  waitFor: (
    id: string,
    states: MachineState[],
    options?: { timeoutMs?: number; onState?: (machine: Machine) => void }
  ) => Promise<Machine>
  make: (
    request: MachineRequest,
    options?: { timeoutMs?: number; onCreated?: (machine: Machine) => void }
  ) => Promise<Machine>
  addresses: (options?: { available?: boolean }) => Promise<AddressPair[]>
  /** A snapshot by id or by a live one's name, or undefined. */
  snapshot: (name: string) => Promise<Snapshot | undefined>
  takeSnapshot: (
    id: string,
    options: { name?: string; ttlHours?: number; mode?: 'stop' | 'live' }
  ) => Promise<Snapshot>
  waitSnapshot: (
    name: string,
    options?: { timeoutMs?: number }
  ) => Promise<Snapshot>
}

/** The init log's last lines, for a machine whose script failed. */
export function logTail(
  logs: { chunks?: Array<{ data: string }> } | undefined,
  lines = 15
): string {
  return (logs?.chunks ?? [])
    .map(chunk => chunk.data)
    .join('')
    .trimEnd()
    .split('\n')
    .slice(-lines)
    .join('\n')
}

/** The Mason client for test machines, pairs and snapshots, on the work key. */
export function machinesClient(options: MachinesOptions): Machines {
  const { target } = options
  const transport = options.transport ?? httpsTransport
  const sleep = options.sleep ?? wait
  const clock = options.clock ?? (() => Date.now())
  const pollMs = options.pollMs ?? 5000
  const segment = (text: string): string => encodeURIComponent(text)

  const send = async (
    method: string,
    path: string,
    body: unknown
  ): Promise<{ status: number; text: string }> => {
    const answer = await transport({
      method,
      url: new URL(`${target.origin}${path}`),
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${target.key}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      pin: target.pin,
      pinMismatch: pinMismatchOf(target)
    })
    return { status: answer.status, text: answer.body.toString('utf8') }
  }

  const call = async (
    method: string,
    path: string,
    body?: unknown
  ): Promise<any> => {
    const read = method === 'GET'
    for (let attempt = 0; ; ++attempt) {
      let answer: { status: number; text: string }
      try {
        answer = await send(method, path, body)
      } catch (error) {
        if (!read || networkCode(error) == null || attempt >= READ_RETRIES)
          throw error
        await sleep(READ_PAUSE_MS)
        continue
      }
      if (read && RETRY_STATUSES.has(answer.status) && attempt < READ_RETRIES) {
        await sleep(READ_PAUSE_MS)
        continue
      }
      let json: any
      try {
        json = answer.text === '' ? undefined : JSON.parse(answer.text)
      } catch (error) {
        json = undefined
      }
      if (answer.status >= 400) {
        const sentence =
          typeof json?.error === 'string'
            ? json.error
            : answer.text.trim().slice(0, 300)
        throw new MasonError(answer.status, sentence)
      }
      if (json === undefined)
        throw new HarnessFault(
          `Mason ${method} ${path} answered ${answer.status} with no JSON`
        )
      return json
    }
  }

  const machines: Machines = {
    call,
    create: async request =>
      await call('POST', '/api/v2/test-machines', request),
    get: async id => await call('GET', `/api/v2/test-machines/${segment(id)}`),
    list: async () => {
      const all = await call('GET', '/api/v2/test-machines')
      if (!Array.isArray(all))
        throw new HarnessFault(
          'Mason answered a test machine list that is not a list'
        )
      return all.filter((machine: Machine) =>
        LIVE_STATES.includes(machine.state)
      )
    },
    destroy: async id =>
      await call('DELETE', `/api/v2/test-machines/${segment(id)}`),
    logs: async id =>
      await call('GET', `/api/v2/test-machines/${segment(id)}/logs`),
    waitFor: async (id, states, waitOptions = {}) => {
      const timeoutMs = waitOptions.timeoutMs ?? READY_TIMEOUT_MS
      const until = clock() + timeoutMs
      let last: MachineState | undefined
      for (;;) {
        const now = await machines.get(id)
        if (now.state !== last) waitOptions.onState?.(now)
        last = now.state
        if (states.includes(now.state)) return now
        if (clock() >= until)
          throw new HarnessFault(
            `${id} is still ${now.state} after ${Math.round(
              timeoutMs / 1000
            )} s`
          )
        await sleep(pollMs)
      }
    },
    make: async (request, makeOptions = {}) => {
      const made = await machines.create(request)
      makeOptions.onCreated?.(made)
      const ended = await machines.waitFor(
        made.id,
        ['ready', 'init-failed', 'destroyed'],
        { timeoutMs: makeOptions.timeoutMs }
      )
      if (ended.state === 'ready') {
        if (request.addressPairName == null || ended.addressPair != null)
          return ended
        // Read it again until its pair shows: a machine made on a pair that
        // never shows one cannot be reached by its names.
        const until = clock() + PAIR_TIMEOUT_MS
        for (;;) {
          await sleep(pollMs)
          const now = await machines.get(made.id)
          if (now.addressPair != null) return now
          if (clock() >= until)
            throw new HarnessFault(
              `${made.id} is ready but has no address pair after ${Math.round(
                PAIR_TIMEOUT_MS / 1000
              )} s (asked for ${request.addressPairName})`
            )
        }
      }
      const log = logTail(await machines.logs(made.id).catch(() => undefined))
      if (ended.state === 'init-failed')
        await machines.destroy(made.id).catch(() => undefined)
      throw new HarnessFault(
        `${made.id} is ${ended.state}${
          ended.reason == null ? '' : `: ${ended.reason}`
        }${log === '' ? '' : `\n${log}`}`
      )
    },
    addresses: async ({ available = false } = {}) => {
      const answer = await call(
        'GET',
        `/api/v2/addresses${available ? '?available=1' : ''}`
      )
      return Array.isArray(answer?.pairs) ? answer.pairs : []
    },
    snapshot: async name => {
      try {
        return await call('GET', `/api/v2/snapshots/${segment(name)}`)
      } catch (error) {
        if (error instanceof MasonError && error.status === 404)
          return undefined
        throw error
      }
    },
    takeSnapshot: async (id, { name, ttlHours, mode = 'stop' }) =>
      await call('POST', `/api/v2/test-machines/${segment(id)}/snapshots`, {
        ...(name == null ? {} : { name }),
        ...(ttlHours == null ? {} : { ttlHours }),
        mode
      }),
    waitSnapshot: async (name, waitOptions = {}) => {
      const timeoutMs = waitOptions.timeoutMs ?? SNAPSHOT_TIMEOUT_MS
      const until = clock() + timeoutMs
      for (;;) {
        const now = await machines.snapshot(name)
        if (now == null) throw new HarnessFault(`the snapshot ${name} is gone`)
        if (now.state === 'available') return now
        if (now.state !== 'creating')
          throw new HarnessFault(
            `the snapshot ${name} is ${now.state}${
              now.reason == null ? '' : `: ${now.reason}`
            }`
          )
        if (clock() >= until)
          throw new HarnessFault(
            `the snapshot ${name} is still creating after ${Math.round(
              timeoutMs / 1000
            )} s`
          )
        await sleep(pollMs)
      }
    }
  }
  return machines
}
