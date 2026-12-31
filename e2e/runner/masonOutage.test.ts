import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import { MasonError } from '@edge.app/mason'
import type { ErrorCode } from '@edge.app/mason-types/testing'

import type { EdgeDevice } from '../core/device'
import { type DevicesClient, devicesClient } from './devices'
import { Blocked, statusOf } from './errors'
import {
  MasonWatch,
  networkCode,
  OUTAGE_MS,
  outageOf,
  RELEASE_RIDE_MS,
  rideOut,
  SAFE_CALLS,
  spanOf
} from './masonOutage'
import { type FakeMason, fakeMason, WRONG_PIN } from './test/fakeMason'

const away = (code: ErrorCode): MasonError => MasonError.of(code, 'away')

const IOS = 'phone-1@lab'
const open: DevicesClient[] = []

afterEach(async () => {
  for (const client of open.splice(0)) await client.close()
})

/** A devices client on a fake Mason with one iPhone. */
async function setup(): Promise<{ fake: FakeMason; client: DevicesClient }> {
  const fake = fakeMason()
  fake.devices.addPhone({ id: IOS, platform: 'ios' })
  const client = devicesClient({ target: await fake.target() })
  open.push(client)
  return { fake, client }
}

/** Answers `times` requests of a kind as Mason away, which the library does not send again. */
const awayFor = (
  fake: FakeMason,
  times: number,
  match: (request: { method: string; path: string }) => boolean
): void => {
  let left = times
  fake.devices.fail = request =>
    match(request) && left-- > 0
      ? { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'restarting' }
      : undefined
}

/** A failure as the library makes it for a lost connection or a refused one. */
const lost = (cause: unknown): MasonError =>
  Object.assign(MasonError.of('DAEMON_UNAVAILABLE', 'mason: no answer'), {
    cause
  })

