import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { MasonError } from '@edge.app/mason'

import {
  Blocked,
  HarnessFault,
  sentenceOf,
  statusOf,
  wireStatusOf
} from './errors'
import {
  LIVE_STATES,
  logTail,
  machinesClient,
  PAIR_TIMEOUT_MS,
  READ_RETRIES
} from './machines'
import {
  answerOf,
  failingLookup,
  type FakeFault,
  fakeMason,
  type FakeMasterOptions,
  TEST_WORK_KEY,
  WRONG_PIN
} from './test/fakeMason'

/**
 * The machines client on a fake Mason. The library's own retries are left
 * out, so a request the fake counts is one this module made, unless `master`
 * gives them back.
 */
async function client(
  options: {
    clock?: () => number
    master?: FakeMasterOptions
    /** What the fake's first calls meet, in order. */
    faults?: FakeFault[]
  } = {}
): Promise<{
  mason: ReturnType<typeof fakeMason>
  machines: ReturnType<typeof machinesClient>
  slept: number[]
}> {
  const { clock, faults = [] } = options
  const mason = fakeMason()
  mason.fault = () => faults.shift()
  const slept: number[] = []
  const machines = machinesClient({
    master: await mason.master({ retryDelays: [], ...options.master }),
    sleep: async ms => {
      slept.push(ms)
    },
    pollMs: 1,
    clock
  })
  return { mason, machines, slept }
}

/** A refusal's status and sentence, as the callers read them. */
const refused =
  (status: number, sentence: string) =>
  (error: unknown): boolean => {
    assert.equal((error as Error).name, 'MasonError')
    assert.equal(wireStatusOf(error), status)
    assert.equal(sentenceOf(error), sentence)
    return true
  }

