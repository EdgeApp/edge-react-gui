// An escrow in a fake Space, a fund pool that knows what each key holds, and a
// clock on which many calls can wait at once. The Space refuses, as its own
// check, that a key file goes while the pool has not said that it may.

import assert from 'node:assert/strict'

import { TestClock } from '../../fundPool/test/helpers'
import { Escrow, type EscrowFolder, type RunNote } from '../escrow'
import {
  type GoOn,
  PoolBlocked,
  type PoolBudget,
  type PoolCode,
  type RecordAsk,
  type Recorded,
  type RecoverAsk,
  type Recovery
} from '../pool'
import type { SettleDeps } from '../settle'
import { fakeSpaces, TESTING_SPACE } from './fakes'

const MINUTES = 60 * 1000
export const HOURS = 60 * MINUTES

type Result = Recovery['results'][number]
/** What the pool says of a key: an outcome, or why it failed. */
export type Word = Partial<Result> & { outcome: string }

const empty: Word = { outcome: 'empty' }
export const failed = (reason: string): Word => ({ outcome: 'failed', reason })

/** A refusal of a whole call, as the pool's client throws it. */
export const refusal = (code: PoolCode, isDown = false): PoolBlocked =>
  new PoolBlocked(
    isDown
      ? `the fund pool is down: ${code}`
      : `the fund pool answered: ${code}`,
    { route: 'recover', code, isDown, mayHavePaid: true }
  )

let counter = 0
/** A made-up phrase, which no other key of the process has. */
const secretOf = (): string => `made up seed words number ${++counter} end`

export interface FolderSpec {
  /** How long ago it was opened. */
  ageMs?: number
  lane?: string
  wallets?: number
  wifs?: number
  /** Notes a paid `fund` to each key. */
  isFunded?: boolean
  /** Notes that the scenario ended: passed, unless this says how. */
  ended?: 'passed' | 'failed' | 'unread' | 'died'
  change?: (run: RunNote) => void
}

