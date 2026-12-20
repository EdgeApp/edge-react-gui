import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import { MasonError } from '@edge.app/mason'
import type { ErrorCode } from '@edge.app/mason-types/testing'

import { claim } from './compositions/cache'
import { Blocked, sentenceOf, statusOf, wireStatusOf } from './errors'
import { masonCliBin } from './masonCli'
import {
  downloadBuild,
  isNotJson,
  type Master,
  openMason,
  openMaster,
  outcomeOf
} from './masonClient'
import { masterAwayOf, outageOf } from './masonOutage'
import { forgetAll, hide } from './redact'
import {
  answerOf,
  type FakeFault,
  type FakeMason,
  fakeMason,
  type FakeMasterOptions,
  TEST_WORK_KEY,
  testTarget,
  WRONG_PIN
} from './test/fakeMason'

const VARIABLES = [
  'MASON_DAEMON_HOME',
  'MASON_CONFIG',
  'MASON_CLI_BIN',
  'MAESTRO_D_CA'
]
const environment = (): Array<string | undefined> =>
  VARIABLES.map(name => process.env[name])

const scratch = (): string => mkdtempSync(join(tmpdir(), 'edge-e2e-client-'))

/** Whether a claim whose work fails with the error passes it to its waiters. */
async function passedOn(error: unknown): Promise<boolean> {
  const dir = scratch()
  await assert.rejects(
    claim(
      { dir, say: () => undefined } as any,
      'a-key',
      { label: 'l', step: 's', waitMs: 1000 },
      async () => {
        throw error
      }
    )
  )
  return existsSync(join(dir, 'claims', 'a-key', 'failed.json'))
}

async function fakeWithPhone(): Promise<FakeMason> {
  const fake = fakeMason()
  fake.devices.addPhone({ id: 'phone-1@lab', platform: 'ios' })
  await fake.target()
  return fake
}

afterEach(() => {
  forgetAll()
})