const coded = (code: string): Error =>
  Object.assign(new Error(`connect ${code}`), { code })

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
  it('knows an outage by its code or a bare 502, 503 or 504', () => {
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
    // A gateway's bare 502 or 504 is one, and the engine's own code is not:
    for (const status of [502, 504])
      for (const body of ['', '<html>gateway</html>'])
        assert.equal(
          outageOf(MasonError.fromResponse(status, body)),
          `HTTP ${status}`
        )
    assert.equal(outageOf(MasonError.fromResponse(500, '')), undefined)
    assert.equal(outageOf(undefined), undefined)
  })

  it('rides a lost connection, and fails at once on what waiting does not mend', () => {
    for (const code of [
      'ECONNRESET',
      'ECONNREFUSED',
      'ETIMEDOUT',
      'EHOSTUNREACH',
      'EAI_AGAIN'
    ])
      assert.equal(outageOf(lost(coded(code))), code)
    // An unknown host, a refused certificate and any other cause:
    assert.equal(networkCode(lost(coded('ENOTFOUND'))), 'ENOTFOUND')
    for (const cause of [
      coded('ENOTFOUND'),
      coded('DEPTH_ZERO_SELF_SIGNED_CERT'),
      coded('CERT_HAS_EXPIRED'),
      new Error('something else')
    ])
      assert.equal(outageOf(lost(cause)), undefined, String(cause))
  })

  it("reads the library's own time limits as ETIMEDOUT, and a caller's abort as none", () => {
    // The messages of @edge.app/mason's transport.js:
    for (const message of [
      'no response within 120000ms',
      'no free connection within 120000ms'
    ])
      assert.equal(networkCode(lost(new Error(message))), 'ETIMEDOUT', message)
    assert.equal(
      networkCode(
        MasonError.of(
          'DAEMON_UNAVAILABLE',
          'https://mason.example.test did not finish the TLS handshake within 120000ms'
        )
      ),
      'ETIMEDOUT'
    )
    const aborted = Object.assign(MasonError.of('INTERRUPTED', 'aborted'), {
      cause: coded('ECONNRESET')
    })
    assert.equal(networkCode(aborted), undefined)
    assert.equal(outageOf(aborted), undefined)
    assert.equal(networkCode(new Error('fetch failed')), 'ECONNRESET')
  })

  it('reads no outage in the words of an answer Mason gave a code', async () => {
    const said = (status: number, code: string, message: string): MasonError =>
      MasonError.fromResponse(
        status,
        JSON.stringify({ error: { code, message } })
      )
    for (const words of [
      'Element not found: "fetch failed"',
      'no response within 5000ms',
      'no free connection within 5000ms',
      'it did not finish the TLS handshake within 5000ms',
      'driver: socket hang up'
    ])
      for (const error of [
        said(422, 'COMMAND_FAILED', words),
        said(502, 'DEVICE_ERROR', words),
        said(500, 'INTERNAL', words)
      ]) {
        assert.equal(networkCode(error), undefined, error.message)
        assert.equal(outageOf(error), undefined, error.message)
      }
    // So a step that fails on such text is the app's, and no outage:
    const { fake, client } = await setup()
    await client.lease(IOS, { ttlSec: 60, label: 'l' })
    const time = clockAndSleep()
    const watch = new MasonWatch(client, time)
    const device = await watch.client.attach(IOS, {
      platform: 'ios',
      appId: 'a'
    })
    fake.devices.fail = ({ path }) =>
      path.endsWith('/assertVisible')
        ? {
            status: 422,
            code: 'COMMAND_FAILED',
            message: "'fetch failed' is not visible"
          }
        : path.includes('/hierarchy')
        ? { status: 502, code: 'DEVICE_ERROR', message: 'socket hang up' }
        : undefined
    await assert.rejects(
      device.assertVisible({ text: 'fetch failed' }),
      (error: unknown) => statusOf(error) === 'failed'
    )
    // Nor is a read that meets one sent again:
    await assert.rejects(device.hierarchy(), /socket hang up/)
    assert.equal(
      fake.devices.seen.filter(row => row.path.includes('/hierarchy')).length,
      1
    )
    assert.deepEqual(time.slept, [])
    assert.equal(watch.outage(), undefined)
  })

  it('blocks at once on a wrong pin and on a missing binary, riding nothing', async () => {
    const fake = fakeMason()
    const target = await fake.target()
    for (const [options, said] of [
      [{ target: { ...target, pin: WRONG_PIN } }, /does not match the pin/],
      [
        { target, env: { MASON_CLI_BIN: join(tmpdir(), 'edge-e2e-no-mason') } },
        /^MASON_CLI_BIN names /
      ]
    ] as const) {
      const client = devicesClient(options)
      open.push(client)
      const time = clockAndSleep()
      const watch = new MasonWatch(client, time)
      await assert.rejects(watch.client.list(), {
        name: 'Blocked',
        message: said
      })
      assert.deepEqual(time.slept, [])
      assert.equal(watch.outage(), undefined)
      assert.match(watch.refused ?? '', said)
    }
    assert.deepEqual(fake.devices.seen, [])
  })

  it('sends a lease no more once its signal is aborted, but still lets leases go', async () => {
    const { fake, client } = await setup()
    const stop = new AbortController()
    awayFor(fake, 100, ({ path }) => path === 'leases')
    let sleeps = 0
    const watch = new MasonWatch(client, {
      sleep: async () => {
        if (++sleeps > 1) {
          // The cleanup's listing, once the engine is back:
          fake.devices.fail = undefined
          return
        }
        stop.abort(new Error('stopped'))
        await new Promise<void>(() => {})
      },
      signal: stop.signal
    })
    await assert.rejects(
      watch.mason.lease({ device: IOS, ttlSec: 60, holder: 'h' }),
      /^Error: stopped$/
    )
    const asked = fake.devices.seen.filter(
      row => row.method === 'POST' && row.path === 'leases'
    )
    assert.equal(asked.length, 1)
    // The signal's reason is no outage of Mason's:
    assert.equal(watch.outage(), undefined)
    assert.deepEqual(await watch.client.leases(), [])
  })

  it('sends no renewal once the lease is let go, even one riding an outage', async () => {
    const { fake, client } = await setup()
    const time = clockAndSleep()
    let wake: () => void = () => undefined
    let asleep: () => void = () => undefined
    const sleeping = new Promise<void>(resolve => {
      asleep = resolve
    })
    const watch = new MasonWatch(client, {
      clock: time.clock,
      sleep: async () => {
        asleep()
        await new Promise<void>(resolve => {
          wake = resolve
        })
      }
    })
    const handle = await watch.mason.lease({
      device: IOS,
      ttlSec: 60,
      holder: 'l'
    })
    const renewals = (): number =>
      fake.devices.seen.filter(row => row.path.endsWith('/renew')).length
    // The release fails for good, so the lease stays the client's:
    fake.devices.fail = ({ method, path }) =>
      path.endsWith('/renew')
        ? { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'restarting' }
        : method === 'DELETE'
        ? { status: 500, code: 'INTERNAL', message: 'broken' }
        : undefined
    const renewing = assert.rejects(
      handle.renew({ ttlSec: 60 }),
      /the lease .* was let go/
    )
    await sleeping
    assert.equal(renewals(), 1)
    await assert.rejects(handle.release(), /broken/)
    fake.devices.fail = undefined
    wake()
    await renewing
    assert.equal(renewals(), 1)
    assert.equal(watch.outage(), undefined)
    await handle.release()
    assert.equal(fake.devices.leases.size, 0)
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
    const { fake, client } = await setup()
    const time = clockAndSleep()
    const watch = new MasonWatch(client, time)
    // The connect is ridden too, in the first call:
    awayFor(fake, 3, ({ path }) => path === 'status' || path === 'devices')
    assert.equal((await watch.client.list()).length, 1)
    assert.deepEqual(time.slept, [2000, 4000, 8000])
    assert.equal(watch.outage(), undefined)
    assert.equal(watch.reason('x'), 'x')
    const { id } = await watch.client.lease(IOS, { ttlSec: 60, label: 'l' })
    assert.equal(watch.client.leaseOf(IOS), id)
    const device = await watch.client.attach(IOS, {
      platform: 'ios',
      appId: 'a'
    })
    assert.ok((await device.screenshot()).length > 0)
    assert.ok((await device.media.stream({ seconds: 0.1 })).length > 0)
    await device.stopRecording({ path: 'r' })
    assert.ok((await device.media.artifact('recordings/r.mp4')).length > 0)
    watch.during = 'scenario'
    awayFor(fake, 1, ({ path }) => path.endsWith('/tapOn'))
    await assert.rejects(
      device.tapOn({ text: 'Sign in' }),
      /DAEMON_UNAVAILABLE/
    )
    assert.deepEqual(watch.outage(), {
      code: 'DAEMON_UNAVAILABLE',
      call: 'phone-1@lab tapOn',
      during: 'scenario'
    })
    assert.match(
      watch.reason('the tap failed') ?? '',
      /^Mason was away \(DAEMON_UNAVAILABLE\) during phone-1@lab tapOn, away mid-step, which is not sent again: .*; the scenario: the tap failed$/
    )
  })

  it('never sends any command or an install twice, by its method or by name', async () => {
    const { fake, client } = await setup()
    await client.lease(IOS, { ttlSec: 60, label: 'l' })
    const app = join(mkdtempSync(join(tmpdir(), 'edge-e2e-outage-')), 'a.ipa')
    writeFileSync(app, 'an app')
    const send: Array<
      [string, string, (d: EdgeDevice, w: MasonWatch) => Promise<unknown>]
    > = [
      [
        'longPressOn',
        'phone-1@lab longPressOn',
        async device => await device.longPressOn({ id: 'row' })
      ],
      [
        'removeMedia',
        'phone-1@lab removeMedia',
        async device => await device.removeMedia()
      ],
      [
        'brandNew',
        'phone-1@lab brandNew',
        async device => await device.command('brandNew', { a: 1 })
      ],
      [
        'apps',
        'the devices target install',
        async (_device, watch) => await watch.client.install(IOS, { app })
      ]
    ]
    for (const [end, call, run] of send) {
      fake.devices.fail = undefined
      const time = clockAndSleep()
      const watch = new MasonWatch(client, time)
      // As the harness attaches:
      const device = watch.edgeDevice(
        await watch.mason.attach({ device: IOS, platform: 'ios', appId: 'a' })
      )
      awayFor(fake, 9, ({ path }) => path.endsWith(`/${end}`))
      await assert.rejects(run(device, watch), /restarting/)
      const sent = fake.devices.seen.filter(row => row.path.endsWith(end))
      assert.equal(sent.length, 1, end)
      assert.deepEqual(time.slept, [])
      assert.equal(watch.outage()?.call, call)
      assert.match(watch.reason() ?? '', /which is not sent again/)
    }
  })

  it('rides a lease, a renewal, an attach, an uninstall and a release through the watched view', async () => {
    const { fake, client } = await setup()
    const time = clockAndSleep()
    const watch = new MasonWatch(client, time)
    awayFor(fake, 2, ({ method }) => method === 'POST')
    const handle = await watch.mason.lease({
      device: IOS,
      ttlSec: 60,
      holder: 'edge-e2e r1'
    })
    assert.equal(handle.id, IOS)
    assert.deepEqual(time.slept, [2000, 4000])
    // The lease is the client's own, however it was taken:
    assert.equal(client.leaseOf(IOS), handle.lease.id)
    const app = join(mkdtempSync(join(tmpdir(), 'edge-e2e-outage-')), 'a.ipa')
    writeFileSync(app, 'an app')
    await client.install(IOS, { app })
    awayFor(fake, 2, ({ path }) => path.endsWith('/renew'))
    assert.equal((await handle.renew({ ttlSec: 120 })).ttlSec, 120)
    assert.equal((await client.renew(handle.lease.id, 90)).ttlSec, 90)
    awayFor(fake, 2, ({ path }) => path.endsWith('/attach'))
    const attached = await watch.mason.attach({
      device: IOS,
      platform: 'ios',
      appId: 'a'
    })
    assert.equal(attached.id, IOS)
    awayFor(fake, 2, ({ path }) => path.includes('/apps/'))
    await watch.client.uninstall(IOS, { appId: 'a' })
    assert.equal(fake.devices.uninstalls.length, 1)
    // A connection lost after the uninstall ran: it is sent again.
    let drops = 0
    fake.devices.fail = undefined
    fake.devices.lose = ({ method }) => method === 'DELETE' && ++drops === 1
    await watch.client.uninstall(IOS, { appId: 'a' })
    assert.equal(fake.devices.uninstalls.length, 3)
    await watch.mason.detach(IOS)
    assert.equal((await watch.mason.devices()).length, 1)
    assert.deepEqual(
      (await watch.mason.leases()).map(row => row.label),
      ['edge-e2e r1']
    )
    awayFor(fake, 2, ({ method }) => method === 'DELETE')
    await handle.release()
    assert.equal(client.leaseOf(IOS), undefined)
    assert.equal(fake.devices.leases.size, 0)
    // One already gone is released:
    await watch.mason.release(handle.lease.id)
    assert.equal(watch.outage(), undefined)
  })

  it('refuses every call of a scenario’s device once it has ended, and sends none', async () => {
    const { fake, client } = await setup()
    await client.lease(IOS, { ttlSec: 60, label: 'l' })
    const watch = new MasonWatch(client, clockAndSleep())
    const app = { platform: 'ios', appId: 'a' }
    // The one the runner attached for itself, and the one the harness hands
    // a spec:
    const own = await watch.client.attach(IOS, app)
    const device = watch.edgeDevice(
      await watch.mason.attach({ device: IOS, ...app })
    )
    await device.tapOn({ text: 'x' })
    watch.ended = true
    fake.devices.seen.length = 0
    const calls: Array<[string, () => Promise<unknown>]> = [
      ['tapOn', async () => await device.tapOn({ text: 'x' })],
      ['brandNew', async () => await device.command('brandNew', { a: 1 })],
      ['artifact', async () => await device.media.artifact('x.png')],
      ['stream', async () => await device.media.stream({ seconds: 1 })]
    ]
    for (const [name, call] of calls)
      await assert.rejects(call(), {
        name: 'HarnessFault',
        message: `${IOS} ${name}: the scenario that sent it has ended`
      })
    assert.deepEqual(fake.devices.seen, [])
    assert.equal(watch.outage(), undefined)
    // The runner's own go on, on that device and on a fresh attach:
    await own.tapOn({ text: 'x' })
    const again = await watch.client.attach(IOS, app)
    await again.tapOn({ text: 'x' })
  })

  it('takes the phones over: waits for the call in flight, and sends no retry', async () => {
    const { client } = await setup()
    await client.lease(IOS, { ttlSec: 60, label: 'l' })
    let sleeping = (): void => {}
    const slept = new Promise<void>(resolve => {
      sleeping = resolve
    })
    let wake = (): void => {}
    const watch = new MasonWatch(client, {
      sleep: async () => {
        sleeping()
        await new Promise<void>(resolve => {
          wake = resolve
        })
      }
    })
    const handle = await client.attachDevice({ device: IOS, appId: 'a' })
    let land = (): void => {}
    const sent: string[] = []
    const raw: any = {
      tapOn: async () => {
        sent.push('tapOn')
        await new Promise<void>(resolve => {
          land = resolve
        })
      },
      hierarchy: async () => {
        sent.push('hierarchy')
        throw away('DAEMON_UNAVAILABLE')
      }
    }
    const device = watch.device(IOS, { ...raw, media: {} }, true)
    const riding = device.hierarchy()
    await slept
    const tapping = device.tapOn({ text: 'x' })
    let isOver = false
    const { client: given, idle } = watch.takeOver()
    const taking = idle.then(() => {
      isOver = true
    })
    await assert.rejects(device.tapOn({ text: 'y' }), /has ended/)
    assert.equal(isOver, false)
    land()
    await tapping
    await taking
    wake()
    await assert.rejects(riding, /hierarchy: the scenario that sent it has/)
    assert.deepEqual(sent, ['hierarchy', 'tapOn'])
    assert.equal(watch.outage(), undefined)
    await given.edgeDevice(handle).tapOn({ text: 'x' })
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
    const lines: string[] = []
    const lone = new MasonWatch(client, {
      ...clockAndSleep(),
      say: line => lines.push(line)
    })
    ;(lone as any).gaveUp = true
    await assert.rejects(lone.client.release('lease-3@lab'), /PEER_UNAVAILABLE/)
    assert.match(
      lone.reason() ?? '',
      /during the devices target release, still away after 30 s/
    )
    assert.equal(lines.length, 1)
    assert.match(lines[0], /; retrying for up to 30 s$/)
    assert.equal(spanOf(30_000), '30 s')
    assert.equal(spanOf(OUTAGE_MS), '5 min')
    assert.ok(SAFE_CALLS.has('screenSize'))
  })

  it('starts the scenario afresh after a setup that recovered, whatever is still in flight', async () => {
    const time = clockAndSleep()
    const lines: string[] = []
    let down = true
    let lists = 0
    let settle: (error?: Error) => void = () => undefined
    const client: any = {
      name: 'x',
      detach: async () => {
        throw away('DAEMON_UNAVAILABLE')
      },
      list: async () => {
        lists++
        if (down) throw away('DAEMON_UNAVAILABLE')
        return []
      },
      install: async () => {
        throw away('PEER_UNAVAILABLE')
      },
      lease: async () => ({ id: 'l-1', device: IOS }),
      renew: async () => {
        await new Promise<void>((resolve, reject) => {
          settle = error => {
            if (error == null) resolve()
            else reject(error)
          }
        })
      },
      leaseOf: () => undefined
    }
    // No limit to ride, so a renewal fails at its first answer:
    const watch = new MasonWatch(client, {
      ...time,
      limitMs: 0,
      say: line => lines.push(line)
    })
    const handle = await watch.mason.lease({
      device: IOS,
      ttlSec: 60,
      holder: 'l'
    })
    // A detach that setup passes over gives up, and the next call fails at once:
    watch.during = 'launch'
    await assert.rejects(watch.client.detach(IOS))
    assert.equal((watch as any).gaveUp, true)
    assert.equal(watch.outage()?.during, 'launch')
    const renewals = [0, 1].map(() => {
      const renewing = handle.renew({ ttlSec: 60 })
      return { renewing, settle }
    })
    watch.startScenario()
    assert.equal(watch.outage(), undefined)
    assert.equal(watch.reason('its own'), 'its own')
    assert.equal((watch as any).gaveUp, false)
    assert.equal(
      lines.filter(line => line.includes('which recovered')).length,
      1
    )

    // Setup's renewal fails in the scenario: said, and nothing recorded.
    renewals[0].settle(away('PEER_UNAVAILABLE'))
    await assert.rejects(renewals[0].renewing, /PEER_UNAVAILABLE/)
    assert.equal(watch.outage(), undefined)
    assert.equal((watch as any).gaveUp, false)
    assert.match(
      lines[lines.length - 1],
      /^Mason was away \(PEER_UNAVAILABLE\) during the devices target renew in setup \(launch\)/
    )

    // The scenario's own outage is recorded, and setup's renewal landing
    // after it clears nothing:
    await assert.rejects(watch.client.install(IOS, { app: 'a' }))
    renewals[1].settle()
    await renewals[1].renewing
    const own = {
      code: 'PEER_UNAVAILABLE',
      call: 'the devices target install',
      during: 'scenario'
    }
    assert.deepEqual(watch.outage(), own)

    // With a limit to ride, the scenario's safe calls ride it again:
    const riding = new MasonWatch(client, {
      ...time,
      sleep: async ms => {
        await time.sleep(ms)
        if (riding.during === 'scenario') down = false
      }
    })
    await assert.rejects(riding.client.list())
    const before = lists
    await assert.rejects(riding.client.list())
    assert.equal(lists, before + 1)
    riding.startScenario()
    assert.deepEqual(await riding.client.list(), [])
    assert.equal(lists, before + 3)
    assert.equal(riding.outage(), undefined)
  })

  it('keeps a block that setup met', async () => {
    const watch = new MasonWatch(
      {
        name: 'x',
        list: async () => {
          throw new Blocked('a refused key')
        }
      } as any,
      clockAndSleep()
    )
    await assert.rejects(watch.client.list(), /a refused key/)
    watch.startScenario()
    assert.equal(watch.refused, 'a refused key')
  })

  it('rides one outage once at the end of a run: a release that gives up shortens the rest', async () => {
    const time = clockAndSleep()
    const failing = async (): Promise<never> => {
      throw away('DAEMON_UNAVAILABLE')
    }
    const client: any = {
      name: 'x',
      install: failing,
      release: failing,
      leases: failing,
      leaseOf: () => undefined
    }
    const watch = new MasonWatch(client, time)
    // A step met the outage, and is not sent again:
    await assert.rejects(watch.client.install('a', { app: 'b' }))
    assert.deepEqual(time.slept, [])
    const ridden = async (call: Promise<unknown>): Promise<number> => {
      const from = time.clock()
      await assert.rejects(call, /DAEMON_UNAVAILABLE/)
      return time.clock() - from
    }
    assert.equal(await ridden(watch.client.release('l-1')), OUTAGE_MS)
    assert.equal(await ridden(watch.client.release('l-2')), RELEASE_RIDE_MS)
    assert.equal(await ridden(watch.client.leases()), RELEASE_RIDE_MS)
    assert.equal(watch.outage()?.call, 'the devices target install')
  })

  it('asks a lease again under an outage with the same request id, and gets the grant back', async () => {
    const { fake, client } = await setup()
    // The grant is made, but its answer is lost for longer than the library's
    // own retries:
    let lostAnswers = 0
    fake.devices.lose = ({ method, path }) =>
      method === 'POST' && path === 'leases' && ++lostAnswers <= 5
    const watch = new MasonWatch(client, clockAndSleep())
    const lease = await watch.client.lease(IOS, {
      ttlSec: 60,
      label: 'edge-e2e r1'
    })
    assert.equal(fake.devices.leases.size, 1)
    assert.ok(fake.devices.leases.has(lease.id))
    const ids = fake.devices.seen
      .filter(row => row.method === 'POST' && row.path === 'leases')
      .map(row => row.requestId)
    assert.equal(ids.length, 6)
    assert.equal(new Set(ids).size, 1)
  })

  it('ends a grant it found again and could not read, once the ride is over', async () => {
    const released: string[] = []
    const lines: string[] = []
    let tries = 0
    let refuse = false
    const client: any = {
      lease: async () => {
        // Found on the first try, and unread for as long as Mason is away:
        throw Object.assign(
          ++tries < 3 ? away('PEER_UNAVAILABLE') : away('LEASE_EXPIRED'),
          { details: { lease: 'lease-5@lab' } }
        )
      },
      release: async (id: string) => {
        released.push(id)
        if (refuse) throw away('FORBIDDEN')
      }
    }
    const watch = new MasonWatch(client, {
      ...clockAndSleep(),
      say: line => lines.push(line)
    })
    const ask = async (): Promise<unknown> =>
      await watch.mason.lease({ device: IOS, ttlSec: 60, holder: 'l' })
    await assert.rejects(ask(), /LEASE_EXPIRED/)
    assert.equal(tries, 3)
    assert.deepEqual(released, ['lease-5@lab'])
    refuse = true
    await assert.rejects(ask(), /LEASE_EXPIRED/)
    assert.match(
      lines.slice(-1)[0],
      /could not release phone-1@lab \(lease lease-5@lab\): away \(FORBIDDEN\)/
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
