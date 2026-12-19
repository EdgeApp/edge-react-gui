import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { MasonError } from '@edge.app/mason'
import type { ErrorCode } from '@edge.app/mason-types/testing'

import type { EdgeDevice } from '../core/device'
import { devicesClient } from './devices'
import {
  MasonWatch,
  OUTAGE_MS,
  outageOf,
  RELEASE_RIDE_MS,
  rideOut,
  SAFE_CALLS,
  spanOf
} from './masonOutage'
import { fakeMason, testTarget } from './test/fakeMason'

const away = (code: ErrorCode): MasonError => MasonError.of(code, 'away')

function clockAndSleep(): {
  clock: () => number
  sleep: (ms: number) => Promise<void>
  slept: number[]
} {
  let now = 0
  const slept: number[] = []
  return {
    clock: () => now,
    sleep: async ms => {
      slept.push(ms)
      now += ms
    },
    slept
  }
}

describe('masonOutage', () => {
  it('knows an outage by its code or a 503', () => {
    assert.equal(outageOf(away('DAEMON_UNAVAILABLE')), 'DAEMON_UNAVAILABLE')
    assert.equal(outageOf(away('PEER_UNAVAILABLE')), 'PEER_UNAVAILABLE')
    assert.equal(
      outageOf(MasonError.fromResponse(503, '{"error":"engine restarting"}')),
      'HTTP 503'
    )
    // With no body, whether or not a header names the code:
    assert.equal(outageOf(MasonError.fromResponse(503, '')), 'HTTP 503')
    assert.equal(
      outageOf(MasonError.fromResponse(503, '', undefined, 'PEER_UNAVAILABLE')),
      'PEER_UNAVAILABLE'
    )
    assert.equal(
      outageOf(
        MasonError.fromResponse(503, '', undefined, 'CAPTURE_UNAVAILABLE')
      ),
      undefined
    )
    assert.equal(outageOf(MasonError.of('DEVICE_ERROR', 'x')), undefined)
    // A bare 502 or 504 is none:
    for (const status of [502, 504])
      assert.equal(outageOf(MasonError.fromResponse(status, '')), undefined)
    assert.equal(outageOf(undefined), undefined)
  })

  for (const [code, error] of [
    ['DAEMON_UNAVAILABLE', away('DAEMON_UNAVAILABLE')],
    ['PEER_UNAVAILABLE', away('PEER_UNAVAILABLE')],
    ['HTTP_503', MasonError.fromResponse(503, 'away')]
  ] as const) {
    it(`retries a safe call through ${code}, backing off from 2 s`, async () => {
      const time = clockAndSleep()
      const lines: string[] = []
      let tries = 0
      const answer = await rideOut(
        async () => {
          if (++tries < 4) throw error
          return 'listed'
        },
        { ...time, say: line => lines.push(line), what: 'list' }
      )
      assert.equal(answer, 'listed')
      assert.deepEqual(time.slept, [2000, 4000, 8000])
      assert.equal(lines.length, 1)
      assert.match(lines[0], /^list: Mason is away .*retrying for up to 5 min$/)
    })
  }

  it('ends after five minutes with the last outage, and throws any other error at once', async () => {
    const time = clockAndSleep()
    let tries = 0
    await assert.rejects(
      rideOut(async () => {
        tries++
        throw away('PEER_UNAVAILABLE')
      }, time),
      /PEER_UNAVAILABLE/
    )
    assert.equal(
      time.slept.reduce((a, b) => a + b, 0),
      OUTAGE_MS
    )
    assert.deepEqual(
      time.slept.slice(0, 6),
      [2000, 4000, 8000, 16000, 30000, 30000]
    )
    assert.equal(tries, time.slept.length + 1)
    let other = 0
    await assert.rejects(
      rideOut(async () => {
        other++
        throw MasonError.of('COMMAND_FAILED', 'nope')
      }, time),
      /nope/
    )
    assert.equal(other, 1)
  })

  it('rides out a listing outage on the watched client, and never re-sends a step', async () => {
    const fake = fakeMason()
    fake.devices.addPhone({ id: 'phone-1@lab', platform: 'ios' })
    const time = clockAndSleep()
    const client = devicesClient({
      target: testTarget({ key: fake.devices.key }),
      transport: fake.transport,
      sleep: async () => undefined
    })
    const watch = new MasonWatch(client, time)
    let listings = 0
    fake.devices.fail = ({ path }) =>
      path === 'devices' && ++listings <= 8
        ? { status: 503, code: 'PEER_UNAVAILABLE', message: 'relinking' }
        : undefined
    const listed = await watch.client.list()
    assert.equal(listed.length, 1)
    assert.equal(watch.outage(), undefined)
    assert.equal(watch.reason('x'), 'x')
    await watch.client.lease('phone-1@lab', { ttlSec: 60, label: 'l' })
    assert.equal(watch.client.leaseOf('phone-1@lab'), 'lease-1@lab')
    const device = await watch.client.attach('phone-1@lab', {
      platform: 'ios',
      appId: 'a'
    })
    assert.ok((await device.screenshot()).length > 0)
    assert.ok((await device.media.stream({ seconds: 1 })).length > 0)
    await device.stopRecording({ path: 'r' })
    assert.ok((await device.media.artifact('recordings/r.mp4')).length > 0)
    watch.during = 'scenario'
    fake.devices.fail = ({ path }) =>
      path.endsWith('/tapOn')
        ? { status: 503, code: 'PEER_UNAVAILABLE', message: 'relinking' }
        : undefined
    await assert.rejects(device.tapOn({ text: 'Sign in' }), /PEER_UNAVAILABLE/)
    // Sent once by the watch (the transport's own retries keep one request id):
    const taps = fake.devices.seen.filter(row => row.path.endsWith('/tapOn'))
    assert.equal(new Set(taps.map(row => row.requestId)).size, 1)
    assert.deepEqual(watch.outage(), {
      code: 'PEER_UNAVAILABLE',
      call: 'phone-1@lab tapOn',
      during: 'scenario'
    })
    assert.match(
      watch.reason('the tap failed') ?? '',
      /^Mason was away \(PEER_UNAVAILABLE\) during phone-1@lab tapOn, away mid-step, which is not sent again: .*; the scenario: the tap failed$/
    )
  })

  it('never sends any command twice, by its method or by name', async () => {
    const fake = fakeMason()
    fake.devices.addPhone({ id: 'phone-1@lab', platform: 'ios' })
    const client = devicesClient({
      target: testTarget({ key: fake.devices.key }),
      transport: fake.transport,
      sleep: async () => undefined,
      retryMs: []
    })
    await client.lease('phone-1@lab', { ttlSec: 60, label: 'l' })
    const send: Array<[string, (device: EdgeDevice) => Promise<unknown>]> = [
      ['longPressOn', async device => await device.longPressOn({ id: 'row' })],
      ['removeMedia', async device => await device.removeMedia()],
      ['brandNew', async device => await device.command('brandNew', { a: 1 })]
    ]
    for (const [name, run] of send) {
      fake.devices.fail = undefined
      const time = clockAndSleep()
      const watch = new MasonWatch(client, time)
      const device = await watch.client.attach('phone-1@lab', {
        platform: 'ios',
        appId: 'a'
      })
      fake.devices.fail = ({ path }) =>
        path.endsWith(`/${name}`)
          ? { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'restarting' }
          : undefined
      await assert.rejects(run(device), /restarting/)
      const sent = fake.devices.seen.filter(row => row.path.endsWith(name))
      assert.equal(sent.length, 1, name)
      assert.deepEqual(time.slept, [])
      assert.equal(watch.outage()?.call, `phone-1@lab ${name}`)
      assert.match(watch.reason() ?? '', /which is not sent again/)
    }
  })

  it('refuses every call of a device once its scenario has ended, and sends none', async () => {
    const fake = fakeMason()
    fake.devices.addPhone({ id: 'phone-1@lab', platform: 'ios' })
    const client = devicesClient({
      target: testTarget({ key: fake.devices.key }),
      transport: fake.transport,
      sleep: async () => undefined
    })
    await client.lease('phone-1@lab', { ttlSec: 60, label: 'l' })
    const watch = new MasonWatch(client, clockAndSleep())
    const device = await watch.client.attach('phone-1@lab', {
      platform: 'ios',
      appId: 'a'
    })
    await device.tapOn({ text: 'x' })
    watch.ended = true
    fake.devices.seen.length = 0
    const calls: Array<[string, () => Promise<unknown>]> = [
      ['tapOn', async () => await device.tapOn({ text: 'x' })],
      ['brandNew', async () => await device.command('brandNew', { a: 1 })],
      ['artifact', async () => await device.media.artifact('/x.png')],
      ['stream', async () => await device.media.stream({ seconds: 1 })]
    ]
    for (const [name, call] of calls)
      await assert.rejects(call(), {
        name: 'HarnessFault',
        message: `phone-1@lab ${name}: the scenario that sent it has ended`
      })
    assert.deepEqual(fake.devices.seen, [])
    assert.equal(watch.outage(), undefined)
  })

  it('gives up on safe calls once one has outlasted the limit', async () => {
    const time = clockAndSleep()
    const failing = async (): Promise<never> => {
      throw away('DAEMON_UNAVAILABLE')
    }
    const client: any = {
      name: 'x',
      list: failing,
      release: failing,
      leaseOf: () => undefined,
      attach: failing
    }
    const watch = new MasonWatch(client, { ...time, limitMs: 10_000 })
    await assert.rejects(watch.client.list(), /DAEMON_UNAVAILABLE/)
    // The next safe call fails at once:
    const slept = time.slept.length
    await assert.rejects(
      watch.client.attach('a', { platform: 'ios', appId: 'b' }),
      /DAEMON_UNAVAILABLE/
    )
    assert.equal(time.slept.length, slept)
    assert.equal(watch.outage()?.call, 'the devices target list')
    assert.match(watch.reason() ?? '', /still away after 10 s/)
    const plain = new MasonWatch(client, { sleep: time.sleep })
    await assert.rejects(
      plain.client.attach('a', { platform: 'ios', appId: 'b' }),
      /DAEMON_UNAVAILABLE/
    )
    assert.equal(plain.reason('away (DAEMON_UNAVAILABLE)'), plain.reason())
  })

  it('still rides out an outage on a release after another call gave up, on a short limit', async () => {
    const time = clockAndSleep()
    let releases = 0
    let forever = false
    const client: any = {
      name: 'x',
      list: async () => {
        throw away('PEER_UNAVAILABLE')
      },
      release: async () => {
        if (++releases < 3 || forever) throw away('PEER_UNAVAILABLE')
      },
      leaseOf: () => undefined
    }
    const watch = new MasonWatch(client, time)
    await assert.rejects(watch.client.list(), /PEER_UNAVAILABLE/)
    const before = time.slept.length
    await watch.client.release('lease-1@lab')
    assert.equal(releases, 3)
    assert.deepEqual(time.slept.slice(before), [2000, 4000])
    // A release that stays away gives up after RELEASE_RIDE_MS, not five minutes:
    forever = true
    const at = time.slept.reduce((a, b) => a + b, 0)
    await assert.rejects(
      watch.client.release('lease-2@lab'),
      /PEER_UNAVAILABLE/
    )
    assert.equal(time.slept.reduce((a, b) => a + b, 0) - at, RELEASE_RIDE_MS)
    // The first escape (the list, after 5 min) names its own limit:
    assert.match(
      watch.reason() ?? '',
      /during the devices target list, still away after 5 min/
    )
    // A release that escapes first names the 30 s it rode:
    const lone = new MasonWatch(client, clockAndSleep())
    ;(lone as any).gaveUp = true
    await assert.rejects(lone.client.release('lease-3@lab'), /PEER_UNAVAILABLE/)
    assert.match(
      lone.reason() ?? '',
      /during the devices target release, still away after 30 s/
    )
    assert.equal(spanOf(30_000), '30 s')
    assert.equal(spanOf(OUTAGE_MS), '5 min')
    assert.ok(SAFE_CALLS.has('screenSize'))
  })

  it('asks a lease again under an outage with the same request id, and gets the grant back', async () => {
    const fake = fakeMason()
    fake.devices.addPhone({ id: 'phone-1@lab', platform: 'ios' })
    const time = clockAndSleep()
    const client = devicesClient({
      target: testTarget({ key: fake.devices.key }),
      transport: fake.transport,
      sleep: async () => undefined
    })
    // The grant is made, but its answer is lost to the outage four times:
    let lost = 0
    const inner = fake.transport
    fake.transport = async request => {
      const answer = await inner(request)
      if (
        request.url.pathname.endsWith('/leases') &&
        request.method === 'POST' &&
        ++lost <= 4
      )
        return {
          status: 503,
          headers: { 'x-maestro-error-code': 'PEER_UNAVAILABLE' },
          body: Buffer.alloc(0)
        }
      return answer
    }
    const watched = new MasonWatch(
      devicesClient({
        target: testTarget({ key: fake.devices.key }),
        transport: fake.transport,
        sleep: async () => undefined
      }),
      time
    )
    const lease = await watched.client.lease('phone-1@lab', {
      ttlSec: 60,
      label: 'edge-e2e r1'
    })
    assert.equal(lease.id, 'lease-1@lab')
    assert.equal(fake.devices.leases.size, 1)
    const ids = fake.devices.seen
      .filter(row => row.method === 'POST' && row.path === 'leases')
      .map(row => row.requestId)
    assert.ok(ids.length >= 2)
    assert.equal(new Set(ids).size, 1)
    assert.equal(client.leaseOf('phone-1@lab'), undefined)
    // The live listing names it:
    assert.deepEqual(
      (await watched.client.leases()).map(row => row.label),
      ['edge-e2e r1']
    )
  })

  it('counts a 503 with another code as no outage, and records a refused key', async () => {
    assert.equal(
      outageOf(MasonError.of('CAPTURE_UNAVAILABLE', 'no capture')),
      undefined
    )
    assert.equal(outageOf({ status: 503 }), 'HTTP 503')
    const time = clockAndSleep()
    const refused = Object.assign(
      new Error('mason.example.test answered 403'),
      {
        name: 'Blocked'
      }
    )
    const client: any = {
      name: 'x',
      list: async () => {
        throw refused
      },
      release: async () => {
        throw refused
      },
      leaseOf: () => undefined
    }
    const watch = new MasonWatch(client, time)
    await assert.rejects(watch.client.release('l'), /403/)
    assert.equal(watch.refused, undefined)
    await assert.rejects(watch.client.list(), /403/)
    assert.equal(watch.refused, 'mason.example.test answered 403')
  })
})
