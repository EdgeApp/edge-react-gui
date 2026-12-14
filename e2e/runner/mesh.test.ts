import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { DEVICE_CLASSES as HARNESS_CLASSES } from '../core/e2eSpec'
import { CLASS_OS } from '../core/goldens'
import {
  capabilitiesOf,
  CLASSES,
  describeNeed,
  DEVICE_CLASSES,
  matches,
  platformOf
} from './capabilities'
import { DeviceError, type DevicesClient, type MasonDevice } from './devices'
import {
  allMatchesExcluded,
  candidates,
  excludedSet,
  isExcluded,
  leaseFirstFree,
  leasesByNode,
  nodeOf,
  procureDevice,
  RENEW_RETRIES,
  renewEvery
} from './mesh'
import { TEST_MASON_HOST } from './test/fakeMason'
import { waitForDevice } from './wait'

const IOS = { class: 'ios-phone', features: [] }

const phone = (
  id: string,
  extra: Partial<MasonDevice> = {},
  capabilities: unknown = { class: 'ios-phone', features: [] }
): MasonDevice => ({ id, kind: 'device', ready: true, capabilities, ...extra })

describe('capabilities', () => {
  it('reads class and features, and matches both', () => {
    assert.deepEqual(Object.keys(CLASSES), [
      'ios-phone',
      'android-phone',
      'ios-phone-plus'
    ])
    assert.equal(platformOf('ios-phone-plus'), 'ios')
    assert.equal(platformOf('ios-phone'), 'ios')
    assert.equal(platformOf('android-phone'), 'android')
    assert.equal(platformOf('apple-tv'), undefined)
    const camera = phone(
      'a@lab',
      {},
      {
        class: 'ios-phone',
        features: ['camera', 7],
        edge: {},
        other: true
      }
    )
    assert.deepEqual(capabilitiesOf(camera), {
      class: 'ios-phone',
      features: ['camera']
    })
    assert.equal(matches(camera, IOS), true)
    assert.equal(
      matches(camera, { class: 'ios-phone', features: ['camera'] }),
      true
    )
    assert.equal(
      matches(camera, { class: 'ios-phone', features: ['nfc'] }),
      false
    )
    assert.equal(
      matches(camera, { class: 'android-phone', features: [] }),
      false
    )
    assert.equal(
      describeNeed({ class: 'ios-phone', features: ['camera'] }),
      'ios-phone camera'
    )
    assert.deepEqual(
      capabilitiesOf(phone('b@lab', {}, { class: 'ios-phone' })),
      { class: 'ios-phone', features: [] }
    )
  })

  it("lists the harness's classes, each on the OS the harness gives it", () => {
    // The harness may not import classes.json, so a class added to one list
    // alone fails here rather than on a device run:
    assert.deepEqual([...DEVICE_CLASSES].sort(), [...HARNESS_CLASSES].sort())
    for (const cls of HARNESS_CLASSES) {
      assert.equal(platformOf(cls), CLASS_OS[cls], cls)
    }
  })

  it('matches the larger iPhone only to a role that needs it', () => {
    const plus = phone('plus@lab', {}, { class: 'ios-phone-plus' })
    const iphone = phone('iphone@lab')
    const PLUS = { class: 'ios-phone-plus', features: [] }
    assert.equal(matches(plus, PLUS), true)
    assert.equal(matches(iphone, PLUS), false)
    // An ios-phone role never gets the Plus, even when it is the only free phone:
    assert.equal(matches(plus, IOS), false)
    assert.deepEqual(
      candidates([plus, iphone], IOS).map(device => device.id),
      ['iphone@lab']
    )
    assert.deepEqual(
      candidates([plus, iphone], PLUS).map(device => device.id),
      ['plus@lab']
    )
    assert.deepEqual(candidates([plus], IOS), [])
    assert.equal(describeNeed(PLUS), 'ios-phone-plus')
  })

  it('a device with no class matches nothing', () => {
    for (const blob of [
      undefined,
      null,
      [],
      'ios-phone',
      { features: [] },
      { class: 7 }
    ]) {
      const device = phone('x@lab', { capabilities: blob })
      assert.equal(capabilitiesOf(device), undefined)
      assert.equal(matches(device, IOS), false)
    }
  })
})