describe('openMason', () => {
  it('sends nothing until its first call, and remembers the key before it', async () => {
    const fake = await fakeWithPhone()
    const before = environment()
    const client = openMason({ target: await fake.target() })
    assert.equal(hide(`Bearer ${fake.devices.key}`), 'Bearer <hidden>')
    assert.deepEqual(fake.devices.seen, [])
    assert.deepEqual(environment(), before)
    // Closing one that never connected is nothing:
    await client.close()
    assert.deepEqual(fake.devices.seen, [])
  })

  it("keeps Mason's home in the run's directory, with the bundled binary, until it closes", async () => {
    const fake = await fakeWithPhone()
    const before = environment()
    const home = join(scratch(), 'mason-home')
    // The runner may be given a relative run directory:
    const client = openMason({
      target: await fake.target(),
      home: relative(process.cwd(), home)
    })
    const [mason, again] = await Promise.all([
      client.devices(),
      client.devices()
    ])
    assert.equal(mason, again)
    assert.deepEqual(environment(), [
      home,
      join(home, 'config.json'),
      await masonCliBin({ env: {} }),
      undefined
    ])
    const lease = await mason.lease({
      device: 'phone-1@lab',
      ttlSec: 60,
      attach: false
    })
    assert.ok(existsSync(join(home, 'leases.json')))
    // One connect, though two calls asked for it at once:
    assert.equal(
      fake.devices.seen.filter(row => row.path === 'status').length,
      1
    )
    // Closing ends a lease still held, and leaves the home to the run:
    assert.ok(lease.lease != null)
    await client.close()
    assert.equal(fake.devices.leases.size, 0)
    assert.ok(existsSync(home))
    assert.deepEqual(environment(), before)
  })

  it('has a temporary home with no run, removed at the close, and puts back what was set', async () => {
    const fake = await fakeWithPhone()
    const own = process.env.MASON_CONFIG
    process.env.MASON_CONFIG = '/a/config.json'
    try {
      const client = openMason({ target: await fake.target() })
      assert.equal((await (await client.devices()).devices()).length, 1)
      const home = process.env.MASON_DAEMON_HOME ?? ''
      assert.ok(existsSync(home))
      assert.ok(home.startsWith(tmpdir()))
      await client.close()
      assert.equal(existsSync(home), false)
      assert.equal(process.env.MASON_CONFIG, '/a/config.json')
    } finally {
      if (own == null) delete process.env.MASON_CONFIG
      else process.env.MASON_CONFIG = own
    }
  })

  it("connects with its pin whatever CA the caller's environment names, and puts it back", async () => {
    const own = process.env.MAESTRO_D_CA
    process.env.MAESTRO_D_CA = '/a/ca-that-is-gone.pem'
    try {
      const fake = await fakeWithPhone()
      const client = openMason({ target: await fake.target() })
      assert.equal((await (await client.devices()).devices()).length, 1)
      assert.equal(process.env.MAESTRO_D_CA, undefined)
      await client.close()
      assert.equal(process.env.MAESTRO_D_CA, '/a/ca-that-is-gone.pem')
    } finally {
      if (own == null) delete process.env.MAESTRO_D_CA
      else process.env.MAESTRO_D_CA = own
    }
  })

  it('connects nothing once it is closed, and its refusal is no outage', async () => {
    const fake = await fakeWithPhone()
    const before = environment()
    const client = openMason({ target: await fake.target() })
    await client.devices()
    await client.close()
    const sent = fake.devices.seen.length
    await assert.rejects(client.devices(), (error: unknown) => {
      assert.match(String(error), /the Mason client is closed/)
      assert.equal(outageOf(error), undefined)
      return true
    })
    assert.equal(fake.devices.seen.length, sent)
    assert.deepEqual(environment(), before)
  })

  it('blocks on a missing binary before any request, and leaves no home', async () => {
    const fake = await fakeWithPhone()
    const before = environment()
    const home = join(scratch(), 'mason-home')
    const client = openMason({
      target: await fake.target(),
      home,
      env: { MASON_CLI_BIN: join(scratch(), 'none') }
    })
    await assert.rejects(client.devices(), {
      name: 'Blocked',
      message: /^MASON_CLI_BIN names .*, which is no file$/
    })
    assert.deepEqual(fake.devices.seen, [])
    assert.deepEqual(environment(), before)
    assert.equal(existsSync(home), false)
  })

  it('connects again after a connect that failed', async () => {
    const fake = await fakeWithPhone()
    let left = 1
    fake.devices.fail = ({ path }) =>
      path === 'status' && left-- > 0
        ? { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'restarting' }
        : undefined
    const home = scratch()
    const client = openMason({ target: await fake.target(), home })
    await assert.rejects(client.devices(), /restarting/)
    assert.equal((await (await client.devices()).devices()).length, 1)
    await client.close()
    assert.deepEqual(readdirSync(home), [])
  })
})

