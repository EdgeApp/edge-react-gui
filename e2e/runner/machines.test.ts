import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  MasonHttpRequest,
  MasonTransport
} from './compositions/build/mason'
import { MasonError } from './errors'
import {
  LIVE_STATES,
  logTail,
  machinesClient,
  PAIR_TIMEOUT_MS,
  READ_RETRIES
} from './machines'
import { fakeMason, TEST_WORK_KEY, testTarget } from './test/fakeMason'

function client(
  transport?: MasonTransport,
  options: { clock?: () => number } = {}
): {
  mason: ReturnType<typeof fakeMason>
  machines: ReturnType<typeof machinesClient>
  slept: number[]
} {
  const mason = fakeMason()
  const slept: number[] = []
  const machines = machinesClient({
    target: testTarget(),
    transport: transport ?? mason.transport,
    sleep: async ms => {
      slept.push(ms)
    },
    pollMs: 1,
    ...options
  })
  return { mason, machines, slept }
}

/** A transport that answers `faults` first (a status, or a dropped connection), then the fake. */
function faulty(
  mason: ReturnType<typeof fakeMason>,
  faults: Array<number | 'drop'>
): { transport: MasonTransport; seen: MasonHttpRequest[] } {
  const seen: MasonHttpRequest[] = []
  return {
    seen,
    transport: async request => {
      seen.push(request)
      const fault = faults.shift()
      if (fault === 'drop')
        throw Object.assign(new Error('socket hang up'), {
          code: 'ECONNRESET'
        })
      if (fault != null)
        return {
          status: fault,
          headers: {},
          body: Buffer.from(JSON.stringify({ error: `gateway ${fault}` }))
        }
      return await mason.transport(request)
    }
  }
}