describe('matching', () => {
  it('takes free physical phones of the class, fewer active leases per node first, then by id', () => {
    const devices = [
      phone('b@busy'),
      phone('held@busy', { lease: { holder: 'key:9' } }),
      phone('z@quiet'),
      phone('a@quiet'),
      phone('sim@quiet', { kind: 'simulator' }),
      phone('cloud@quiet', { location: 'cloud' }),
      phone('emu@quiet', { kind: 'emulator' }),
      phone('off@quiet', { ready: false }),
      phone('attached@quiet', { attached: true }),
      phone('busy@quiet', { busy: true }),
      phone('gone@quiet', { available: false }),
      phone('droid@quiet', {}, { class: 'android-phone' }),
      phone('bare@quiet', { capabilities: undefined })
    ]
    assert.deepEqual(
      candidates(devices, IOS).map(device => device.id),
      ['a@quiet', 'z@quiet', 'b@busy']
    )
    assert.deepEqual(
      candidates(devices, IOS, { taken: new Set(['a@quiet']) }).map(
        device => device.id
      ),
      ['z@quiet', 'b@busy']
    )
    assert.deepEqual(
      [...leasesByNode(devices)],
      [
        ['busy', 1],
        ['quiet', 0]
      ]
    )
    assert.equal(nodeOf({ id: 'x', hub: 'h' }), 'h')
    assert.equal(nodeOf({ id: 'plain' }), 'local')
  })

  it('never offers an excluded device, by mesh id or by local id', () => {
    const devices = [
      phone('a@lab'),
      phone('b@lab', { localId: 'b-local' } as any),
      phone('c@lab')
    ]
    const excluded = excludedSet(['a@lab'], undefined, ['b-local@lab'])
    assert.equal(isExcluded(devices[0], excluded), true)
    assert.equal(isExcluded(devices[1], excluded), true)
    assert.equal(isExcluded(devices[2], excluded), false)
    assert.equal(isExcluded(devices[2], undefined), false)
    assert.deepEqual(
      candidates(devices, IOS, { excluded }).map(device => device.id),
      ['c@lab']
    )
  })

  it('names every match when all are excluded, and nothing otherwise', () => {
    const devices = [
      phone('b@lab'),
      phone('a@lab', { lease: { holder: 'x' } }),
      phone('d@lab', {}, { class: 'android-phone' })
    ]
    assert.deepEqual(
      allMatchesExcluded(devices, IOS, excludedSet(['a@lab', 'b@lab'])),
      ['a@lab', 'b@lab']
    )
    assert.equal(
      allMatchesExcluded(devices, IOS, excludedSet(['a@lab'])),
      undefined
    )
    assert.equal(allMatchesExcluded(devices, IOS, excludedSet()), undefined)
    assert.equal(
      allMatchesExcluded(
        devices,
        { class: 'tv', features: [] },
        excludedSet(['a@lab'])
      ),
      undefined
    )
  })

  it('passes over a device another holder leased since the listing (DEVICE_IN_USE)', async () => {
    const lines: string[] = []
    const asked: string[] = []
    const client = {
      lease: async (device: string) => {
        asked.push(device)
        if (device === 'a@lab')
          throw new DeviceError(
            'DEVICE_IN_USE',
            'held',
            undefined,
            undefined,
            409
          )
        return { id: `lease-${device}`, device }
      },
      renew: async () => ({ id: 'x', device: 'x' }),
      release: async () => undefined
    }
    const timers = { setInterval: () => 1, clearInterval: () => undefined }
    const held = await leaseFirstFree(
      client,
      [phone('a@lab'), phone('x@lab'), phone('b@lab')],
      {
        ttlSec: 60,
        label: 'edge-e2e r',
        timers,
        say: line => lines.push(line),
        role: 'phone',
        excluded: excludedSet(['x@lab'])
      }
    )
    assert.equal(held?.device.id, 'b@lab')
    assert.deepEqual(asked, ['a@lab', 'b@lab'])
    assert.match(
      lines[0],
      /phone: a@lab was leased by another holder after the listing \(DEVICE_IN_USE\)/
    )
    assert.equal(
      await leaseFirstFree(client, [phone('a@lab')], {
        ttlSec: 60,
        label: 'l',
        timers
      }),
      undefined
    )
    const broken = {
      ...client,
      lease: async () => {
        throw new DeviceError('DEVICE_ERROR', 'boom', undefined, undefined, 502)
      }
    }
    await assert.rejects(
      leaseFirstFree(broken, [phone('a@lab')], {
        ttlSec: 60,
        label: 'l',
        timers
      }),
      /boom/
    )
  })

  it('renews at two thirds of the window, and stops on release', async () => {
    const renewed: Array<[string, number | undefined]> = []
    let tick: (() => void) | undefined
    let every = 0
    let cleared = false
    const timers = {
      setInterval: (fn: () => void, ms: number) => {
        tick = fn
        every = ms
        return { unref: () => undefined }
      },
      clearInterval: () => {
        cleared = true
      }
    }
    const released: string[] = []
    const client = {
      lease: async (device: string) => ({ id: 'lease-1@lab', device }),
      renew: async (id: string, ttl?: number) => {
        renewed.push([id, ttl])
        if (renewed.length > 1) throw new Error('renew failed')
        return { id, device: 'a@lab' }
      },
      release: async (id: string) => {
        released.push(id)
      }
    }
    const held = await leaseFirstFree(client, [phone('a@lab')], {
      ttlSec: 7200,
      label: 'l',
      timers
    })
    assert.equal(every, 4_800_000)
    tick?.()
    tick?.()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(renewed, [
      ['lease-1@lab', 7200],
      ['lease-1@lab', 7200]
    ])
    await held?.release()
    assert.equal(cleared, true)
    assert.deepEqual(released, ['lease-1@lab'])
    assert.equal(renewEvery(async () => undefined, 0, timers).everyMs, 1)
    const real = renewEvery(async () => undefined, 60)
    real.stop()
  })
})