describe('outcomeOf', () => {
  const target = testTarget()
  const of = { target, call: 'the list', permission: 'testDevices.read' }
  const response = (
    status: number,
    body: unknown,
    header?: ErrorCode
  ): MasonError =>
    MasonError.fromResponse(status, JSON.stringify(body), undefined, header)

  it("blocks a 401 and a node's 403, naming the call, the key and the permission", async () => {
    const refused = outcomeOf(response(401, { error: 'Sign in' }), of)
    assert.ok(refused instanceof Blocked)
    assert.equal(
      refused.message,
      'mason.example.test answered 401 to the list: your work key (MASON_API_KEY) needs testDevices.read (Sign in)'
    )
    const forbidden = outcomeOf(response(403, { error: 'Not yours' }), {
      ...of,
      permission: 'testDevices.lease'
    })
    assert.ok(forbidden instanceof Blocked)
    assert.match(forbidden.message, /answered 403 .*needs testDevices\.lease/)
    // So does a 403 with no body, which a proxy may send:
    const empty = outcomeOf(MasonError.fromResponse(403, ''), of)
    assert.ok(empty instanceof Blocked)
    assert.match(empty.message, /answered 403 .*needs testDevices\.read$/)
    // It is this run's own failure, so a claim passes it to no waiter:
    assert.equal(await passedOn(forbidden), false)
    assert.equal(await passedOn(new Error('the work broke')), true)
  })

  it("passes an engine's FORBIDDEN and any other failure through", () => {
    const engine = response(
      403,
      { ok: false, error: { code: 'FORBIDDEN', message: 'not your lease' } },
      'FORBIDDEN'
    )
    assert.equal(outcomeOf(engine, of), engine)
    assert.equal(statusOf(engine), 'harness-error')
    for (const error of [
      MasonError.of('DEVICE_IN_USE', 'held'),
      response(502, { error: 'gateway' }),
      new Error('something'),
      undefined
    ])
      assert.equal(outcomeOf(error, of), error)
  })

  it('blocks a certificate that does not match the pin, before any request byte', async () => {
    const fake = await fakeWithPhone()
    for (const [pin, said] of [
      [
        WRONG_PIN,
        /^Mason's certificate at https:\/\/127\.0\.0\.1:\d+ does not match the pin of your work key \(MASON_API_KEY\)/
      ],
      ['sha256//AAAA', /^the pin of your work key \(MASON_API_KEY\): /]
    ] as const) {
      const wrong = await fake.target({ pin })
      const client = openMason({ target: wrong, home: scratch() })
      const outcome = await client.devices().then(
        () => undefined,
        (error: unknown) => outcomeOf(error, { ...of, target: wrong })
      )
      assert.ok(outcome instanceof Blocked)
      assert.match(outcome.message, said)
      assert.equal(await passedOn(outcome), false)
      await client.close()
    }
    assert.deepEqual(fake.devices.seen, [])
  })
})

describe('a key no header can carry', () => {
  it('blocks, naming the key that was refused, on either client', async () => {
    const fake = await fakeWithPhone()
    const key = `${TEST_WORK_KEY}\nand more`
    const target = await fake.target({ key })
    const of = { target, call: 'the list', permission: 'testDevices.read' }
    const said =
      /^your work key \(MASON_API_KEY\): it holds a character that no header can carry/
    const client = openMason({ target, home: scratch() })
    const master = openMaster({ target })
    for (const call of [
      client.devices(),
      master.call(async mason => await mason.projects.list())
    ]) {
      const outcome = await call.then(
        () => undefined,
        (error: unknown) => outcomeOf(error, of)
      )
      assert.ok(outcome instanceof Blocked)
      assert.match(outcome.message, said)
      assert.ok(!outcome.message.includes(TEST_WORK_KEY))
      assert.equal(await passedOn(outcome), false)
    }
    await client.close()
    assert.deepEqual(fake.requests, [])
    assert.deepEqual(fake.devices.seen, [])
  })
})