// The type is what it answers:
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function escrowBench(start = '2026-12-10T12:00:00.000Z') {
  const clock = new TestClock(start)
  const s3 = fakeSpaces()
  const escrow = new Escrow(s3, TESTING_SPACE)
  const bucket = `${TESTING_SPACE.bucket}/`
  const lines: string[] = []
  let calls = 0
  let crashAt = Infinity

  /** Fails when the process is dead. */
  const live = (): void => {
    if (calls >= crashAt) throw new Error('The process died')
  }

  const pool = {
    /** Each call, with the minute it began, since the bench's start. */
    recovers: [] as Array<{ minute: number } & RecoverAsk>,
    records: [] as RecordAsk[],
    budgets: 0,
    /** The most calls at one time. */
    most: { recover: 0, record: 0 },
    /** What is said of a key, by its secret, or of every other one. */
    words: new Map<string, Word[]>(),
    otherwise: empty,
    minutes: 0,
    /**
     * Answers, or throws, in place of all that. Each is given what the client
     * calls before a request that it repeats.
     */
    onRecover: undefined as
      | undefined
      | ((ask: RecoverAsk, goOn: GoOn) => Promise<Recovery | undefined>),
    onRecord: async (ask: RecordAsk, _goOn?: GoOn): Promise<Recorded> => ({
      ...{ state: 'entered', id: ask.txid, feeUsd: 0.25, spreadUsd: 0.5 }
    }),
    onBudget: async (): Promise<PoolBudget['unresolved']> => []
  }
  const now = { recover: 0, record: 0 }
  const counted = async <T>(
    kind: 'recover' | 'record',
    work: () => Promise<T>
  ): Promise<T> => {
    pool.most[kind] = Math.max(pool.most[kind], ++now[kind])
    try {
      return await work()
    } finally {
      --now[kind]
    }
  }
  const sleep = async (ms: number): Promise<void> => {
    await new Promise<void>(resolve => {
      clock.after(ms, resolve)
    })
  }
  const began = clock.now().getTime()
  /** The keys that the pool said may go. */
  const released = new Set<string>()
  const secretIn = (contents: object): string =>
    String(Object.values(contents)[0])

  const deps: SettleDeps = {
    now: clock.now,
    sleep,
    say: line => {
      lines.push(line)
    },
    pool: {
      recover: async (ask, goOn = () => {}) =>
        await counted('recover', async () => {
          live()
          goOn()
          pool.recovers.push({
            minute: (clock.now().getTime() - began) / MINUTES,
            ...ask
          })
          if (pool.minutes > 0) await sleep(pool.minutes * MINUTES)
          const own = await pool.onRecover?.(ask, goOn)
          if (own != null) return own
          const results = ask.keys.map(({ name, privateKeys, wif }): Result => {
            const secret = wif ?? secretIn(privateKeys ?? {})
            const words = pool.words.get(secret) ?? [pool.otherwise]
            const word = words.length > 1 ? words.shift() : words[0]
            if (word != null && word.outcome !== 'failed') released.add(secret)
            return {
              ...{ name, sent: [], dust: [], outcome: '', reason: undefined },
              ...word
            }
          })
          return { results }
        }),
      record: async (ask, goOn = () => {}) =>
        await counted('record', async () => {
          live()
          goOn()
          pool.records.push(ask)
          return await pool.onRecord(ask, goOn)
        }),
      budget: async goOn => {
        live()
        goOn?.()
        ++pool.budgets
        const total = { remaining: 1 }
        return {
          ...{ day: total, month: total, balances: [], ranToday: [] },
          unresolved: await pool.onBudget(),
          engine: { state: 'ready' }
        }
      }
    }
  }

  /** Every object, by its name in the bucket. */
  const objects = (): string[] =>
    [...s3.objects.keys()].map(name => name.slice(bucket.length)).sort()

  s3.onCall = (method, name) => {
    live()
    ++calls
    if (method !== 'DELETE' || name.endsWith('/run.json')) return
    const body = s3.objects.get(bucket + name)
    if (body == null) return
    const copy = s3.objects.get(bucket + name.replace(/^open\//, 'stuck/'))
    const isMoved = name.startsWith('open/') && copy?.equals(body) === true
    const secret = secretIn(JSON.parse(body.toString()))
    assert.ok(isMoved || released.has(secret), `${name} was deleted too soon`)
  }

  return {
    clock,
    s3,
    escrow,
    pool,
    deps,
    lines,
    objects,
    /** The keys of a folder that are under `open/`, or another place. */
    keysOf: (folder: string, place = 'open'): string[] =>
      objects().filter(
        name =>
          name.startsWith(`${place}/${folder}/`) && !name.endsWith('/run.json')
      ),
    /** What a folder's run.json says, wherever it is. */
    runOf: (folder: string, place = 'open'): RunNote =>
      JSON.parse(
        String(s3.objects.get(`${bucket}${place}/${folder}/run.json`))
      ),
    put: (name: string, body: string): void => {
      s3.objects.set(bucket + name, Buffer.from(body))
    },
    remove: (name: string): void => {
      s3.objects.delete(bucket + name)
    },
    /** Reads a folder as another process would. */
    load: async (name: string, place: 'open' | 'stuck' = 'open') => {
      const files = await escrow.files(place, name)
      const folder = await escrow.load({ place, name, files })
      assert.ok(folder != null, `${name} is gone`)
      return folder
    },
    /** Has the process die at its so-many-th call of the Space. */
    dieAfter: (count: number): void => {
      crashAt = calls + count
    },
    /** Starts it again, and answers whether it had died. */
    revive: (): boolean => {
      const died = calls >= crashAt
      crashAt = Infinity
      return died
    },
    /** Makes a folder of a scenario that has ended, or died. */
    makeFolder: async (spec: FolderSpec = {}): Promise<EscrowFolder> => {
      const { ageMs = 2 * HOURS, wallets = 1, wifs = 0 } = spec
      const { isFunded = true, ended = 'passed', lane = 'funds-a' } = spec
      const opened = new Date(clock.now().getTime() - ageMs)
      const folder = await escrow.open(
        {
          ...{ runId: 'run-1', lane, surface: 'ios-app' },
          scenario: 'send/litecoin#plain'
        },
        opened
      )
      const base = { name: 'My Litecoin', walletType: 'wallet:litecoin' }
      for (let i = 0; i < wallets; ++i) {
        await folder.addKey(
          { ...base, kind: 'wallet' },
          { litecoinKey: secretOf(), format: 'bip84', coinType: 2 }
        )
      }
      for (let i = 0; i < wifs; ++i) {
        await folder.addKey(
          { ...base, name: 'One-run', kind: 'wif', address: 'Laddress' },
          { wif: secretOf() }
        )
      }
      await folder.note(run => {
        if (isFunded) {
          run.funds = run.keys.map(({ n }) => ({
            requestId: `fund-${n}`,
            key: n,
            currency: 'litecoin',
            nativeAmount: '100000',
            state: 'paid',
            txid: `paid${n}`
          }))
        }
        const at = new Date(opened.getTime() + 10 * MINUTES).toISOString()
        if (ended === 'unread') run.unread = ['wallet:litecoin']
        else if (ended !== 'died') {
          run.ended = { at, passed: ended === 'passed' }
          // The account showed what left each, which `change` can take back:
          for (const key of run.keys) {
            if (isFunded && key.kind === 'wallet') {
              key.left = { litecoin: '100000' }
            }
          }
        }
        spec.change?.(run)
      })
      return folder
    },
    /** The secret of a key of a folder. */
    secretOf: (folder: EscrowFolder, n: number): string => {
      const name = objects().find(object =>
        new RegExp(`/${folder.name}/[^/]+/${n}-`).test(object)
      )
      const body = s3.objects.get(`${bucket}${name ?? ''}`)
      return secretIn(JSON.parse(String(body)))
    }
  }
}
export type EscrowBench = ReturnType<typeof escrowBench>
