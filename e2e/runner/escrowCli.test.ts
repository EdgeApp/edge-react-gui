import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import {
  type EscrowCommandDeps,
  setUpEscrow,
  sinceOf,
  sweepEscrow,
  type SweepOptions
} from './escrowCli'
import type { PoolClient, PoolOptions } from './pool'
import { forgetAll, hide, isRemembered } from './redact'
import { SpaceRefusal } from './spaces'
import {
  type EscrowBench,
  escrowBench,
  failed,
  type FolderSpec,
  HOURS,
  refusal
} from './test/escrowBench'
import { TESTING_SPACE } from './test/fakes'

const MINUTES = 60 * 1000
const DAY = 24 * HOURS

afterEach(() => {
  forgetAll()
})

const ALL = ['E2E_POOL_URL', 'E2E_POOL_KEY', 'E2E_ESCROW_SPACE']

interface Bench extends EscrowBench {
  command: EscrowCommandDeps
  /** The secrets that were asked for. */
  asked: string[]
  /** What the pool's client was opened with. */
  opened: PoolOptions[]
  /** Runs a sweep on the clock, and answers its code and its lines. */
  sweep: (
    options?: Partial<SweepOptions>
  ) => Promise<{ code: number; lines: string[] }>
}

function makeBench(start?: string): Bench {
  const bench = escrowBench(start)
  const { deps, s3, clock, lines } = bench
  const asked: string[] = []
  const opened: PoolOptions[] = []
  const values: Record<string, string> = {
    E2E_POOL_URL: JSON.stringify({
      url: 'https://pool.example.com:1',
      pin: `sha256//${Buffer.alloc(32, 1).toString('base64')}`
    }),
    E2E_POOL_KEY: 'test-pool-client-key'
  }
  const command: EscrowCommandDeps = {
    secrets: {
      get: async names => {
        asked.push(...names)
        return values
      },
      value: async name => values[name],
      space: async name => {
        asked.push(name)
        return TESTING_SPACE
      }
    },
    s3For: () => s3,
    env: {},
    say: deps.say,
    now: deps.now,
    sleep: deps.sleep,
    openPool: options => {
      opened.push(options)
      return deps.pool as PoolClient
    }
  }
  return {
    ...bench,
    ...{ command, asked, opened },
    sweep: async options => {
      const from = lines.length
      const code = await clock.run(
        sweepEscrow(command, { dryRun: false, ...options })
      )
      return { code, lines: lines.slice(from) }
    }
  }
}

const died = (ageMs: number, over: FolderSpec = {}): FolderSpec => ({
  ...{ ended: 'died', ageMs },
  ...over
})

