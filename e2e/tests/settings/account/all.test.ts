import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import { DEVELOP_APP_ID } from '../../../core/appName'
import type { CheckpointOptions, EdgeE2eContext } from '../../../core/context'
import type { HierarchyNode } from '../../../core/device'
import { CheckpointFailure, HarnessError } from '../../../core/result'
import { commandFailure } from '../../../test/fakeDevice'
import { FRESH_ACCOUNT } from '../../../test/fakePeer'
import {
  type FakeSettings,
  type FakeSettingsOptions,
  makeFakeSettings,
  SLOW_READ_MS
} from '../../../test/fakeSettings'
import { settle } from '../../../test/settle'
import spec from './all.e2e'

beforeEach(() => {
  jest.useFakeTimers()
})
afterEach(() => {
  jest.useRealTimers()
})

interface Run extends FakeSettings {
  steps: string[]
  logs: string[]
  /** What each checkpoint was asked to show. */
  checkpoints: Record<string, CheckpointOptions>
  /** Where each checkpoint's texts were drawn when it was taken. */
  places: Record<string, Array<HierarchyNode['bounds']>>
  /** The arguments of each call of the peer. */
  calls: string[][]
  /** What ended the scenario, if it failed. */
  error: unknown
}

/** Runs the scenario on a fake, after `change` has had its way with it. */
async function run(
  options: FakeSettingsOptions = {},
  change: (fake: FakeSettings) => void = () => {}
): Promise<Run> {
  const fake = makeFakeSettings(options)
  change(fake)
  const { device } = fake
  const logs: string[] = []
  const checkpoints: Run['checkpoints'] = {}
  const places: Run['places'] = {}
  const calls: string[][] = []
  const ctx = {
    device: () => device,
    platform: () => options.platform ?? 'android',
    app: () => DEVELOP_APP_ID,
    cli: async (...params: Parameters<FakeSettings['cli']>) => {
      calls.push(params[0])
      return await fake.cli(...params)
    },
    freshAccount: async () => FRESH_ACCOUNT,
    stack: fake.stack,
    log: (line: string) => logs.push(line),
    checkpoint: async (id: string, opts: CheckpointOptions) => {
      device.log.push({ command: 'checkpoint', params: { id } })
      checkpoints[id] = opts
      places[id] = (opts.expect ?? []).flatMap(({ text, absent }) =>
        text == null || absent === true ? [] : [fake.placeOf(text)]
      )
      for (const selector of opts.expect ?? []) {
        await device.assertVisible(selector)
      }
    }
  } as unknown as EdgeE2eContext
  const error = await settle(
    spec.scenarios
      .each(ctx)
      .then(() => undefined)
      .catch((error: unknown) => error)
  )
  return {
    ...fake,
    steps: device.steps(),
    logs,
    checkpoints,
    places,
    calls,
    error
  }
}

/** Fails the test unless the scenario failed the app with this message. */
async function expectFailure(
  options: FakeSettingsOptions,
  message: string
): Promise<Run> {
  const result = await run(options)
  expect(String(result.error)).toContain(message)
  expect(result.error).toBeInstanceOf(CheckpointFailure)
  // The promotion does not outlive a failed run:
  expect(result.promotions.size).toBe(0)
  return result
}

