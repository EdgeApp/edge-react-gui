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
import { CheckpointFailure, HarnessError } from '../../../core/result'
import {
  type FakeSettings,
  type FakeSettingsOptions,
  makeFakeSettings,
  SETTINGS_ACCOUNT,
  SLOW_READ_MS
} from '../../../test/fakeSettings'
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
  /** What ended the scenario, if it failed. */
  error: unknown
}

async function run(options: FakeSettingsOptions = {}): Promise<Run> {
  const fake = makeFakeSettings(options)
  const { device } = fake
  const logs: string[] = []
  const ctx = {
    device: () => device,
    platform: () => options.platform ?? 'android',
    app: () => DEVELOP_APP_ID,
    cli: fake.cli,
    freshAccount: async () => SETTINGS_ACCOUNT,
    stack: { name: 'e2e-stack', control: fake.control },
    log: (line: string) => logs.push(line),
    checkpoint: async (id: string, opts: CheckpointOptions) => {
      device.log.push({ command: 'checkpoint', params: { id } })
      for (const selector of opts.expect ?? []) {
        await device.assertVisible(selector)
      }
    }
  } as unknown as EdgeE2eContext
  const progress = { done: false }
  const ended = spec.scenarios
    .each(ctx)
    .then(() => undefined)
    .catch((error: unknown) => error)
    .finally(() => {
      progress.done = true
    })
  while (!progress.done) await jest.advanceTimersToNextTimerAsync()
  return { ...fake, steps: device.steps(), logs, error: await ended }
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
    'changes every setting, and reads each in three places, on %s',
    async platform => {
      const { error, synced, local, steps, promotions, logs } = await run({
        platform
      })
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
      expect(JSON.stringify(logs)).not.toContain(SETTINGS_ACCOUNT.password)
    }
  )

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
    ['autoLogoutSeconds', 'on the peer within 60 s: it has "1 Hour(s)"']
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
      'on the peer within 60 s: it has "1 Hour(s)"'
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

  it('fails the app when the push server never hears of the choices', async () => {
    await expectFailure(
      { pushDeaf: true },
      'No notification choices on the push server'
    )
  })

  it('fails the harness, naming what the build leaves out', async () => {
    for (const without of ['Polygon', 'Thorchain', 'Ethereum'] as const) {
      const { error, promotions } = await run({
        without,
        readMs: SLOW_READ_MS
      })
      expect(error).toBeInstanceOf(HarnessError)
      expect(String(error)).toContain(`No row "${without}"`)
      expect(promotions.size).toBe(0)
    }
  })

  it('fails the harness when the account does not start at the defaults', async () => {
    const { error, steps } = await run({ startCurrency: 'GBP' })
    expect(error).toBeInstanceOf(HarnessError)
    expect(String(error)).toContain('A fresh account starts with iso:GBP')
    expect(steps.some(step => step.startsWith('launchApp'))).toBe(false)
  })

  it('throws an error that is not the screen’s answer as it came', async () => {
    const fault = new Error('the phone went away')
    const result = makeFakeSettings()
    const { device } = result
    device.launchApp = async () => {
      throw fault
    }
    const ctx = {
      device: () => device,
      platform: () => 'android',
      app: () => DEVELOP_APP_ID,
      cli: result.cli,
      freshAccount: async () => SETTINGS_ACCOUNT,
      stack: { name: 'e2e-stack', control: result.control },
      log: () => {}
    } as unknown as EdgeE2eContext
    await expect(spec.scenarios.each(ctx)).rejects.toBe(fault)
    expect(result.promotions.size).toBe(0)
  })
})
