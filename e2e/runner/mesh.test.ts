import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { MasonError } from '@edge.app/mason'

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
import { devicesClient, type MasonDevice } from './devices'
import { type LeaseHandle, type MasonView, MasonWatch } from './masonOutage'
import {
  allMatchesExcluded,
  candidates,
  excludedSet,
  isExcluded,
  leaseDevice,
  leaseFirstFree,
  leasesByNode,
  nodeOf,
  procureDevice,
  renewEvery
} from './mesh'
import { fakeMason, TEST_MASON_HOST } from './test/fakeMason'
import { waitForDevice } from './wait'

const IOS = { class: 'ios-phone', features: [] }

/** A lease's handle that renews and releases. */
const handleOf = (device: string): LeaseHandle => {
  const lease = { id: `lease-${device}`, device }
  return {
    id: device,
    lease,
    renew: async () => lease,
    release: async () => undefined
  }
}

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

  const timers = { setInterval: () => 1, clearInterval: () => undefined }

  it('passes over a device another holder leased since the listing (DEVICE_IN_USE)', async () => {
    const lines: string[] = []
    const asked: Array<{ device: string; requestId?: string }> = []
    const mason = {
      lease: async (opts: {
        device: string
        requestId?: string
      }): Promise<LeaseHandle> => {
        asked.push(opts)
        if (opts.device === 'a@lab')
          throw MasonError.of('DEVICE_IN_USE', 'held')
        return handleOf(opts.device)
      }
    }
    const held = await leaseFirstFree(
      mason,
      [phone('a@lab'), phone('x@lab'), phone('b@lab')],
      {
        ttlSec: 60,
        holder: 'edge-e2e r',
        timers,
        say: line => lines.push(line),
        role: 'phone',
        excluded: excludedSet(['x@lab'])
      }
    )
    assert.equal(held?.device.id, 'b@lab')
    assert.equal(held?.handle.lease.id, 'lease-b@lab')
    assert.deepEqual(
      asked.map(opts => opts.device),
      ['a@lab', 'b@lab']
    )
    // Each device is an attempt of its own:
    assert.ok(asked.every(opts => opts.requestId != null))
    assert.notEqual(asked[0].requestId, asked[1].requestId)
    assert.match(
      lines[0],
      /phone: a@lab was leased by another holder after the listing \(DEVICE_IN_USE\)/
    )
    const options = { ttlSec: 60, holder: 'l', timers }
    assert.equal(
      await leaseFirstFree(mason, [phone('a@lab')], options),
      undefined
    )
    const broken = {
      lease: async () => {
        throw MasonError.of('DEVICE_ERROR', 'boom')
      }
    }
    await assert.rejects(
      leaseFirstFree(broken, [phone('a@lab'), phone('b@lab')], options),
      /boom/
    )
  })

  it('renews at two thirds of the window, says one that fails, and stops at the release', async () => {
    const renewed: number[] = []
    const lines: string[] = []
    const events: string[] = []
    let tick: () => void = () => undefined
    let every = 0
    let late: ((error: Error) => void) | undefined
    const fakeTimers = {
      setInterval: (fn: () => void, ms: number) => {
        tick = fn
        every = ms
        return { unref: () => undefined }
      },
      clearInterval: () => {
        events.push('stopped')
      }
    }
    const handle: LeaseHandle = {
      ...handleOf('a@lab'),
      renew: async ({ ttlSec }) => {
        renewed.push(ttlSec)
        if (renewed.length === 2) throw new Error('renew failed')
        if (renewed.length === 4)
          return await new Promise((_resolve, reject) => {
            late = reject
          })
        return { id: 'lease-a@lab', device: 'a@lab' }
      },
      release: async () => {
        events.push('released')
      }
    }
    const held = await leaseDevice(
      { lease: async () => handle },
      phone('a@lab'),
      {
        ttlSec: 7200,
        holder: 'l',
        timers: fakeTimers,
        say: line => lines.push(line)
      }
    )
    assert.equal(every, 4_800_000)
    const settle = async (): Promise<void> => {
      await new Promise(resolve => setImmediate(resolve))
    }
    tick()
    tick()
    await settle()
    // Said, and left to the next tick:
    assert.deepEqual(lines, ['renewing the lease failed (renew failed)'])
    assert.deepEqual(renewed, [7200, 7200])
    tick()
    tick()
    await settle()
    assert.equal(renewed.length, 4)
    await held.release()
    assert.deepEqual(events, ['stopped', 'released'])
    // One still on its way when the lease was released is not said:
    late?.(new Error('the lease has ended'))
    await settle()
    assert.equal(lines.length, 1)
    renewEvery(handle, 60).stop()
  })

  it('rides an outage out inside the window, through a real watch', async () => {
    const fake = fakeMason()
    fake.devices.addPhone({ id: 'a@lab', platform: 'ios' })
    const client = devicesClient({ target: await fake.target() })
    try {
      const ttlSec = 60
      let now = 0
      let landed: number | undefined
      let tick: () => void = () => undefined
      let every = 0
      const lines: string[] = []
      const watch = new MasonWatch(client, {
        clock: () => now,
        sleep: async ms => {
          now += ms
        },
        say: line => lines.push(line)
      })
      const done = new Promise<void>(resolve => {
        const { lease } = watch.mason
        watch.mason.lease = async opts => {
          const handle = await lease(opts)
          return {
            ...handle,
            renew: async sent => {
              const renewed = await handle.renew(sent)
              landed = now
              resolve()
              return renewed
            }
          }
        }
      })
      const held = await leaseFirstFree(watch.mason, [phone('a@lab')], {
        ttlSec,
        holder: 'l',
        say: line => lines.push(line),
        timers: {
          setInterval: (fn, ms) => {
            tick = fn
            every = ms
          },
          clearInterval: () => undefined
        }
      })
      let left = 3
      fake.devices.fail = ({ path }) =>
        path.endsWith('/renew') && left-- > 0
          ? { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'restarting' }
          : undefined
      now = every
      tick()
      await done
      assert.equal(landed, every + 2000 + 4000 + 8000)
      assert.ok((landed ?? 0) < ttlSec * 1000)
      assert.equal(lines.length, 1)
      assert.match(lines[0], /the devices target renew: Mason is away/)
      await held?.release()
      assert.equal(fake.devices.leases.size, 0)
    } finally {
      await client.close()
    }
  })
})

describe('procuring a role', () => {
  const listing = (
    devices: MasonDevice[]
  ): Pick<MasonView, 'devices' | 'lease'> => ({
    devices: async () => devices,
    lease: async ({ device }) => handleOf(device)
  })
  const timers = { setInterval: () => 1, clearInterval: () => undefined }

  it('blocks at once when every match is excluded, naming them', async () => {
    let slept = 0
    await assert.rejects(
      procureDevice(listing([phone('a@lab'), phone('b@lab')]), IOS, {
        ttlSec: 60,
        holder: 'l',
        target: TEST_MASON_HOST,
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
          holder: 'l',
          target: TEST_MASON_HOST,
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
      devices: async () => (++polls < 3 ? devices : [phone('a@lab')])
    }
    const held = await procureDevice(client, IOS, {
      ttlSec: 60,
      holder: 'l',
      target: TEST_MASON_HOST,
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