describe('machinesClient', () => {
  it('sends each route, method and body with the work key', async () => {
    const { mason, machines } = client()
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

  it('sends the pin and a content type only with a body', async () => {
    const seen: MasonHttpRequest[] = []
    const mason = fakeMason()
    const machines = machinesClient({
      target: testTarget({ pin: 'sha256//fixture' }),
      transport: async request => {
        seen.push(request)
        return await mason.transport(request)
      }
    })
    await machines.list()
    await machines.create({ ttlMinutes: 10, purpose: 'p' })
    assert.equal(seen[0].pin, 'sha256//fixture')
    assert.match(
      String(seen[0].pinMismatch),
      /does not match the pin of your work key \(MASON_API_KEY\)$/
    )
    assert.equal(seen[0].headers['content-type'], undefined)
    assert.equal(seen[1].headers['content-type'], 'application/json')
  })

  it('builds the addresses query', async () => {
    const { mason, machines } = client()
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
    const { mason, machines } = client()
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
    const { mason, machines } = client()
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
    const second = client()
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

  it('make throws on destroyed with its reason', async () => {
    const { mason, machines } = client()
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
    const { mason, machines, slept } = client()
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
    const { mason, machines } = client(undefined, {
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
    const { mason, machines } = client(undefined, {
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

  it('retries reads three times on 502, 503, 504 and network failures', async () => {
    const mason = fakeMason()
    const { transport, seen } = faulty(mason, [502, 'drop', 504])
    const { machines, slept } = client(transport)
    assert.deepEqual(await machines.list(), [])
    assert.equal(seen.length, READ_RETRIES + 1)
    assert.equal(slept.length, READ_RETRIES)
    const once = faulty(mason, [503])
    assert.deepEqual(await client(once.transport).machines.list(), [])
    assert.equal(once.seen.length, 2)

    // A fourth failure is answered:
    const more = faulty(mason, [502, 502, 502, 502])
    await assert.rejects(
      client(more.transport).machines.list(),
      (error: Error) => {
        assert.ok(error instanceof MasonError)
        assert.equal(error.status, 502)
        assert.equal(error.sentence, 'gateway 502')
        return true
      }
    )
    assert.equal(more.seen.length, READ_RETRIES + 1)

    const drops = faulty(mason, ['drop', 'drop', 'drop', 'drop'])
    await assert.rejects(
      client(drops.transport).machines.get('tm-aaaaaaaaaa'),
      /socket hang up/
    )
    assert.equal(drops.seen.length, READ_RETRIES + 1)
  })

  it('never repeats a write', async () => {
    const mason = fakeMason()
    for (const fault of [502, 'drop'] as const) {
      const { transport, seen } = faulty(mason, [fault])
      const { machines } = client(transport)
      await assert.rejects(machines.create({ ttlMinutes: 10, purpose: 'p' }))
      await assert.rejects(machines.destroy('tm-aaaaaaaaaa'))
      assert.equal(seen.length, 2)
      assert.deepEqual(
        seen.map(item => item.method),
        ['POST', 'DELETE']
      )
    }
  })

  it("carries Mason's status and sentence in a MasonError", async () => {
    const { mason, machines } = client()
    const theirs = mason.addMachine('another-key')
    await assert.rejects(machines.get(theirs.id), (error: Error) => {
      assert.ok(error instanceof MasonError)
      assert.equal(error.name, 'MasonError')
      assert.equal(error.status, 404)
      assert.equal(error.sentence, `No test machine ${theirs.id}`)
      assert.equal(
        error.message,
        `Mason answered 404: No test machine ${theirs.id}`
      )
      return true
    })
    await assert.rejects(machines.destroy(theirs.id), { status: 404 })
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
      { status: 422, sentence: 'Address pair *.p01.example.test is assigned' }
    )

    // A sentence that is not JSON is read as text:
    const text = machinesClient({
      target: testTarget(),
      transport: async () => ({
        status: 500,
        headers: {},
        body: Buffer.from('upstream broke\n')
      })
    })
    await assert.rejects(text.create({ ttlMinutes: 1, purpose: 'p' }), {
      status: 500,
      sentence: 'upstream broke'
    })
  })

  it('a 2xx with no JSON, or a list that is not one, is a HarnessFault', async () => {
    const answer =
      (body: string): MasonTransport =>
      async () => ({
        status: 200,
        headers: {},
        body: Buffer.from(body)
      })
    await assert.rejects(
      machinesClient({ target: testTarget(), transport: answer('') }).get(
        'tm-aaaaaaaaaa'
      ),
      { name: 'HarnessFault' }
    )
    await assert.rejects(
      machinesClient({
        target: testTarget(),
        transport: answer('{"a":1}')
      }).list(),
      { name: 'HarnessFault' }
    )
    assert.deepEqual(
      await machinesClient({
        target: testTarget(),
        transport: answer('{}')
      }).addresses(),
      []
    )
  })

  it('snapshots: a missing name answers undefined; a taken name is a 409', async () => {
    const { mason, machines } = client()
    assert.equal(await machines.snapshot('none'), undefined)
    const mine = mason.addMachine(TEST_WORK_KEY)
    await machines.takeSnapshot(mine.id, { name: 'taken' })
    await assert.rejects(machines.takeSnapshot(mine.id, { name: 'taken' }), {
      status: 409,
      sentence: 'Snapshot name taken is taken by snap-1'
    })
    const other = await machines.takeSnapshot(mine.id, { mode: 'live' })
    assert.equal(other.mode, 'live')
    const forbidden = machinesClient({
      target: testTarget(),
      transport: async () => ({
        status: 403,
        headers: {},
        body: Buffer.from('{"error":"Forbidden"}')
      })
    })
    await assert.rejects(forbidden.snapshot('x'), { status: 403 })
  })

  it('waitSnapshot waits for available, faults on failed or gone, and times out as a HarnessFault', async () => {
    const { mason, machines } = client()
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
    const slow = client(undefined, { clock: () => (now += 40_000) })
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
