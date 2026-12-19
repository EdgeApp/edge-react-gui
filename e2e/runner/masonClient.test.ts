import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import { MasonError } from '@edge.app/mason'
import type { ErrorCode } from '@edge.app/mason-types/testing'

import { claim } from './compositions/cache'
import { Blocked, statusOf } from './errors'
import { masonCliBin } from './masonCli'
import { openMason, outcomeOf } from './masonClient'
import { forgetAll, hide } from './redact'
import { type FakeMason, fakeMason, testTarget } from './test/fakeMason'

const VARIABLES = ['MASON_DAEMON_HOME', 'MASON_CONFIG', 'MASON_CLI_BIN']
const environment = (): Array<string | undefined> =>
  VARIABLES.map(name => process.env[name])

const scratch = (): string => mkdtempSync(join(tmpdir(), 'edge-e2e-client-'))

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
      await masonCliBin({ env: {} })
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
    // It is this run's own failure, so a claim passes it to no waiter:
    const dir = scratch()
    const claiming = async (error: unknown): Promise<boolean> => {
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
    assert.equal(await claiming(forbidden), false)
    assert.equal(await claiming(new Error('the work broke')), true)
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
        `sha256//${Buffer.alloc(32, 7).toString('base64')}`,
        /^Mason's certificate at https:\/\/127\.0\.0\.1:\d+ does not match the pin of your work key \(MASON_API_KEY\)/
      ],
      ['sha256//AAAA', /^the pin of your work key \(MASON_API_KEY\): /]
    ] as const) {
      const wrong = await fake.target({ pin })
      const client = openMason({ target: wrong, home: scratch() })
      await assert.rejects(
        client.devices().catch((error: unknown) => {
          throw outcomeOf(error, { ...of, target: wrong })
        }),
        { name: 'Blocked', message: said }
      )
      await client.close()
    }
    assert.deepEqual(fake.devices.seen, [])
  })
})
