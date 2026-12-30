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
import { devicesClient, type ListedDevice } from './devices'
import { type LeaseHandle, type MasonView, MasonWatch } from './masonOutage'
import {
  allMatchesExcluded,
  candidates,
  checkBrowserListed,
  excludedSet,
  isExcluded,
  leaseDevice,
  leaseFirstFree,
  leasesByNode,
  nodeOf,
  procureBrowser,
  procureDevice,
  renewEvery,
  splitMatches,
  type Timers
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
  extra: Partial<ListedDevice> = {},
  capabilities: unknown = { class: 'ios-phone', features: [] }
): ListedDevice => ({
  id,
  kind: 'device',
  ready: true,
  model: 'iPhone15,4',
  capabilities,
  ...extra
})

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

  it('never offers a phone of an unknown model, and tells it from the rest', () => {
    const known = phone('z@lab')
    const idsOf = (
      devices: ListedDevice[],
      options?: Parameters<typeof candidates>[2]
    ): string[] => candidates(devices, IOS, options).map(({ id }) => id)
    const unknown = [
      phone('a@lab', { model: 'iPhone99,9' }),
      phone('b@lab', { model: undefined })
    ]
    assert.deepEqual(idsOf([...unknown, known]), ['z@lab'])
    const held = { ...known, lease: { holder: 'x' } }
    assert.deepEqual(idsOf([...unknown, held]), [])
    assert.deepEqual(splitMatches([...unknown, held], IOS), {
      usable: [held],
      unnamed: unknown
    })
    // Nor when the run can have no other:
    assert.deepEqual(idsOf(unknown), [])
    assert.deepEqual(
      idsOf([...unknown, known], { taken: new Set(['z@lab']) }),
      []
    )
    assert.deepEqual(
      idsOf([...unknown, known], { excluded: excludedSet(['z@lab']) }),
      []
    )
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

  const timers = { setTimeout: () => 1, clearTimeout: () => undefined }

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

  /** Timers a test moves by hand: `fire` runs the next one due, at its time. */
  function handTimers(): {
    timers: Timers
    due: () => number | undefined
    fire: () => Promise<void>
    advance: (ms: number) => void
  } {
    let now = 0
    let next: { fn: () => void; at: number } | undefined
    return {
      timers: {
        setTimeout: (fn, ms) => {
          assert.equal(next, undefined, 'two timers at once')
          next = { fn, at: now + ms }
          return next
        },
        clearTimeout: timer => {
          if (timer === next) next = undefined
        },
        now: () => now
      },
      due: () => next?.at,
      fire: async () => {
        assert.ok(next != null, 'no timer is set')
        const { fn, at } = next
        next = undefined
        now = at
        fn()
        await new Promise(resolve => setImmediate(resolve))
      },
      advance: ms => {
        now += ms
      }
    }
  }

  /** The twelfth of a 7200 s window, in ms. */
  const TWELFTH = 600_000

  it('renews at two thirds of each window, one at a time, and stops at the release', async () => {
    const hand = handTimers()
    const lines: string[] = []
    const events: string[] = []
    let late: ((error: Error) => void) | undefined
    const handle: LeaseHandle = {
      ...handleOf('a@lab'),
      renew: async ({ ttlSec }) => {
        events.push(`renewed ${ttlSec}`)
        if (events.length === 3)
          return await new Promise((_resolve, reject) => {
            late = reject
          })
        // It took a minute to land; the next window counts from its start:
        hand.advance(60_000)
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
        timers: hand.timers,
        say: line => lines.push(line)
      }
    )
    assert.equal(hand.due(), 8 * TWELFTH)
    await hand.fire()
    assert.equal(hand.due(), 16 * TWELFTH)
    await hand.fire()
    assert.equal(hand.due(), 24 * TWELFTH)
    await hand.fire()
    // One on its way has no other behind it:
    assert.equal(hand.due(), undefined)
    await held.release()
    // And none after it, nor a word, once the lease was let go:
    late?.(new Error('the lease was let go'))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(hand.due(), undefined)
    assert.deepEqual(events, [
      'renewed 7200',
      'renewed 7200',
      'renewed 7200',
      'released'
    ])
    assert.deepEqual(lines, [])
    // One that has not fired yet is cleared:
    const other = renewEvery(handle, 7200, hand.timers)
    assert.notEqual(hand.due(), undefined)
    other.stop()
    assert.equal(hand.due(), undefined)
    renewEvery(handle, 60).stop()
  })

  it('counts the first window from when the lease was asked for', async () => {
    /** Leases for 900 s through an ask that took `tookMs` to answer. */
    const leased = async (
      tookMs: number
    ): Promise<{ hand: ReturnType<typeof handTimers>; tried: number[] }> => {
      const hand = handTimers()
      const tried: number[] = []
      const handle: LeaseHandle = {
        ...handleOf('a@lab'),
        renew: async () => {
          tried.push(hand.timers.now?.() ?? 0)
          throw MasonError.of('INTERNAL', 'renew failed')
        }
      }
      await leaseDevice(
        {
          lease: async () => {
            hand.advance(tookMs)
            return handle
          }
        },
        phone('a@lab'),
        { ttlSec: 900, holder: 'l', timers: hand.timers }
      )
      return { hand, tried }
    }
    // Five minutes of a 900 s window, granted at its start:
    const rode = await leased(300_000)
    assert.equal(rode.hand.due(), 600_000)
    while (rode.hand.due() != null) await rode.hand.fire()
    assert.deepEqual(rode.tried, [600_000, 675_000, 750_000, 825_000])
    // A first try that is due already goes at once, the next at its own time:
    const late = await leased(700_000)
    assert.equal(late.hand.due(), 700_000)
    await late.hand.fire()
    assert.equal(late.hand.due(), 750_000)
  })

  it('goes on renewing after a renewal slower than the first try of its window', async () => {
    const hand = handTimers()
    let renewed = 0
    const handle = {
      renew: async () => {
        if (++renewed === 1) hand.advance(11.5 * TWELFTH)
        return { id: 'lease-a@lab', device: 'a@lab' }
      }
    }
    renewEvery(handle, 7200, hand.timers)
    await hand.fire()
    // It landed at 19.5 twelfths; its window's first try was due at 16:
    assert.equal(hand.due(), 19.5 * TWELFTH)
    await hand.fire()
    assert.equal(hand.due(), (19.5 + 8) * TWELFTH)
  })

  it('times nothing after a renewal that lands once the lease was let go', async () => {
    const hand = handTimers()
    let land: () => void = () => undefined
    const handle = {
      renew: async () => {
        await new Promise<void>(resolve => {
          land = resolve
        })
        return { id: 'lease-a@lab', device: 'a@lab' }
      }
    }
    const renewal = renewEvery(handle, 7200, hand.timers)
    await hand.fire()
    renewal.stop()
    land()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(hand.due(), undefined)
  })

  it('tries a failed renewal again, every try before the window ends', async () => {
    const hand = handTimers()
    const lines: string[] = []
    let fails = 1
    const tried: number[] = []
    const handle = {
      renew: async () => {
        tried.push(hand.timers.now?.() ?? 0)
        if (fails-- > 0) throw MasonError.of('INTERNAL', 'renew failed')
        return { id: 'lease-a@lab', device: 'a@lab' }
      }
    }
    renewEvery(handle, 7200, hand.timers, line => lines.push(line))
    await hand.fire()
    assert.equal(hand.due(), 9 * TWELFTH)
    await hand.fire()
    assert.deepEqual(lines, [
      'renewing the lease failed (renew failed (INTERNAL)); trying again before it ends'
    ])
    // The one that landed starts a new window:
    assert.equal(hand.due(), (9 + 8) * TWELFTH)
    // One that never lands is tried four times in all, then said to be the last:
    fails = 9
    tried.length = 0
    lines.length = 0
    while (hand.due() != null) await hand.fire()
    assert.deepEqual(
      tried,
      [8, 9, 10, 11].map(count => (9 + count) * TWELFTH)
    )
    assert.ok(tried.every(at => at < (9 + 12) * TWELFTH))
    assert.equal(lines.length, 4)
    assert.match(lines[3], /; no tries left before it ends$/)
  })

  it('tries again after a ride that used up the next steps, and never once the lease has ended', async () => {
    const hand = handTimers()
    const lines: string[] = []
    const errors = [
      [2.5 * TWELFTH, MasonError.of('PEER_UNAVAILABLE', 'away')],
      [0, MasonError.of('LEASE_EXPIRED', 'over')]
    ] as const
    let tries = 0
    const handle = {
      renew: async () => {
        const [took, error] = errors[tries++]
        hand.advance(took)
        throw error
      }
    }
    renewEvery(handle, 7200, hand.timers, line => lines.push(line))
    await hand.fire()
    // From 8 to 10.5 twelfths, so 9 and 10 have gone by:
    assert.equal(hand.due(), 11 * TWELFTH)
    await hand.fire()
    assert.equal(hand.due(), undefined)
    assert.match(lines[1], /\(over \(LEASE_EXPIRED\)\); it has ended$/)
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
          setTimeout: (fn, ms) => {
            tick = fn
            every = ms
          },
          clearTimeout: () => undefined,
          now: () => now
        }
      })
      let left = 3
      fake.devices.fail = ({ path }) =>
        path.endsWith('/renew') && left-- > 0
          ? { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'restarting' }
          : undefined
      const due = every
      now = due
      tick()
      await done
      assert.equal(landed, due + 2000 + 4000 + 8000)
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
    devices: ListedDevice[]
  ): Pick<MasonView, 'devices' | 'lease'> => ({
    devices: async () => devices,
    lease: async ({ device }) => handleOf(device)
  })
  const timers = { setTimeout: () => 1, clearTimeout: () => undefined }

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

  it('waits for a phone of a known model, saying once which it passes over', async () => {
    let polls = 0
    const lines: string[] = []
    const held = await procureDevice(
      {
        ...listing([]),
        devices: async () => [
          phone('a@lab', { model: 'iPhone99,9' }),
          phone('b@lab', { model: undefined }),
          phone('z@lab', ++polls < 3 ? { lease: { holder: 'x' } } : {})
        ]
      },
      IOS,
      {
        ttlSec: 60,
        holder: 'l',
        role: 'phone',
        target: TEST_MASON_HOST,
        timers,
        say: line => lines.push(line),
        wait: { minutes: 20, clock: () => 0, sleep: async () => undefined }
      }
    )
    assert.equal(held.device.id, 'z@lab')
    assert.deepEqual(
      lines.filter(line => line.includes('passing over')),
      [
        'phone: passing over a@lab, whose model iPhone99,9 e2e/runner/models.json does not name',
        'phone: passing over b@lab, which reports no model'
      ]
    )
  })

  it('waits for a phone of a known model that one listing left out', async () => {
    const unknown = phone('a@lab', { model: 'iPhone99,9' })
    const asked: string[] = []
    let polls = 0
    const held = await procureDevice(
      {
        devices: async () =>
          ++polls < 2 ? [unknown] : [unknown, phone('z@lab')],
        lease: async ({ device }) => {
          asked.push(device)
          return handleOf(device)
        }
      },
      IOS,
      {
        ttlSec: 60,
        holder: 'l',
        target: TEST_MASON_HOST,
        timers,
        wait: { minutes: 20, clock: () => 0, sleep: async () => undefined }
      }
    )
    assert.equal(held.device.id, 'z@lab')
    assert.equal(polls, 2)
    assert.deepEqual(asked, ['z@lab'])
  })

  it('names the phones it passed over, and their models, when the wait is up', async () => {
    let clock = 0
    await assert.rejects(
      procureDevice(
        {
          devices: async () => [
            phone('a@lab', { model: 'iPhone99,9' }),
            phone('b@lab', { model: undefined }),
            // The other role's own phone:
            phone('z@lab')
          ],
          lease: async () => {
            throw new Error('nothing to lease')
          }
        },
        IOS,
        {
          ttlSec: 60,
          holder: 'l',
          target: TEST_MASON_HOST,
          taken: new Set(['z@lab']),
          timers,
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
        assert.equal(
          error.message,
          'no free ios-phone on mason.example.test; passed over a@lab, whose model iPhone99,9 e2e/runner/models.json does not name; b@lab, which reports no model'
        )
        return true
      }
    )
    assert.equal(clock, 60_000)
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

  it('passes over a phone Mason lists as one it cannot shape, for a run that shapes it', async () => {
    const devices = [
      phone('a@lab', { trafficShapingReason: 'no Wi-Fi IPv4 address' }),
      phone('b@lab'),
      phone('c@lab', { trafficShaping: true })
    ]
    const lines: string[] = []
    const procure = async (
      listed: ListedDevice[],
      shapesNetwork?: boolean
    ): Promise<string> => {
      let clock = 0
      const held = await procureDevice(
        {
          devices: async () => listed,
          lease: async ({ device: id }) =>
            ({
              id,
              lease: { id: `lease-${id}`, device: id },
              renew: async () => undefined,
              release: async () => undefined
            } as any)
        },
        IOS,
        {
          ttlSec: 60,
          holder: 'l',
          target: TEST_MASON_HOST,
          shapesNetwork,
          timers: { setTimeout: () => 1, clearTimeout: () => undefined },
          say: line => lines.push(line),
          wait: {
            minutes: 1,
            clock: () => clock,
            sleep: async ms => {
              clock += ms
            }
          }
        }
      )
      return held.device.id
    }
    assert.equal(await procure(devices), 'a@lab')
    assert.deepEqual(lines, [])
    assert.equal(await procure(devices, true), 'c@lab')
    assert.deepEqual(lines, [
      'device: passing over a@lab, whose network Mason cannot shape (no Wi-Fi IPv4 address)',
      'device: passing over b@lab, whose network Mason cannot shape'
    ])
    await assert.rejects(procure(devices.slice(1, 2), true), {
      name: 'Blocked',
      message:
        'no free ios-phone on mason.example.test; passed over b@lab, whose network Mason cannot shape'
    })
  })

  it('ends a wait for a busy phone when its signal is aborted', async () => {
    const stop = new AbortController()
    let sleeps = 0
    await assert.rejects(
      procureDevice(
        {
          devices: async () => [],
          lease: async () => {
            throw new Error('nothing to lease')
          }
        },
        IOS,
        {
          target: 'x',
          ttlSec: 60,
          holder: 'h',
          signal: stop.signal,
          wait: {
            minutes: 1,
            clock: () => 0,
            sleep: async () => {
              // Never answers, as a 15 s wait looks to a signal:
              if (++sleeps > 1) throw new Error('waited again')
              stop.abort(new Error('stopped'))
              await new Promise(resolve => setTimeout(resolve, 200))
              throw new Error('waited it out')
            }
          }
        }
      ),
      /^Error: stopped$/
    )
  })

  it('ends a wait at once when its signal is aborted, asking no more', async () => {
    const stop = new AbortController()
    let asked = 0
    await assert.rejects(
      waitForDevice(
        async () => {
          asked++
          return undefined
        },
        'ios-phone on x',
        {
          minutes: 5,
          signal: stop.signal,
          sleep: async () => {
            stop.abort(new Error('stopped'))
            await new Promise<void>(() => {})
          }
        }
      ),
      /^Error: stopped$/
    )
    assert.equal(asked, 1)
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

describe('procureBrowser', () => {
  const web = (
    id: string,
    extra: Partial<ListedDevice> = {}
  ): ListedDevice => ({
    id,
    kind: 'browser',
    platform: 'web',
    ready: true,
    ...extra
  })
  const timers = { setTimeout: () => 1, clearTimeout: () => undefined }
  const procure = async (
    listings: ListedDevice[][],
    excluded?: Set<string>
  ): Promise<{ id: string; lines: string[] }> => {
    let looks = 0
    let clock = 0
    const lines: string[] = []
    const { device } = await procureBrowser(
      {
        devices: async () => listings[Math.min(looks++, listings.length - 1)],
        lease: async ({ device: id }) =>
          ({
            id,
            lease: { id: `lease-${id}`, device: id },
            renew: async () => undefined,
            release: async () => undefined
          } as any)
      },
      {
        ttlSec: 60,
        holder: 'l',
        target: TEST_MASON_HOST,
        timers,
        excluded,
        say: line => lines.push(line),
        wait: {
          minutes: 1,
          clock: () => clock,
          sleep: async ms => {
            clock += ms
          }
        }
      }
    )
    return { id: device.id, lines }
  }

  it('takes a free plain browser, on the node with the fewest leases', async () => {
    const devices = [
      phone('a@lab'),
      web('b@lab', { features: ['gpu'] }),
      web('c@lab', { lease: { holder: 'x' } }),
      web('d@lab', { ready: false }),
      web('e@lab'),
      web('f@den'),
      web('g@den')
    ]
    assert.equal((await procure([devices])).id, 'f@den')
    assert.equal((await procure([devices], excludedSet(['f@den']))).id, 'g@den')
  })

  it('waits for one, then blocks naming the target', async () => {
    const busy = [web('a@lab', { lease: { holder: 'x' } })]
    const { id, lines } = await procure([busy, [web('a@lab')]])
    assert.equal(id, 'a@lab')
    assert.deepEqual(lines, [
      'no free browser on mason.example.test yet; waiting up to 1 min'
    ])
    await assert.rejects(procure([busy]), {
      name: 'Blocked',
      message: 'no free browser on mason.example.test'
    })
  })

  it('ends its wait when its signal is aborted, asking no more', async () => {
    const stop = new AbortController()
    let asked = 0
    await assert.rejects(
      procureBrowser(
        {
          devices: async () => {
            asked += 1
            return []
          },
          lease: async () => {
            throw new Error('nothing to lease')
          }
        },
        {
          target: 'x',
          ttlSec: 60,
          holder: 'h',
          signal: stop.signal,
          wait: {
            minutes: 1,
            clock: () => 0,
            sleep: async () => {
              stop.abort(new Error('stopped'))
              await new Promise(() => {})
            }
          }
        }
      ),
      /^Error: stopped$/
    )
    assert.equal(asked, 1)
  })

  it('is checked for in the listing, where one that is only busy will do', () => {
    const none = excludedSet()
    const busy = web('a@lab', { lease: { holder: 'x' } })
    checkBrowserListed([phone('p@lab'), busy], none, 'here')
    assert.throws(
      () => {
        checkBrowserListed(
          [phone('p@lab'), web('g@lab', { features: ['gpu'] })],
          none,
          'here'
        )
      },
      { name: 'Blocked', message: 'no browser on here' }
    )
    assert.throws(
      () => {
        checkBrowserListed([busy], excludedSet(['a@lab']), 'here')
      },
      {
        name: 'Blocked',
        message: 'no browser that is not excluded on here (excluded: a@lab)'
      }
    )
  })
})