describe('openMaster', () => {
  const refusal = (status: number): FakeFault =>
    answerOf(status, JSON.stringify({ error: `said at ${status}` }))

  /** What a list of projects fails with, on a master that meets `fault`. */
  async function failureOf(
    fault: FakeFault | undefined,
    options: FakeMasterOptions = {}
  ): Promise<{ error: Error; master: Master }> {
    const fake = fakeMason()
    fake.fault = () => fault
    const master = await fake.master({ retryDelays: [], ...options })
    try {
      await master.call(async client => await client.projects.list())
    } catch (error) {
      return { error: error as Error, master }
    }
    assert.fail('the master answered')
  }

  it('sends nothing until its first call, and can be closed before it', async () => {
    const fake = fakeMason()
    const target = await fake.target()
    const unused = openMaster({ target, key: 'test-other-key-0003' })
    assert.equal(hide('test-other-key-0003'), '<hidden>')
    unused.close()
    assert.equal(fake.requests.length, 0)
    const master = openMaster({ target })
    await master.call(async client => await client.runs.list())
    assert.equal(fake.requests[0].authorization, `Bearer ${TEST_WORK_KEY}`)
    master.close()
    await assert.rejects(
      master.call(async client => await client.runs.list()),
      /closed/
    )
  })

  it("records the status the master answered, with Mason's sentence", async () => {
    for (const status of [400, 401, 403, 404, 409, 422, 503]) {
      const { error } = await failureOf(refusal(status))
      assert.equal(error.name, 'MasonError')
      assert.equal(wireStatusOf(error), status)
      assert.equal(sentenceOf(error), `said at ${status}`)
      assert.equal(error.message, `Mason answered ${status}: said at ${status}`)
    }
    assert.equal(
      masterAwayOf((await failureOf(refusal(503))).error),
      'HTTP 503'
    )
    assert.equal(masterAwayOf((await failureOf(refusal(404))).error), undefined)
  })

  it("blocks a refused key, as this run's own failure", async () => {
    for (const status of [401, 403]) {
      const { error, master } = await failureOf(refusal(status))
      const outcome = outcomeOf(error, {
        target: master.target,
        call: 'the project list',
        permission: 'projects.read'
      })
      assert.ok(outcome instanceof Blocked)
      assert.equal(
        outcome.message,
        `127.0.0.1 answered ${status} to the project list: your work key (MASON_API_KEY) needs projects.read (said at ${status})`
      )
      assert.equal(await passedOn(outcome), false)
    }
  })

  it(
    'records no status for a call the master never answered',
    { timeout: 10_000 },
    async () => {
      const signal = AbortSignal.timeout(100)
      const cases: Array<
        [string, FakeFault | undefined, FakeMasterOptions, string | undefined]
      > = [
        ['a reset connection', 'drop', {}, 'ECONNRESET'],
        ['a lost answer', 'lose', {}, 'ECONNRESET'],
        ['the time limit', 'silent', { limitMs: 100 }, 'ETIMEDOUT'],
        ['an abort', 'silent', { signal }, undefined],
        [
          'a certificate no CA signed',
          undefined,
          { target: { pin: undefined } },
          undefined
        ],
        [
          'a pin mismatch',
          undefined,
          {
            target: { pin: WRONG_PIN }
          },
          undefined
        ]
      ]
      for (const [what, fault, options, away] of cases) {
        const { error } = await failureOf(fault, options)
        assert.equal(wireStatusOf(error), undefined, what)
        assert.equal(masterAwayOf(error), away, what)
        assert.notEqual(statusOf(error), 'blocked', what)
      }
    }
  )

  it('records no status for a download that stalled', async () => {
    const fake = fakeMason()
    fake.fault = () => 'silent'
    const master = await fake.master({ retryDelays: [] })
    const file = join(scratch(), 'a.ipa')
    await assert.rejects(
      master.call(
        async client => await client.builds.download(1, file, { stallMs: 50 })
      ),
      (error: unknown) => {
        assert.equal(wireStatusOf(error), undefined)
        return true
      }
    )
    await assert.rejects(
      downloadBuild(master, 1, file, { timeoutMs: 60_000, stallMs: 50 }),
      { name: 'HarnessFault' }
    )
  })

  it('says a 2xx that is not JSON is one, quoting none of it', async () => {
    const { error } = await failureOf(answerOf(200, 'a page'))
    assert.equal(isNotJson(error), true)
    assert.equal(masterAwayOf(error), undefined)
    assert.equal(statusOf(error), 'harness-error')
    assert.ok(!error.message.includes('a page'))
    const { error: plain } = await failureOf(refusal(500))
    assert.equal(isNotJson(plain), false)
    assert.equal(isNotJson(new Error('x: the answer is not JSON')), false)
  })
})