describe('renewal retries', () => {
  it('says a failed renewal and tries again before the window ends, up to three more times', async () => {
    let tick: () => void = () => undefined
    const later: Array<{ fn: () => void; ms: number }> = []
    const cleared: unknown[] = []
    const timers = {
      setInterval: (fn: () => void) => {
        tick = fn
        return 1
      },
      clearInterval: () => undefined,
      setTimeout: (fn: () => void, ms: number) => {
        later.push({ fn, ms })
        return later.length
      },
      clearTimeout: (timer: unknown) => {
        cleared.push(timer)
      }
    }
    const lines: string[] = []
    let tries = 0
    let failUntil = 3
    const settle = async (): Promise<void> => {
      await new Promise(resolve => setImmediate(resolve))
    }
    const renewal = renewEvery(
      async () => {
        if (++tries < failUntil) throw new Error('PEER_UNAVAILABLE')
      },
      7200,
      timers,
      line => lines.push(line)
    )
    assert.equal(renewal.retryMs, 600_000)
    // Two thirds in (4800 s), plus three retries a twelfth apart, ends at 6600 s: before 7200 s.
    assert.ok(renewal.everyMs + RENEW_RETRIES * renewal.retryMs < 7_200_000)
    tick()
    await settle()
    assert.equal(later.length, 1)
    later[0].fn()
    await settle()
    assert.equal(tries, 2)
    assert.equal(later.length, 2)
    later[1].fn()
    await settle()
    assert.equal(tries, 3)
    assert.equal(later.length, 2)
    assert.deepEqual(lines, [
      'renewing the lease failed (PEER_UNAVAILABLE); trying again in 600 s',
      'renewing the lease failed (PEER_UNAVAILABLE); trying again in 600 s'
    ])
    // Out of tries:
    failUntil = 100
    lines.length = 0
    tick()
    await settle()
    for (let i = 0; i < 3; i++) {
      later[later.length - 1].fn()
      await settle()
    }
    assert.equal(
      lines[lines.length - 1],
      'renewing the lease failed (PEER_UNAVAILABLE); no tries left before it ends'
    )
    assert.equal(lines.length, 4)
    // Stopped: a pending retry is cleared, and a late failure says nothing.
    tick()
    renewal.stop()
    await settle()
    assert.ok(cleared.length >= 1)
  })
})