describe('the settings spec', () => {
  it.each(['android', 'ios'] as const)(
    'changes each setting, and reads it wherever it must be, on %s',
    async platform => {
      const result = await run({ platform })
      const { error, synced, local, steps, promotions, logs } = result
      expect(error).toBeUndefined()
      expect(synced).toEqual({
        currency: 'EUR',
        autoLogoutSeconds: expect.any(Number),
        bitcoin: 's',
        ethereum: 'mΞ',
        polygon: true,
        preferred: 'Prefer Decentralized',
        thorchain: false,
        promotion: expect.stringMatching(/^e2e-code-/)
      })
      expect(synced.autoLogoutSeconds).toBeGreaterThan(3600)
      // The phone ends as a new one, whose own settings are at their start:
      expect(local).toEqual({
        contacts: false,
        spam: true,
        marketing: true,
        prices: true,
        hourly: true
      })
      expect(steps.filter(step => step.startsWith('checkpoint'))).toEqual([
        'checkpoint settings-kept',
        'checkpoint contacts-system-settings',
        'checkpoint settings-synced',
        'checkpoint settings-device-only'
      ])
      expect(promotions.size).toBe(0)
      expect(JSON.stringify(logs)).not.toContain(FRESH_ACCOUNT.password)

      const on = 'phone'
      const ios = platform === 'ios'
      const hours = `^${synced.autoLogoutSeconds / 3600} Hour\\(s\\)$`
      const shown = { on, expect: [{ text: hours }, { text: '^EUR$' }] }
      expect(result.checkpoints).toEqual({
        'settings-kept': shown,
        'contacts-system-settings': {
          on,
          // Edge is behind the phone's own screen there:
          systemScreen: true,
          expect: [
            { text: '^Edge Develop$' },
            { text: ios ? '^Contacts$' : '^App info$' }
          ]
        },
        'settings-synced': shown,
        'settings-device-only': {
          on,
          expect: [
            { text: '^Contacts Access$' },
            { text: '^Hide spam transactions$' }
          ]
        }
      })
    }
  )

  /** Whether each text a checkpoint showed was clear of the header and the phone's bar. */
  const clearAt = (places: Run['places'], id: string): boolean[] => {
    // The fake's header ends 2.5 chevrons below its chevron's top, and the
    // phone's bar begins at 0.85 of its 800 points:
    const top = 40 + 2.5 * 20
    const foot = 0.85 * 800
    return places[id].map(bounds => {
      const middle = (bounds?.y ?? -1) + (bounds?.height ?? 0) / 2
      return middle > top && middle < foot
    })
  }

  it.each(['android', 'ios'] as const)(
    "takes each settings checkpoint with its rows clear of the header and the phone's bar, on %s",
    async platform => {
      const { error, places } = await run({ platform })
      expect(error).toBeUndefined()
      const ids = Object.keys(places).filter(id => id.startsWith('settings-'))
      expect(ids).toEqual([
        'settings-kept',
        'settings-synced',
        'settings-device-only'
      ])
      for (const id of ids) {
        expect(clearAt(places, id)).not.toEqual([])
        expect(clearAt(places, id)).not.toContain(false)
      }
    }
  )

  it("scrolls the phone's own rows clear for their checkpoint, wherever Settings was left", async () => {
    // A phone keeps Settings where it was when Notifications was tapped,
    // which can leave "Contacts Access" under the header, still listed:
    const { error, places } = await run({}, ({ device, scene }) => {
      const back = device.back.bind(device)
      device.back = async (...args) => {
        const from = scene()
        const result = await back(...args)
        if (from === 'Notifications' && scene() === 'Settings') {
          await device.swipe({
            start: '200, 500',
            end: '200, 348',
            duration: 600
          })
        }
        return result
      }
    })
    expect(error).toBeUndefined()
    expect(clearAt(places, 'settings-device-only')).toEqual([true, true])
  })

  it('reads the currency by the Bitcoin wallet, and has the peer ask for no rates', async () => {
    const { calls } = await run()
    const reads = calls.filter(([command]) => command === 'get-transactions')
    expect(reads.length).toBeGreaterThan(1)
    for (const read of reads) {
      expect(read).toEqual([
        'get-transactions',
        '--wallet-id=id of --wallet-type=wallet:bitcoin',
        '--spam-threshold=0'
      ])
    }
  })

  it('waits for what the app is slow to save, and changes nothing twice', async () => {
    const { error, steps } = await run({ saveMs: 20000 })
    expect(error).toBeUndefined()
    for (const step of ['tapOn Euro', 'tapOn ^Save$', 'pressKey Enter']) {
      expect(steps.filter(s => s === step)).toHaveLength(
        step === 'pressKey Enter' ? 4 : 1
      )
    }
  })

  it('judges the promotion by its own row, once its modal has gone', async () => {
    const { steps } = await run({ saveMs: 20000 })
    const gone = steps.indexOf('assertNotVisible textInputModal.textInput')
    expect(gone).toBeGreaterThan(-1)
    expect(steps[gone + 1]).toMatch(/^assertVisible \^e2e-code-/)
    // A code the app does not take keeps it open, with the code in its field:
    await expectFailure({ saveMs: 40000 }, 'its modal is still open')
  })

  it('dismisses the modals after each sign-in before it taps anything', async () => {
    const { steps } = await run()
    const enters = steps.flatMap((step, i) =>
      step === 'pressKey Enter' ? [i] : []
    )
    // The first sign-in, the promotion's code, and the other two sign-ins:
    expect(enters).toHaveLength(4)
    for (const i of [enters[0], enters[2], enters[3]]) {
      expect(steps.slice(i + 1, i + 4)).toEqual([
        'tapOn Cancel',
        'tapOn Dismiss',
        'tapOn Not Now'
      ])
    }
  })

  it('chooses the currency last of what syncs, and the alerts once they are in euros', async () => {
    const { events, steps } = await run()
    const currency = steps.indexOf('tapOn Euro')
    for (const step of [
      'tapOn  - sats',
      'tapOn  - mETH',
      'tapOn Prefer Decentralized',
      'tapOn ^Save$',
      'tapOn Add promotion code'
    ]) {
      expect(steps.indexOf(step)).toBeGreaterThan(-1)
      expect(steps.indexOf(step)).toBeLessThan(currency)
    }
    // The hourly change went off in the alert in euros, so after it came. It
    // would have come back on with a replacement after it:
    const waiting = events.filter(
      event => event.deviceId === 'device-1' && event.state === 'waiting'
    )
    expect(waiting).toHaveLength(1)
    expect(waiting[0].trigger).toEqual({
      type: 'price-change',
      pluginId: 'bitcoin',
      currencyPair: 'BTC_iso:EUR',
      dailyChange: 10
    })
    expect(events.filter(event => event.state === 'cancelled')).not.toEqual([])
  })

  it.each<[NonNullable<FakeSettingsOptions['forgets']>, string]>([
    ['currency', 'Default Currency is "USD"'],
    ['autoLogoutSeconds', 'Auto Log Off After is "1 Hour(s)"'],
    ['bitcoin', 'Bitcoin\'s denomination is "₿"'],
    ['ethereum', 'Ethereum\'s denomination is "Ξ"'],
    ['polygon', "Polygon's Nym mixnet is off"],
    [
      'preferred',
      'The preferred exchange does not show "Prefer Decentralized"'
    ],
    ['thorchain', 'Thorchain is on'],
    ['promotion', 'The promotion does not show "e2e-code-'],
    ['contacts', 'Contacts Access is off'],
    ['spam', 'Hide spam transactions is on'],
    ['marketing', 'Enable Marketing Alerts is on'],
    ['prices', 'Enable Price Alerts is on'],
    ['hourly', 'Bitcoin\'s "3% change within 1 hour" is on']
  ])(
    'fails the app, naming the setting, when %s does not last the sign-out',
    async (forgets, message) => {
      const { error } = await expectFailure({ forgets }, message)
      expect(String(error)).toContain('after the sign-in')
    }
  )

  it.each<[NonNullable<FakeSettingsOptions['keepsBack']>, string]>([
    ['bitcoin', 'Bitcoin\'s denomination is "₿" on the new phone'],
    ['ethereum', 'Ethereum\'s denomination is "Ξ" on the new phone'],
    ['polygon', "Polygon's Nym mixnet is off on the new phone"],
    ['preferred', 'The preferred exchange does not show'],
    ['thorchain', 'Thorchain is on on the new phone'],
    ['promotion', 'The promotion does not show'],
    // The peer is asked for these two first:
    ['currency', 'No Default Currency iso:EUR on the peer within 58 s'],
    ['autoLogoutSeconds', 'on the peer within 58 s: it has "1 Hour(s)"']
  ])(
    'fails the app, naming the setting, when %s does not sync',
    async (keepsBack, message) => {
      await expectFailure({ keepsBack }, message)
    }
  )

  it.each<[NonNullable<FakeSettingsOptions['leaks']>, string]>([
    ['contacts', 'Contacts Access is on on the new phone'],
    ['spam', 'Hide spam transactions is off on the new phone'],
    ['marketing', 'Enable Marketing Alerts is off on the new phone'],
    ['prices', 'Enable Price Alerts is off on the new phone'],
    ['hourly', 'Bitcoin\'s "3% change within 1 hour" is off on the new phone']
  ])(
    'fails the app, naming the setting, when %s travels',
    async (leaks, message) => {
      await expectFailure({ leaks }, message)
    }
  )

  it.each<[NonNullable<FakeSettingsOptions['ignores']>, string]>([
    ['polygon', '"Polygon" did not turn on'],
    ['autoLogoutSeconds', 'Auto Log Off After still shows "1 Hour(s)"'],
    ['contacts', '"Contacts Access" did not turn on'],
    ['bitcoin', 'Bitcoin\'s denomination is "₿" after its change'],
    [
      'preferred',
      'The preferred exchange does not show "Prefer Decentralized" after its change'
    ],
    ['promotion', 'The promotion does not show'],
    ['currency', 'Default Currency is "USD" after its change']
  ])(
    'fails the app when %s does not change at all',
    async (ignores, message) => {
      await expectFailure({ ignores }, message)
    }
  )

  it('blames the change, not the sign-out, when another exchange is chosen', async () => {
    const { steps } = await expectFailure(
      { prefers: 'Prefer Centralized' },
      'The preferred exchange does not show "Prefer Decentralized" after its change'
    )
    expect(steps).not.toContain('tapOn Logout')
  })

  it("fails the app when the phone's spam filter reaches the peer", async () => {
    await expectFailure(
      { leaksToPeer: true },
      'Hide spam transactions is off on the peer'
    )
  })

  it('fails the app when the peer never reads the new auto-logout', async () => {
    await expectFailure(
      { peerNeverSweeps: true },
      'on the peer within 58 s: it has "1 Hour(s)"'
    )
  })

  it('waits for a peer whose auto-logout turns fresh after its currency', async () => {
    const { error, steps } = await run()
    expect(error).toBeUndefined()
    const fresh = steps.lastIndexOf('cli get-transactions')
    const asked = steps.slice(fresh).filter(s => s === 'cli account-info')
    // 15 s of reads two seconds apart:
    expect(asked).toHaveLength(9)
  })

  it.each<[NonNullable<FakeSettingsOptions['pushDeaf']>, string]>([
    ['marketing', '{"marketing":true,"prices":false,"hourly":false}'],
    ['prices', '{"marketing":false,"prices":true,"hourly":false}'],
    ['hourly', '{"marketing":false,"prices":false,"hourly":true}']
  ])(
    'fails the app when the push server never hears of the choice of %s',
    async (pushDeaf, found) => {
      await expectFailure(
        { pushDeaf },
        `No notification choices on the push server within 58 s: it has ${found}, not {"marketing":false,"prices":false,"hourly":false}`
      )
    }
  )

  it('says what the push server has when no alert in euros comes', async () => {
    await expectFailure(
      { keepsOldAlert: true },
      'No Bitcoin price alert in euros within 58 s: it has BTC_iso:USD'
    )
    const { error } = await run({}, ({ events }) => {
      events.push = () => 0
    })
    expect(error).toEqual(
      new CheckpointFailure(
        'No Bitcoin price alert in euros within 58 s: the device has no waiting alert'
      )
    )
  })

  it('says so when the push server loses the device or its alert', async () => {
    const without = async (db: string): Promise<unknown> => {
      const { error } = await run({}, ({ control, local }) => {
        const find = control.find.bind(control)
        // Gone once the last choice, price alerts, is off:
        control.find = async (name, selector) =>
          name === db && !local.prices ? [] : await find(name, selector)
      })
      return error
    }
    expect(String(await without('push-devices'))).toContain(
      'on the push server within 58 s: it has no such device'
    )
    expect(String(await without('push-events'))).toContain(
      'on the push server within 58 s: it has no waiting alert'
    )
  })

  it.each([
    ['after the sign-in', 2],
    ['on the new phone', 3]
  ])(
    'blames the app, not the build, for an alert it lost %s',
    async (_when, losesAlertAt) => {
      await expectFailure(
        { losesAlertAt, readMs: SLOW_READ_MS },
        'No row "Bitcoin" on the scene'
      )
    }
  )

  it.each(['Polygon', 'Thorchain', 'Ethereum'])(
    'fails the harness when the build leaves out %s',
    async without => {
      const { error, promotions } = await run({
        without,
        readMs: SLOW_READ_MS
      })
      expect(error).toBeInstanceOf(HarnessError)
      expect(String(error)).toContain(`No row "${without}"`)
      expect(promotions.size).toBe(0)
    }
  )

  it.each(['Privacy Settings', 'Exchange Settings', 'Asset Settings'])(
    'blames the app, not the build, when it crashes on %s',
    async crashesOn => {
      await expectFailure(
        { crashesOn, readMs: SLOW_READ_MS },
        'No settings scene opened within 120 s'
      )
    }
  )

  it('fails the harness for a phone that gave the contacts before it was asked', async () => {
    const { error } = await run({ contactsGiven: true })
    expect(error).toEqual(
      new HarnessError(
        'The phone gave the app its contacts before the scenario allowed it'
      )
    )
  })

  it('fails the app for a switch that is changed before its change', async () => {
    await expectFailure(
      { starts: { polygon: true } },
      '"Polygon" was on already, before its change'
    )
    await expectFailure(
      { starts: { thorchain: false } },
      '"Thorchain" was off already, before its change'
    )
  })

  it('fails the harness when the peer cannot read the settings at the start', async () => {
    const { error, steps } = await run({ peerUnread: 'at first' })
    expect(error).toEqual(
      new HarnessError(
        'The peer could not read the settings a fresh account starts with'
      )
    )
    expect(steps.some(step => step.startsWith('launchApp'))).toBe(false)
  })

  it('takes no auto-logout from a peer that has not read the settings', async () => {
    await expectFailure(
      { peerUnread: 'later' },
      "on the peer within 58 s: it has not read the account's settings"
    )
  })

  it.each<[FakeSettingsOptions['starts'], string]>([
    [{ currency: 'GBP' }, 'with iso:GBP and an auto-logout of 3600 s'],
    // Part 1 takes a row other than "1 Hour(s)" as its change:
    [{ autoLogoutSeconds: 7200 }, 'with iso:USD and an auto-logout of 7200 s']
  ])(
    'fails the harness when the account does not start at the defaults (%j)',
    async (starts, message) => {
      const { error, steps } = await run({ starts })
      expect(error).toBeInstanceOf(HarnessError)
      expect(String(error)).toContain(`A fresh account starts ${message}`)
      expect(steps.some(step => step.startsWith('launchApp'))).toBe(false)
    }
  )

  it('throws an error that is not the screen’s answer as it came', async () => {
    const fault = new Error('the phone went away')
    for (const [command, about] of [
      ['assertVisible', /^\^e2e-code-/],
      ['assertNotVisible', /^textInputModal/]
    ] as const) {
      const failWith = async (thrown: Error): Promise<Run> =>
        await run({}, ({ device }) => {
          const own = device[command].bind(device)
          device[command] = async (...args: Parameters<typeof own>) => {
            const { text, id } = args[0] as { text?: string; id?: string }
            if (about.test(text ?? id ?? '')) throw thrown
            return await own(...args)
          }
        })
      const { error, promotions } = await failWith(fault)
      expect(error).toBe(fault)
      expect(promotions.size).toBe(0)
      // The screen's own answer is the app's failure:
      const { error: failure } = await failWith(commandFailure('not there'))
      expect(failure).toBeInstanceOf(CheckpointFailure)
    }
  })
})