describe('escrow sweep', () => {
  it('sweeps what is an hour old, with the three secrets', async () => {
    const bench = makeBench()
    const passed = await bench.makeFolder({ ageMs: HOURS })
    const unread = await bench.makeFolder({
      ageMs: HOURS + MINUTES,
      ended: 'unread'
    })
    const young = await bench.makeFolder({ ageMs: 59 * MINUTES })
    const { code, lines } = await bench.sweep()
    assert.equal(code, 0)
    assert.deepEqual(lines, [
      `${unread.name}: its wallets were not all read: what they sent or swapped is not in the ledger`,
      `${young.name}: passed over: it is not an hour old`,
      `${unread.name}: held until 2026-12-13T10:59:00.000Z (not all its wallets were read)`,
      `${passed.name}: swept`
    ])
    assert.deepEqual([...new Set(bench.asked)], ALL)
    assert.equal(bench.opened[0].url, 'https://pool.example.com:1')
    assert.equal(bench.opened[0].key, 'test-pool-client-key')
    assert.equal(bench.keysOf(young.name).length, 1)
  })

  it('passes a scenario over that may still run, until it is three hours old', async () => {
    for (const isFunded of [true, false]) {
      const bench = makeBench()
      const { name } = await bench.makeFolder(
        died(3 * HOURS - MINUTES, { isFunded })
      )
      const line = `${name}: passed over until 2026-12-10T12:01:00.000Z: its scenario has not ended, or died`
      const { puts } = bench.s3
      const before = puts.length
      for (const dryRun of [true, false]) {
        assert.deepEqual(await bench.sweep({ dryRun }), {
          code: 0,
          lines: [line]
        })
      }
      assert.equal(puts.length, before)
      assert.deepEqual(bench.pool.recovers, [])
      assert.deepEqual(bench.runOf(name).tried, [])

      // A minute later it is due, and its keys are held, whatever it notes:
      await bench.clock.pass(MINUTES)
      const { code } = await bench.sweep()
      assert.equal(code, 0)
      assert.equal(bench.pool.recovers.length, 1)
      assert.equal(bench.keysOf(name).length, 1)
      // And go with the first sweep after 72 hours:
      await bench.clock.pass(69 * HOURS)
      await bench.sweep()
      assert.deepEqual(bench.objects(), [`swept/${name}/run.json`])
    }
  })

  it('asks for the held ones last, and once a day', async () => {
    const bench = makeBench('2026-12-10T08:00:00.000Z')
    for (let i = 0; i < 40; ++i) {
      await bench.makeFolder(died((30 - i / 10) * HOURS, { lane: 'held' }))
    }
    for (let i = 0; i < 3; ++i) {
      const lane = 'due'
      const ageMs = (6 - i) * HOURS
      await bench.makeFolder({ ageMs, lane })
      await bench.makeFolder({ ended: 'failed', ageMs: ageMs + 1, lane })
    }
    bench.pool.minutes = 10
    const first = await bench.sweep()
    // One patience is not enough for all of the held ones:
    assert.equal(first.code, 1)
    const asked = bench.pool.recovers.map(({ folder }) => folder)
    assert.ok(asked.slice(0, 6).every(name => name.includes('-due-')))
    assert.equal(asked.length, 20)
    assert.equal(new Set(asked).size, 20)
    assert.equal(
      bench.objects().filter(name => name.startsWith('swept/')).length,
      6
    )
    assert.equal(
      first.lines.filter(line => line.endsWith('no time for it')).length,
      26
    )

    // The same day, only those whose turn did not come:
    bench.pool.minutes = 0
    const second = await bench.sweep()
    assert.equal(second.code, 0)
    const more = bench.pool.recovers.slice(20).map(({ folder }) => folder)
    assert.equal(more.length, 26)
    assert.ok(more.every(name => !asked.includes(name)))
    assert.equal(
      second.lines.filter(line =>
        line.includes('passed over: it had its turn today, and is held until')
      ).length,
      14
    )
    await bench.sweep()
    assert.equal(bench.pool.recovers.length, 46)

    // The next day each once more, and none of that is a tried day:
    await bench.clock.pass(DAY)
    await bench.sweep()
    assert.equal(bench.pool.recovers.length, 86)
    for (const { name } of (await bench.escrow.list('open')).folders) {
      assert.deepEqual(bench.runOf(name).tried, [])
    }
  })

  it('takes a folder whose hold ends on the day of its turn', async () => {
    const bench = makeBench()
    const { name } = await bench.makeFolder(died(70 * HOURS))
    await bench.sweep()
    assert.equal(bench.runOf(name).heldTurn, '2026-12-10')
    await bench.clock.pass(2 * HOURS)
    const { code, lines } = await bench.sweep()
    assert.equal(code, 0)
    assert.equal(lines.at(-1), `${name}: swept`)
  })

  it('writes nothing and calls nothing on a dry run', async () => {
    const bench = makeBench()
    const due = await bench.makeFolder({
      change: run => {
        run.entries = [
          {
            ...{ kind: 'send', currency: 'litecoin', nativeAmount: '1' },
            ...{ txid: 'a', feeNative: '1', state: 'waiting' },
            ...{ inBlock: true, explained: true }
          }
        ]
      }
    })
    const held = await bench.makeFolder(died(4 * HOURS))
    const odd = '2026-12-10T08:30:00.000Z-funds-a-ios-app'
    bench.put(`open/${odd}/litecoin/1-a.json`, '{}')
    const before = new Map(bench.s3.objects)
    const calls: string[] = []
    const { onCall } = bench.s3
    bench.s3.onCall = (method, name) => {
      onCall(method, name)
      calls.push(method)
    }
    const { code, lines } = await bench.sweep({ dryRun: true })
    assert.equal(code, 1)
    assert.deepEqual(lines, [
      `${held.name}: its wallets were not all read: what they sent or swapped is not in the ledger`,
      `${held.name}: due: 1 key(s) to recover and 0 payment(s) to enter, and then held until 2026-12-13T08:00:00.000Z (its scenario died)`,
      `${odd}: not touched: it has no run.json`,
      `${due.name}: due: 1 key(s) to recover and 1 payment(s) to enter`
    ])
    assert.deepEqual(bench.s3.objects, before)
    assert.deepEqual([bench.pool.recovers, bench.pool.budgets], [[], 0])
    assert.deepEqual(
      [...new Set(calls)].sort((a, b) => (a < b ? -1 : 1)),
      ['GET', 'LIST']
    )
  })

  it('tries a failing folder once a day, and leaves it to a person after three', async () => {
    const bench = makeBench()
    const { name } = await bench.makeFolder({ ended: 'failed' })
    bench.pool.otherwise = failed('blocked: pool funds')
    for (const day of [1, 2]) {
      assert.deepEqual(await bench.sweep(), {
        code: 1,
        lines: [`${name}: left: blocked: pool funds`]
      })
      assert.deepEqual(await bench.sweep(), {
        code: 0,
        lines: [`${name}: passed over: a sweep tried it today`]
      })
      assert.equal(bench.pool.recovers.length, day)
      await bench.clock.pass(DAY)
    }
    assert.deepEqual(await bench.sweep(), {
      code: 1,
      lines: [
        `${name}: moved to stuck/: blocked: pool funds`,
        `stuck/${name}: waits for a person`
      ]
    })
    assert.deepEqual(bench.keysOf(name), [])

    // It is named from then on, and never read:
    await bench.clock.pass(DAY)
    bench.s3.gets.length = 0
    assert.deepEqual(await bench.sweep(), {
      code: 0,
      lines: [`stuck/${name}: waits for a person`, 'No folder to sweep.']
    })
    assert.deepEqual(bench.s3.gets, [])
    assert.equal(bench.pool.recovers.length, 3)

    // Until somebody asks for it by its name:
    assert.equal((await bench.sweep({ stuck: name })).code, 1)
    bench.pool.otherwise = { outcome: 'recovered' }
    assert.deepEqual(await bench.sweep({ stuck: name, dryRun: true }), {
      code: 0,
      lines: [
        `${name}: due: 1 key(s) to recover and 0 payment(s) to enter`,
        `stuck/${name}: waits for a person`
      ]
    })
    assert.deepEqual(await bench.sweep({ stuck: name }), {
      code: 0,
      lines: [`${name}: swept`]
    })
    assert.deepEqual(bench.objects(), [`swept/${name}/run.json`])
  })

  it('leaves a waiting one-run key where it is, beside one for a person', async () => {
    const bench = makeBench()
    const folder = await bench.makeFolder({ wallets: 1, wifs: 1 })
    bench.pool.words.set(bench.secretOf(folder, 1), [
      failed('no seed or key to import')
    ])
    bench.pool.words.set(bench.secretOf(folder, 2), [
      failed('sent, not confirmed')
    ])
    const { code } = await bench.sweep()
    assert.equal(code, 1)
    assert.equal(bench.keysOf(folder.name).length, 2)
  })

  it('fails once for an entry that the pool refuses', async () => {
    const bench = makeBench()
    const { name } = await bench.makeFolder({
      change: run => {
        run.entries = [
          {
            ...{ kind: 'send', currency: 'litecoin', nativeAmount: '1' },
            ...{ txid: 'a', feeNative: '1', state: 'waiting' },
            ...{ inBlock: true, explained: true }
          }
        ]
      }
    })
    bench.pool.onRecord = async () => ({
      state: 'refused',
      code: 'bad request'
    })
    const { code, lines } = await bench.sweep()
    assert.equal(code, 1)
    assert.match(lines[0], /run-1 send\/litecoin#plain a: its cost is not in/)
    assert.equal(lines[1], `${name}: swept`)
    assert.equal((await bench.sweep()).code, 0)
  })

  it('ends twelve folders within the one patience', async () => {
    const bench = makeBench()
    for (let i = 0; i < 12; ++i) {
      await bench.makeFolder({ ended: 'failed', ageMs: (20 - i) * HOURS })
    }
    bench.pool.minutes = 12
    const start = bench.clock.now().getTime()
    assert.equal((await bench.sweep()).code, 0)
    assert.equal(bench.clock.now().getTime() - start, 36 * MINUTES)
  })

  it('is blocked when the pool is down, and marks no day', async () => {
    const bench = makeBench()
    for (let i = 0; i < 6; ++i) {
      await bench.makeFolder({ ageMs: (20 - i) * HOURS })
    }
    bench.pool.onRecover = async () => {
      await bench.deps.sleep(MINUTES)
      throw refusal('engine unavailable', true)
    }
    const { code, lines } = await bench.sweep()
    assert.equal(code, 2)
    assert.equal(bench.pool.recovers.length, 4)
    assert.equal(lines[0], 'the fund pool is down: engine unavailable')
    const { folders } = await bench.escrow.list('open')
    assert.equal(folders.length, 6)
    for (const { name } of folders) {
      assert.ok(
        lines.includes(`${name}: left for the next sweep: the pool is down`)
      )
      assert.deepEqual(bench.runOf(name).tried, [])
    }
  })

  it('tells of a folder that breaks, and finishes the others', async () => {
    const bench = makeBench()
    const bad = await bench.makeFolder({ ageMs: 3 * HOURS })
    const good = await bench.makeFolder({ ageMs: 2 * HOURS })
    const { onCall } = bench.s3
    bench.s3.onCall = (method, name) => {
      onCall(method, name)
      if (method === 'PUT' && name.includes(bad.name)) throw new Error('broke')
    }
    const { code, lines } = await bench.sweep()
    assert.equal(code, 2)
    assert.match(lines[0], /: not finished: the escrow did not take open\//)
    assert.equal(lines[1], `${good.name}: swept`)
    assert.equal(bench.keysOf(bad.name).length, 1)
  })

  it('names a folder with a date that is none, and goes on with the others', async () => {
    const bench = makeBench()
    const bad = await bench.makeFolder({
      ageMs: 3 * HOURS,
      change: run => {
        // The answer would hold it, from a date that says nothing:
        run.keys[0].left = undefined
        run.ended = { at: 'soon', passed: true }
      }
    })
    const good = await bench.makeFolder({ ageMs: 2 * HOURS })
    const waits = '2026-12-01T12:00:00.000Z-funds-a-ios-app'
    bench.put(`stuck/${waits}/run.json`, '{}')
    const { code, lines } = await bench.sweep()
    assert.equal(code, 1)
    assert.deepEqual(lines, [
      `${bad.name}: not touched: its run.json lacks a date that says how long its keys are kept`,
      `${good.name}: swept`,
      `stuck/${waits}: waits for a person`
    ])
    assert.equal(bench.keysOf(bad.name).length, 1)
    assert.equal(bench.pool.recovers.length, 1)
  })

  it('tells of a folder whose run.json it cannot read, and finishes the others', async () => {
    const bench = makeBench()
    const bad = await bench.makeFolder({ ageMs: 3 * HOURS })
    const good = await bench.makeFolder({ ageMs: 2 * HOURS })
    const { onCall } = bench.s3
    bench.s3.onCall = (method, name) => {
      onCall(method, name)
      if (method === 'GET' && name === `open/${bad.name}/run.json`) {
        throw new SpaceRefusal('reading it', 403)
      }
    }
    const { code, lines } = await bench.sweep()
    assert.equal(code, 3)
    assert.deepEqual(lines, [
      `${bad.name}: not finished: reading it answered 403`,
      `${good.name}: swept`
    ])
    assert.equal(bench.keysOf(bad.name).length, 1)
  })

  it('does not touch a folder with a key file that holds no key', async () => {
    const bench = makeBench()
    const { name } = await bench.makeFolder({ wallets: 2 })
    const files = bench.keysOf(name)
    bench.put(files[1], '{"litecoinKey":7}')
    const { code, lines } = await bench.sweep()
    assert.equal(code, 1)
    assert.deepEqual(lines, [
      `${name}: not touched: its key 2 cannot be read: it has no field that is known to be a key`
    ])
    assert.deepEqual(bench.keysOf(name), files)
    assert.deepEqual(bench.pool.recovers, [])
  })

  it('reads eight folders at a time', async () => {
    const bench = makeBench()
    for (let i = 0; i < 20; ++i) await bench.makeFolder({ ended: 'died' })
    const { getObject } = bench.s3
    let now = 0
    let most = 0
    bench.s3.getObject = async (...args) => {
      most = Math.max(most, ++now)
      await bench.deps.sleep(1000)
      --now
      return await getObject(...args)
    }
    const start = bench.clock.now().getTime()
    assert.equal((await bench.sweep({ dryRun: true })).lines.length, 20)
    assert.equal(most, 8)
    assert.equal(bench.clock.now().getTime() - start, 3000)
  })

  it('asks again on the same day for a held folder that the pool was busy for', async () => {
    const bench = makeBench()
    const { name } = await bench.makeFolder(died(4 * HOURS))
    bench.pool.otherwise = failed('wallets loading')
    const held = `${name}: held until 2026-12-13T08:00:00.000Z (its scenario died)`
    const first = await bench.sweep()
    assert.equal(first.code, 0)
    assert.equal(
      first.lines.at(-1),
      `${held}. Not all came home: wallets loading`
    )
    const { length } = bench.pool.recovers
    bench.pool.otherwise = { outcome: 'recovered' }
    assert.equal((await bench.sweep()).lines.at(-1), held)
    assert.equal(bench.pool.recovers.length, length + 1)
    await bench.sweep()
    assert.equal(bench.pool.recovers.length, length + 1)
  })

  it('passes what it cannot name over, and takes no folder that is gone', async () => {
    const bench = makeBench()
    const { name } = await bench.makeFolder()
    bench.put('open/notes.txt', 'x')
    const [path] = bench.keysOf(name)
    const { listObjects } = bench.s3
    let isFirst = true
    bench.s3.listObjects = async (key, bucket, prefix) => {
      const names = await listObjects(key, bucket, prefix)
      if (isFirst) {
        // Another process ends it right after the listing:
        bench.remove(path)
        bench.remove(`open/${name}/run.json`)
      }
      isFirst = false
      return names
    }
    assert.deepEqual(await bench.sweep(), {
      code: 0,
      lines: ["open/notes.txt: passed over: it is in no folder of the escrow's"]
    })
  })

  it('is blocked when the Space refuses a listing, and keeps what the sweep came to', async () => {
    const refuse = (b: Bench, place: string): void => {
      const { onCall } = b.s3
      b.s3.onCall = (method, name) => {
        onCall(method, name)
        if (method === 'LIST' && name === place) {
          throw new SpaceRefusal('listing', 403)
        }
      }
    }
    const first = makeBench()
    refuse(first, 'open/')
    await assert.rejects(first.sweep(), {
      name: 'Blocked',
      message: 'the escrow did not list open/: listing answered 403'
    })

    const last = makeBench()
    refuse(last, 'stuck/')
    assert.equal((await last.sweep()).code, 2)
    assert.ok(last.lines.some(line => line.startsWith('stuck/: not listed: ')))
    const left = makeBench()
    await left.makeFolder()
    left.pool.otherwise = failed('blocked: pool funds')
    refuse(left, 'stuck/')
    assert.equal((await left.sweep()).code, 1)
  })

  it('tells an end that was not seen whole from wallets that were not read', async () => {
    for (const [unread, text] of [
      [[], 'its end was not seen whole: '],
      [['wallet:litecoin'], 'its wallets were not all read: ']
    ] as Array<[string[], string]>) {
      const b = makeBench()
      await b.makeFolder({
        ended: 'unread',
        change: run => {
          run.unread = unread
        }
      })
      await b.sweep()
      assert.ok(b.lines.some(line => line.includes(text)))
    }
  })

  it('lists by the day from --since on', async () => {
    const bench = makeBench('2027-01-01T06:00:00.000Z')
    for (const ageMs of [40 * DAY, 30 * HOURS, 8 * HOURS, 5 * HOURS]) {
      await bench.makeFolder({ ageMs })
    }
    const prefixes: string[] = []
    const { onCall } = bench.s3
    bench.s3.onCall = (method, name) => {
      onCall(method, name)
      if (method === 'LIST') prefixes.push(name)
    }
    const daysSince = async (since: string): Promise<string[]> => {
      prefixes.length = 0
      const { lines } = await bench.sweep({ since, dryRun: true })
      return lines.map(line => line.slice(0, 13))
    }
    // Midnight, the month's end and the year's are between them:
    assert.deepEqual(await daysSince('2026-12-31T21:00:00Z'), [
      '2026-12-31T22',
      '2027-01-01T01'
    ])
    assert.deepEqual(prefixes, ['open/2026-12-31', 'open/2027-01-01', 'stuck/'])
    // The day of a time in another zone is the one of UTC:
    assert.deepEqual(await daysSince('2027-01-01T00:30:00+02:00'), [
      '2027-01-01T01'
    ])
    assert.deepEqual(prefixes.slice(0, 2), [
      'open/2026-12-31',
      'open/2027-01-01'
    ])
    assert.equal((await daysSince('2026-12-30')).length, 3)
    // From far back, one listing has them all:
    assert.equal((await daysSince('2026-01-01')).length, 4)
    assert.deepEqual(prefixes, ['open/', 'stuck/'])
    assert.deepEqual(await daysSince('2028-01-01'), ['No folder to '])
  })

  it('refuses what it does not understand, before anything else', async () => {
    const bench = makeBench()
    for (const since of ['yesterday', '1', '2026-02-31x', '2026-12-10T08:00']) {
      assert.throws(() => sinceOf(since), { name: 'Blocked' }, since)
    }
    // Days that no month has, which would be taken for some of the next one:
    for (const since of [
      ...['2026-02-31', '2027-02-29', '2026-04-31T08:00:00Z']
    ]) {
      assert.throws(() => sinceOf(since), { name: 'Blocked' }, since)
    }
    assert.equal(sinceOf('2028-02-29')?.getTime(), Date.UTC(2028, 1, 29))
    // The same moment is another day in UTC:
    assert.equal(
      sinceOf('2026-03-01T00:30:00+02:00')?.toISOString(),
      '2026-02-28T22:30:00.000Z'
    )
    await assert.rejects(bench.sweep({ since: 'x' }), /--since takes a UTC day/)
    await assert.rejects(
      bench.sweep({ since: '2026-12-10', stuck: 'a' }),
      /takes no --since/
    )
    assert.deepEqual(bench.asked, [])
    await assert.rejects(
      bench.sweep({ stuck: '2026-12-10T08:00:00.000Z-a-ios-app' }),
      /has no folder .* under stuck\//
    )
  })
})

describe('escrow setup', () => {
  const ENV = {
    EDGE_E2E_SPACES_KEY_ID: 'FULL-ACCESS-KEY-ID',
    EDGE_E2E_SPACES_SECRET: 'full-access-secret-1'
  }
  const RULE = { prefix: 'swept/', days: 30 }
  const bucket = TESTING_SPACE.bucket

  const setUp = async (bench: Bench, env: object = ENV): Promise<void> => {
    await setUpEscrow({ ...bench.command, env: { ...env } as any })
  }

  it('sets the rule, and is done when it is there', async () => {
    const bench = makeBench()
    const methods: string[] = []
    bench.s3.onCall = method => {
      methods.push(method)
    }
    await setUp(bench)
    assert.deepEqual(bench.s3.lifecycles.get(bucket), [RULE])
    assert.deepEqual(methods, ['GET', 'PUT', 'GET'])
    await setUp(bench)
    assert.deepEqual(methods, ['GET', 'PUT', 'GET', 'GET'])
    assert.deepEqual(bench.lines, [
      'escrow: the rule is set: swept/ is deleted after 30 days',
      'escrow: the rule is there already: swept/ is deleted after 30 days'
    ])
    // Its own secret is the Space, and the caller's key is hidden everywhere:
    assert.deepEqual([...new Set(bench.asked)], ['E2E_ESCROW_SPACE'])
    for (const value of Object.values(ENV)) {
      assert.equal(isRemembered(value), true)
      assert.equal(hide(`x ${value}`), 'x <hidden>')
    }
  })

  it('stops at any other rule, and changes none', async () => {
    for (const rules of [
      [undefined],
      [{ ...RULE, days: 1 }],
      [{ ...RULE, prefix: '' }],
      [RULE, undefined]
    ]) {
      const bench = makeBench()
      bench.s3.lifecycles.set(bucket, rules)
      await assert.rejects(setUp(bench), {
        name: 'Blocked',
        message: /has another lifecycle rule/
      })
      assert.deepEqual(bench.s3.lifecycles.get(bucket), rules)
    }
  })

  it('needs both variables', async () => {
    for (const name of Object.keys(ENV)) {
      const bench = makeBench()
      await assert.rejects(setUp(bench, { ...ENV, [name]: '' }), {
        name: 'Blocked',
        message: new RegExp(`${name} is not set$`)
      })
      assert.deepEqual(bench.asked, [])
    }
  })

  it('says that a limited key cannot, whichever call refuses it', async () => {
    for (const refused of ['GET', 'PUT']) {
      const bench = makeBench()
      bench.s3.onCall = method => {
        if (method === refused) throw new SpaceRefusal('it', 403)
      }
      await assert.rejects(
        setUp(bench),
        (error: Error) =>
          error.name === 'Blocked' &&
          error.message.includes('one limited to the bucket cannot') &&
          Object.values(ENV).every(value => !error.message.includes(value))
      )
      // Any other failure is what it is:
      bench.s3.onCall = () => {
        throw new SpaceRefusal('it', 409)
      }
      await assert.rejects(setUp(bench), { message: 'it answered 409' })
    }
  })

  it('does not take a rule that is not shown as set', async () => {
    const bench = makeBench()
    bench.s3.setLifecycle = async () => {}
    await assert.rejects(setUp(bench), { name: 'HarnessFault' })
  })
})