describe('procuring a role', () => {
  const listing = (
    devices: MasonDevice[]
  ): Pick<DevicesClient, 'name' | 'list' | 'lease' | 'renew' | 'release'> => ({
    name: TEST_MASON_HOST,
    list: async () => devices,
    lease: async (device: string) => ({ id: `lease-${device}`, device }),
    renew: async () => ({ id: 'x', device: 'x' }),
    release: async () => undefined
  })
  const timers = { setInterval: () => 1, clearInterval: () => undefined }

  it('blocks at once when every match is excluded, naming them', async () => {
    let slept = 0
    await assert.rejects(
      procureDevice(listing([phone('a@lab'), phone('b@lab')]), IOS, {
        ttlSec: 60,
        label: 'l',
        timers,
        excluded: excludedSet(['a@lab', 'b@lab']),
        wait: {
          minutes: 20,
          sleep: async () => {
            slept++
          }
        }
      }),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.equal(
          error.message,
          'no physical ios-phone that is not excluded (excluded: a@lab, b@lab)'
        )
        return true
      }
    )
    assert.equal(slept, 0)
  })

  it('waits up to deviceWaitMinutes, then blocks naming the class and the target', async () => {
    let clock = 0
    const lines: string[] = []
    await assert.rejects(
      procureDevice(
        listing([
          phone('a@lab', { lease: { holder: 'key:other', label: 'busy' } })
        ]),
        IOS,
        {
          ttlSec: 60,
          label: 'l',
          timers,
          say: line => lines.push(line),
          wait: {
            minutes: 1,
            clock: () => clock,
            sleep: async ms => {
              clock += ms
            }
          }
        }
      ),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.equal(error.message, 'no free ios-phone on mason.example.test')
        return true
      }
    )
    assert.equal(clock, 60_000)
    assert.deepEqual(lines, [
      'no free ios-phone on mason.example.test yet; waiting up to 1 min'
    ])
  })

  it('leases a device that frees up while it waits', async () => {
    let polls = 0
    const devices = [phone('a@lab', { lease: { holder: 'x' } })]
    const client = {
      ...listing(devices),
      list: async () => (++polls < 3 ? devices : [phone('a@lab')])
    }
    const held = await procureDevice(client, IOS, {
      ttlSec: 60,
      label: 'l',
      timers,
      wait: { minutes: 5, sleep: async () => undefined }
    })
    assert.equal(held.device.id, 'a@lab')
    assert.equal(polls, 3)
  })

  it('waits with the real clock and sleep when none is given', async () => {
    const found = await waitForDevice(async () => 'yes', 'ios-phone on x', {
      minutes: 0
    })
    assert.equal(found, 'yes')
    await assert.rejects(
      waitForDevice(async () => undefined, 'ios-phone on x', { minutes: 0 }),
      /no free ios-phone on x/
    )
    let n = 0
    assert.equal(
      await waitForDevice(async () => (++n > 1 ? n : undefined), 'x', {
        minutes: 1,
        pollMs: 1
      }),
      2
    )
  })
})
