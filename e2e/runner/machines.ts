// Mason's test machines, address pairs and snapshots, on the work key, over
// the library's client of the master (masonClient.ts `openMaster`). Mason
// makes each machine on its own cloud account, reaches it through its SSH
// relay (exec.ts `relayRemote`), and ends it at its TTL whatever happens
// here. No cloud token is held on this side.
//
//   machinesClient({ master })
//     .create / .get / .list / .destroy / .logs   one machine
//     .waitFor(id, states) / .make(request)       a machine once it is ready
//     .addresses({ available })                   the address pairs
//     .snapshot(name) / .takeSnapshot / .waitSnapshot   images
//
// A read that a gateway answers 502, 503 or 504, or whose connection is lost
// or goes silent, is asked again three times, on top of the library's own
// quick retries. A write is never repeated, by the library or here: after any
// failure that may have followed an accepted create, a 2xx that is not JSON
// among them, Mason may still make the machine, and a second request would
// make a second one. Each create is labelled or named by its caller, so
// `stack down` and `stack reap` find its machine if it comes up after all. A
// refused key or pin is `Blocked`; any other refusal is the library's
// `MasonError` with Mason's status (errors.ts `wireStatusOf`) and sentence,
// and the caller turns the sentences it knows into a `Blocked`.

import type {
  AddressPair as MasonAddressPair,
  MasonMaster,
  Snapshot as MasonSnapshot,
  TestMachine,
  TestMachineRequest,
  TestMachineState
} from '@edge.app/mason'

import { errorMessage } from '../../src/util/errorMessage'
import { HarnessFault, wireStatusOf } from './errors'
import { type Master, outcomeOf } from './masonClient'
import { masterAwayOf } from './masonOutage'

/** A Mason test machine's states. */
export type MachineState = TestMachineState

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
export type Machine = Pick<
  TestMachine,
  | 'id'
  | 'state'
  | 'reason'
  | 'diskGb'
  | 'region'
  | 'purpose'
  | 'labels'
  | 'owner'
  | 'createdAt'
  | 'expiresAt'
  | 'addressPair'
  | 'fromSnapshot'
>

/** A machine request (the fields the runner sends). */
export type MachineRequest = Pick<
  TestMachineRequest,
  | 'platform'
  | 'fromSnapshot'
  | 'minCores'
  | 'minMemoryGb'
  | 'minDiskGb'
  | 'cpuClass'
  | 'ttlMinutes'
  | 'purpose'
  | 'labels'
  | 'initScript'
  | 'addressPairName'
  | 'region'
>

/** An address pair: a DNS name and its reserved IP (the fields the runner reads). */
export type AddressPair = Pick<
  MasonAddressPair,
  'name' | 'ip' | 'account' | 'region' | 'state' | 'machine' | 'reason'
>

/** A snapshot, by id and by the name of a live one (the fields the runner reads). */
export type Snapshot = Pick<
  MasonSnapshot,
  | 'id'
  | 'name'
  | 'machine'
  | 'region'
  | 'regions'
  | 'state'
  | 'mode'
  | 'reason'
  | 'minDiskGb'
>

/** How many times a read is asked again, and the pause between. */
export const READ_RETRIES = 3
export const READ_PAUSE_MS = 1000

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
  /** The master, on the work key. */
  master: Master
  sleep?: (ms: number) => Promise<void>
  clock?: () => number
  /** How often a wait asks again. */
  pollMs?: number
}

export interface Machines {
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
  const { master } = options
  const sleep = options.sleep ?? wait
  const clock = options.clock ?? (() => Date.now())
  const pollMs = options.pollMs ?? 5000

  /** One call, sent once; `what` names it in a refused key's message. */
  const once = async <T>(
    what: string,
    make: (client: MasonMaster) => Promise<T>
  ): Promise<T> => {
    try {
      return await master.call(make)
    } catch (error) {
      throw outcomeOf(error, {
        target: master.target,
        call: what,
        permission: 'testMachines.lease'
      })
    }
  }

  /** A read, asked again while the master is away. */
  const read = async <T>(
    what: string,
    make: (client: MasonMaster) => Promise<T>
  ): Promise<T> => {
    for (let attempt = 0; ; ++attempt) {
      try {
        return await once(what, make)
      } catch (error) {
        if (masterAwayOf(error) == null || attempt >= READ_RETRIES) throw error
        await sleep(READ_PAUSE_MS)
      }
    }
  }

  const machines: Machines = {
    create: async request =>
      await once(
        'the test machine request',
        async client => await client.testMachines.create(request)
      ),
    get: async id =>
      await read(
        `the look at test machine ${id}`,
        async client => await client.testMachines.get(id)
      ),
    list: async () => {
      const all: Machine[] = await read(
        'the test machine list',
        async client => await client.testMachines.list()
      )
      if (!Array.isArray(all))
        throw new HarnessFault(
          'Mason answered a test machine list that is not a list'
        )
      return all.filter(machine => LIVE_STATES.includes(machine.state))
    },
    destroy: async id =>
      await once(
        `the end of test machine ${id}`,
        async client => await client.testMachines.delete(id)
      ),
    logs: async id =>
      await read(
        `the log of test machine ${id}`,
        async client => await client.testMachines.logs(id)
      ),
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
      // A machine whose init failed is destroyed here; when that fails too,
      // the fault says so, naming the machine, which may still be up (and
      // paid for). The caller may yet destroy it: `up` runs `down` next.
      let undestroyed = ''
      if (ended.state === 'init-failed')
        await machines.destroy(made.id).catch((error: unknown) => {
          undestroyed = `\n${
            made.id
          } could not be destroyed here and may still be up (mason machine destroy ${
            made.id
          }): ${errorMessage(error)}`
        })
      throw new HarnessFault(
        `${made.id} is ${ended.state}${
          ended.reason == null ? '' : `: ${ended.reason}`
        }${log === '' ? '' : `\n${log}`}${undestroyed}`
      )
    },
    addresses: async ({ available = false } = {}) => {
      const pairs: AddressPair[] | undefined = await read(
        'the address pair list',
        async client => await client.addresses.list({ available })
      )
      return Array.isArray(pairs) ? pairs : []
    },
    snapshot: async name => {
      try {
        return await read(
          `the look at snapshot ${name}`,
          async client => await client.snapshots.get(name)
        )
      } catch (error) {
        if (wireStatusOf(error) === 404) return undefined
        throw error
      }
    },
    takeSnapshot: async (id, { name, ttlHours, mode = 'stop' }) =>
      await once(
        `the snapshot of test machine ${id}`,
        async client =>
          await client.testMachines.snapshot(id, {
            ...(name == null ? {} : { name }),
            ...(ttlHours == null ? {} : { ttlHours }),
            mode
          })
      ),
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