describe('machinesClient', () => {
  it('sends each route, method and body with the work key', async () => {
    const { mason, machines } = await client()
    mason.pairs.push({
      name: '*.p01.example.test',
      ip: '192.0.2.1',
      account: 'fixture-account',
      region: 'fixture-1',
      state: 'free'
    })
    const request = {
      platform: { os: 'ubuntu', version: '>=24.04 <26', lts: true },
      minCores: 4,
      minMemoryGb: 8,
      ttlMinutes: 120,
      purpose: 'edge-e2e test',
      labels: ['edge-e2e-image'],
      initScript: '#!/bin/bash\ntrue\n',
      addressPairName: '*.p01.example.test'
    }
    const made = await machines.create(request)
    assert.equal(made.state, 'creating')
    assert.deepEqual(made.addressPair, {
      name: '*.p01.example.test',
      ip: '192.0.2.1'
    })
    const got = await machines.get(made.id)
    assert.equal(got.state, 'initializing')
    const listed = await machines.list()
    assert.deepEqual(
      listed.map(machine => machine.id),
      [made.id]
    )
    const logs = await machines.logs(made.id)
    assert.deepEqual(logs.chunks, [])
    const pairs = await machines.addresses()
    assert.equal(pairs.length, 1)
    const snap = await machines.takeSnapshot(made.id, {
      name: 'edge-e2e-stack-fixture',
      ttlHours: 168
    })
    assert.equal(snap.state, 'creating')
    const found = await machines.snapshot('edge-e2e-stack-fixture')
    assert.equal(found?.id, snap.id)
    const destroyed = await machines.destroy(made.id)
    assert.equal(destroyed.state, 'destroying')

    const sent = mason.requests.map(item => [
      item.method,
      item.path,
      item.body,
      item.authorization
    ])
    const bearer = `Bearer ${TEST_WORK_KEY}`
    assert.deepEqual(sent, [
      ['POST', '/api/v2/test-machines', request, bearer],
      ['GET', `/api/v2/test-machines/${made.id}`, undefined, bearer],
      ['GET', '/api/v2/test-machines', undefined, bearer],
      ['GET', `/api/v2/test-machines/${made.id}/logs`, undefined, bearer],
      ['GET', '/api/v2/addresses', undefined, bearer],
      [
        'POST',
        `/api/v2/test-machines/${made.id}/snapshots`,
        { name: 'edge-e2e-stack-fixture', ttlHours: 168, mode: 'stop' },
        bearer
      ],
      ['GET', '/api/v2/snapshots/edge-e2e-stack-fixture', undefined, bearer],
      ['DELETE', `/api/v2/test-machines/${made.id}`, undefined, bearer]
    ])
  })

  it('blocks a certificate that does not match the pin, before any request', async () => {
    const { mason, machines } = await client({
      master: {
        target: { pin: WRONG_PIN }
      }
    })
    await assert.rejects(machines.create({ ttlMinutes: 10, purpose: 'p' }), {
      name: 'Blocked',
      message: /does not match the pin of your work key \(MASON_API_KEY\)$/
    })
    assert.deepEqual(mason.requests, [])
  })

  it('builds the addresses query', async () => {
    const { mason, machines } = await client()
    mason.pairs.push(
      {
        name: '*.p01.example.test',
        ip: '192.0.2.1',
        account: 'a',
        region: 'fixture-1',
        state: 'free'
      },
      {
        name: '*.p02.example.test',
        ip: '192.0.2.2',
        account: 'a',
        region: 'fixture-1',
        state: 'assigned',
        machine: 'tm-aaaaaaaaaa'
      }
    )
    assert.equal((await machines.addresses({ available: true })).length, 1)
    assert.equal((await machines.addresses({ available: false })).length, 2)
    assert.deepEqual(
      mason.requests.map(item => item.path),
      ['/api/v2/addresses?available=1', '/api/v2/addresses']
    )
  })

  it('lists only live machines, and never asks for all', async () => {
    const { mason, machines } = await client()
    const states = [...LIVE_STATES, 'destroying', 'destroyed']
    assert.equal(states.length, 8)
    for (const state of states) mason.addMachine(TEST_WORK_KEY, { state })
    mason.addMachine('another-key', { state: 'ready' })
    const listed = await machines.list()
    assert.deepEqual(
      listed.map(machine => machine.state),
      [
        'creating',
        'initializing',
        'ready',
        'init-failed',
        'snapshotting',
        'restoring'
      ]
    )
    for (const request of mason.requests)
      assert.ok(!/[?&]all=/.test(request.path), request.path)
  })

  it('make waits through creating and initializing to ready', async () => {
    const { mason, machines } = await client()
    const created: string[] = []
    const ready = await machines.make(
      { ttlMinutes: 10, purpose: 'p' },
      { onCreated: machine => created.push(machine.state) }
    )
    assert.equal(ready.state, 'ready')
    assert.deepEqual(created, ['creating'])
    const gets = mason.requests.filter(
      item =>
        item.method === 'GET' &&
        item.path === `/api/v2/test-machines/${ready.id}`
    )
    assert.equal(gets.length, 2)
  })

  it('make throws on init-failed with the init log tail, and destroys the machine', async () => {
    const second = await client()
    second.mason.machineSteps = ['initializing', 'init-failed']
    const original = second.mason.addMachine
    second.mason.addMachine = (owner, machine) => {
      const made = original(owner, machine)
      made.log = 'line 1\nline 2\nufw: failed\n'
      return made
    }
    await assert.rejects(
      second.machines.make({ ttlMinutes: 10, purpose: 'p' }),
      (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.match(
          error.message,
          /^tm-[a-z2-7]{10} is init-failed\nline 1\nline 2\nufw: failed$/
        )
        return true
      }
    )
    assert.equal(second.mason.machines[0].state, 'destroying')
  })

  it('make names the machine and the destroy error when an init-failed machine cannot be destroyed', async () => {
    const second = await client()
    second.mason.machineSteps = ['initializing', 'init-failed']
    second.mason.fault = request =>
      request.method === 'DELETE'
        ? answerOf(403, JSON.stringify({ error: 'not yours to destroy' }))
        : undefined
    await assert.rejects(
      second.machines.make({ ttlMinutes: 10, purpose: 'p' }),
      (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        const id = second.mason.machines[0].id
        assert.match(
          error.message,
          new RegExp(
            `^${id} is init-failed\\n${id} could not be destroyed, so it stays up until its TTL \\(mason machine destroy ${id}\\): .+`
          )
        )
        return true
      }
    )
    assert.equal(second.mason.machines[0].state, 'init-failed')
  })

  it('make throws on destroyed with its reason', async () => {
    const { mason, machines } = await client()
    mason.machineSteps = ['destroyed']
    const original = mason.addMachine
    mason.addMachine = (owner, machine) => {
      const made = original(owner, machine)
      made.reason = 'create-failed: no capacity'
      return made
    }
    await assert.rejects(
      machines.make({ ttlMinutes: 10, purpose: 'p' }),
      (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.match(
          error.message,
          /^tm-[a-z2-7]{10} is destroyed: create-failed: no capacity$/
        )
        return true
      }
    )
  })

  it('make reads a ready machine again until the address pair it was made on shows', async () => {
    const { mason, machines, slept } = await client()
    mason.pairs.push({
      name: '*.p01.example.test',
      ip: '192.0.2.1',
      account: 'fixture-account',
      region: 'fixture-1',
      state: 'free'
    })
    mason.pairLateReads = 2
    const ready = await machines.make({
      ttlMinutes: 10,
      purpose: 'p',
      addressPairName: '*.p01.example.test'
    })
    assert.deepEqual(ready.addressPair, {
      name: '*.p01.example.test',
      ip: '192.0.2.1'
    })
    // initializing, ready with no pair, ready with no pair, ready with it:
    const gets = mason.requests.filter(
      item =>
        item.method === 'GET' &&
        item.path === `/api/v2/test-machines/${ready.id}`
    )
    assert.equal(gets.length, 4)
    assert.equal(slept.length, 3)

    // A machine made on no pair is ready as it is:
    const bare = await machines.make({ ttlMinutes: 10, purpose: 'p' })
    assert.equal(bare.addressPair, undefined)
  })

  it('make gives up on a ready machine whose address pair never shows', async () => {
    let now = 0
    const { mason, machines } = await client({
      clock: () => (now += 30_000)
    })
    mason.pairs.push({
      name: '*.p02.example.test',
      ip: '192.0.2.2',
      account: 'fixture-account',
      region: 'fixture-1',
      state: 'free'
    })
    mason.pairLateReads = 1000
    await assert.rejects(
      machines.make({
        ttlMinutes: 10,
        purpose: 'p',
        addressPairName: '*.p02.example.test'
      }),
      (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.match(
          error.message,
          new RegExp(
            `^tm-[a-z2-7]{10} is ready but has no address pair after ${
              PAIR_TIMEOUT_MS / 1000
            } s \\(asked for \\*\\.p02\\.example\\.test\\)$`
          )
        )
        return true
      }
    )
  })

  it('waitFor times out as a HarnessFault', async () => {
    let now = 0
    const { mason, machines } = await client({
      clock: () => (now += 6000)
    })
    const machine = mason.addMachine(TEST_WORK_KEY, {
      state: 'creating',
      steps: []
    })
    const seen: string[] = []
    await assert.rejects(
      machines.waitFor(machine.id, ['ready'], {
        timeoutMs: 10_000,
        onState: item => {
          seen.push(item.state)
        }
      }),
      (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.equal(
          error.message,
          `${machine.id} is still creating after 10 s`
        )
        return true
      }
    )
    assert.deepEqual(seen, ['creating'])
  })

  it('asks a read again three times on 502, 503, 504 and a lost connection', async () => {
    const { mason, machines, slept } = await client({
      faults: [502, 'drop', 504]
    })
    assert.deepEqual(await machines.list(), [])
    assert.equal(mason.requests.length, READ_RETRIES + 1)
    assert.equal(slept.length, READ_RETRIES)
    const once = await client({ faults: [503] })
    assert.deepEqual(await once.machines.list(), [])
    assert.equal(once.mason.requests.length, 2)

    // A fourth failure is answered:
    const more = await client({ faults: [502, 502, 502, 502] })
    await assert.rejects(more.machines.list(), refused(502, 'gateway 502'))
    assert.equal(more.mason.requests.length, READ_RETRIES + 1)

    const drops = await client({ faults: ['drop', 'drop', 'drop', 'drop'] })
    await assert.rejects(
      drops.machines.get('tm-aaaaaaaaaa'),
      /socket hang up|ECONNRESET/
    )
    assert.equal(drops.mason.requests.length, READ_RETRIES + 1)
  })

  it("adds its tries to the library's own, which leave out a 503", async () => {
    const retryDelays = [1, 1, 1]
    // The library's four tries are one of this module's:
    const gateway = await client({
      master: { retryDelays },
      faults: [502, 502, 502, 502]
    })
    assert.deepEqual(await gateway.machines.list(), [])
    assert.equal(gateway.mason.requests.length, 5)
    assert.equal(gateway.slept.length, 1)
    const away = await client({ master: { retryDelays }, faults: [503] })
    assert.deepEqual(await away.machines.list(), [])
    assert.equal(away.mason.requests.length, 2)
    assert.equal(away.slept.length, 1)
  })

  for (const code of ['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN'])
    it(`asks a read again after ${code}`, async () => {
      let left = 2
      const { machines, slept } = await client({
        master: {
          lookup: failingLookup(code, () => left-- > 0)
        }
      })
      assert.deepEqual(await machines.list(), [])
      assert.equal(slept.length, 2)
    })

  it(
    "asks a read again past the library's time limit, but never a call its caller ended",
    { timeout: 10_000 },
    async () => {
      const { mason, machines, slept } = await client({
        master: { limitMs: 1000 },
        faults: ['silent']
      })
      assert.deepEqual(await machines.list(), [])
      assert.equal(mason.requests.length, 2)
      assert.equal(slept.length, 1)

      const ended = new AbortController()
      const aborted = await client({
        master: { signal: ended.signal },
        faults: ['silent']
      })
      const listing = assert.rejects(aborted.machines.list(), {
        code: 'INTERRUPTED'
      })
      setTimeout(() => {
        ended.abort()
      }, 50)
      await listing
      assert.equal(aborted.slept.length, 0)
    }
  )

  it(
    'never repeats a write, whatever it met',
    { timeout: 10_000 },
    async () => {
      // With the library's own retries in place, which leave a write alone.
      // A 2xx that is not JSON, a lost answer and a silent master may each
      // have followed an accepted create:
      const faults: FakeFault[] = [
        502,
        503,
        504,
        'drop',
        'lose',
        'silent',
        answerOf(201, '<html>made</html>')
      ]
      for (const fault of faults) {
        const what = JSON.stringify(fault)
        const { mason, machines, slept } = await client({
          master: {
            retryDelays: [1, 1, 1],
            // Only the silent master needs a short limit: on a busy machine a
            // TLS handshake alone can outlast one.
            ...(fault === 'silent' ? { limitMs: 1000 } : {})
          },
          faults: [fault, fault, fault]
        })
        await assert.rejects(
          machines.create({ ttlMinutes: 10, purpose: 'p' }),
          (error: Error) => {
            // None is one a caller takes for a pair that was taken:
            assert.notEqual(wireStatusOf(error), 422)
            return true
          },
          what
        )
        await assert.rejects(machines.destroy('tm-aaaaaaaaaa'), what)
        await assert.rejects(machines.takeSnapshot('tm-aaaaaaaaaa', {}), what)
        assert.deepEqual(
          mason.requests.map(item => item.method),
          ['POST', 'DELETE', 'POST'],
          what
        )
        assert.deepEqual(slept, [])
      }
    }
  )

  it("make asks for one machine when a create's answer is not JSON, though it was made", async () => {
    const { mason, machines } = await client()
    const inner = mason.answer
    mason.answer = async request => {
      const made = await inner(request)
      return request.method === 'POST' ? answerOf(201, 'not json') : made
    }
    await assert.rejects(
      machines.make({ ttlMinutes: 10, purpose: 'p', labels: ['mine'] }),
      (error: MasonError) => {
        assert.equal(error.code, 'INTERNAL')
        assert.equal(error.httpStatus, 500)
        return true
      }
    )
    assert.equal(
      mason.requests.filter(item => item.method === 'POST').length,
      1
    )
    // The caller finds it by its label:
    assert.deepEqual(
      (await machines.list()).map(machine => machine.labels),
      [['mine']]
    )
  })

  it("carries Mason's status and sentence in the library's error", async () => {
    const { mason, machines } = await client()
    const theirs = mason.addMachine('another-key')
    const none = `No test machine ${theirs.id}`
    await assert.rejects(machines.get(theirs.id), (error: Error) => {
      assert.ok(refused(404, none)(error))
      assert.equal(error.message, `Mason answered 404: ${none}`)
      return true
    })
    await assert.rejects(machines.destroy(theirs.id), refused(404, none))
    assert.equal(theirs.state, 'ready')

    mason.pairs.push({
      name: '*.p01.example.test',
      ip: '192.0.2.1',
      account: 'a',
      region: 'fixture-1',
      state: 'assigned',
      machine: theirs.id
    })
    await assert.rejects(
      machines.create({
        ttlMinutes: 10,
        purpose: 'p',
        addressPairName: '*.p01.example.test'
      }),
      refused(422, 'Address pair *.p01.example.test is assigned')
    )

    // A sentence that is not JSON is read as text:
    const text = await client({ faults: [answerOf(500, 'upstream broke\n')] })
    await assert.rejects(
      text.machines.create({ ttlMinutes: 1, purpose: 'p' }),
      refused(500, 'upstream broke')
    )
  })

  it('blocks a refused key, naming the call and the permission', async () => {
    const { machines } = await client({ master: { key: 'nobody' } })
    await assert.rejects(machines.list(), (error: Error) => {
      assert.ok(error instanceof Blocked)
      assert.equal(
        error.message,
        '127.0.0.1 answered 401 to the test machine list: your work key (MASON_API_KEY) needs testMachines.lease (Sign in or use an API key)'
      )
      return true
    })
    const { machines: forbidden } = await client({
      faults: [answerOf(403, '{"error":"Forbidden"}')]
    })
    await assert.rejects(forbidden.snapshot('x'), {
      name: 'Blocked',
      message: /answered 403 to the look at snapshot x: .*testMachines\.lease/
    })
  })

  it('a 2xx with no JSON, or a list that is not one, is a harness error', async () => {
    const empty = await client({ faults: [answerOf(200, '')] })
    await assert.rejects(empty.machines.get('tm-aaaaaaaaaa'), error => {
      assert.equal(statusOf(error), 'harness-error')
      return true
    })
    const odd = await client({ faults: [answerOf(200, '{"a":1}')] })
    await assert.rejects(odd.machines.list(), HarnessFault)
    const none = await client({ faults: [answerOf(200, '{}')] })
    assert.deepEqual(await none.machines.addresses(), [])
  })

  it('snapshots: a missing name answers undefined; a taken name is a 409', async () => {
    const { mason, machines } = await client()
    assert.equal(await machines.snapshot('none'), undefined)
    const mine = mason.addMachine(TEST_WORK_KEY)
    await machines.takeSnapshot(mine.id, { name: 'taken' })
    await assert.rejects(
      machines.takeSnapshot(mine.id, { name: 'taken' }),
      refused(409, 'Snapshot name taken is taken by snap-1')
    )
    const other = await machines.takeSnapshot(mine.id, { mode: 'live' })
    assert.equal(other.mode, 'live')
  })

  it('waitSnapshot waits for available, faults on failed or gone, and times out as a HarnessFault', async () => {
    const { mason, machines } = await client()
    const mine = mason.addMachine(TEST_WORK_KEY)
    mason.snapshotSteps = ['creating', 'available']
    await machines.takeSnapshot(mine.id, { name: 'one' })
    assert.equal((await machines.waitSnapshot('one')).state, 'available')

    mason.snapshotSteps = ['failed']
    await machines.takeSnapshot(mine.id, { name: 'two' })
    const failed = mason.snapshots[mason.snapshots.length - 1]
    Object.assign(failed, { reason: 'disk' })
    await assert.rejects(machines.waitSnapshot('two'), {
      name: 'HarnessFault',
      message: 'the snapshot two is failed: disk'
    })
    await assert.rejects(machines.waitSnapshot('never'), {
      name: 'HarnessFault',
      message: 'the snapshot never is gone'
    })

    let now = 0
    const slow = await client({ clock: () => (now += 40_000) })
    const theirs = slow.mason.addMachine(TEST_WORK_KEY)
    slow.mason.snapshotSteps = []
    await slow.machines.takeSnapshot(theirs.id, { name: 'slow' })
    await assert.rejects(
      slow.machines.waitSnapshot('slow', { timeoutMs: 60_000 }),
      {
        name: 'HarnessFault',
        message: 'the snapshot slow is still creating after 60 s'
      }
    )
  })

  it('logTail keeps the last lines', () => {
    assert.equal(logTail(undefined), '')
    assert.equal(
      logTail({ chunks: [{ data: 'a\nb\n' }, { data: 'c\nd\n' }] }, 2),
      'c\nd'
    )
  })
})
