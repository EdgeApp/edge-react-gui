import { describe, expect, it, jest } from '@jest/globals'

import { DEVELOP_APP_ID } from '../../../core/appName'
import type { CheckpointOptions, EdgeE2eContext } from '../../../core/context'
import type { ControlClient } from '../../../core/control'
import { HarnessError } from '../../../core/result'
import { WELCOME_TEXT } from '../../../rigs/launch'
import { SIGN_IN_TEXT } from '../../../rigs/login'
import { BITCOIN_UP } from '../../../rigs/priceAlert'
import { WALLET_PRICES } from '../../../rigs/prices'
import { type FakeDevice, makeFakeDevice } from '../../../test/fakeDevice'
import spec from './priceChange.e2e'

const LOGIN_ID = 'bG9naW4='
const PUSH = '📈 Bitcoin (BTC) is up +6% to $10,600 in the last hour.'
const MESSAGE = `${PUSH} Would you like to buy, sell, or exchange BTC?`
const MESSAGE_PATTERN =
  '.*Bitcoin \\(BTC\\) is up.*Would you like to buy, sell, or exchange BTC\\?'
const TABS = ['Buy', 'Sell', 'Exchange']

/** The steps that put the notifications away on an Android phone. */
const HOME = 'pressKey Home'

interface Options {
  platform?: 'android' | 'ios'
  /** The notification can be tapped; on by default. */
  tappable?: boolean
  /** The buttons the modal shows. */
  buttons?: string[]
  /** The publish daemon's log once the price has moved. */
  publishLog?: string
}

interface Run {
  device: FakeDevice
  /** The steps from opening the notification on. */
  steps: string[]
  checkpoints: Record<string, CheckpointOptions>
  /** Each change to the stack, in order. */
  calls: string[]
  rates: unknown[]
  /** What ended the scenario, if it failed. */
  error: unknown
}

/**
 * Runs the scenario on a fake phone. The fake matches a selector's
 * text exactly, so the screen lists each pattern beside the text it finds.
 */
async function run(options: Options = {}): Promise<Run> {
  const {
    platform = 'android',
    tappable = true,
    buttons = TABS,
    publishLog = 'Send to device: mine\n'
  } = options
  const device = makeFakeDevice({
    boundsOf: { [PUSH]: { x: 14, y: 645, width: 365, height: 79 } },
    screen: [
      WELCOME_TEXT,
      SIGN_IN_TEXT,
      'usernameFormField.textInput',
      'passwordFormField.textInput',
      ...TABS,
      PUSH,
      ...(tappable ? [BITCOIN_UP] : []),
      'Price Notification',
      MESSAGE,
      MESSAGE_PATTERN,
      ...buttons,
      ...(buttons.includes('Exchange') ? ['^Exchange$'] : []),
      'Select Source Wallet',
      'Select Receiving Wallet'
    ]
  })
  const calls: string[] = []
  const rates: unknown[] = []
  const control: Partial<ControlClient> = {
    find: async db => {
      if (db !== 'push-devices') {
        return [{ _id: 'alert', trigger: { hourlyChange: 3 } }]
      }
      return device.steps().includes(`launchApp ${DEVELOP_APP_ID}`)
        ? [{ _id: 'mine', loginIds: [LOGIN_ID], deviceToken: 'fake-token' }]
        : []
    },
    serverLog: async (unit, since) => {
      if (since === 'end') return { unit, from: 0, to: 7, text: '' }
      const text =
        unit === 'push-publish' ? publishLog : 'Sending price change\n'
      return { unit, from: 7, to: 15, text }
    },
    putDocs: async () => {
      calls.push('put')
    },
    removeDocs: async () => {
      calls.push('remove')
    },
    setFixedRates: async value => {
      calls.push(value == null ? 'clear rates' : 'set rates')
      rates.push(value)
    }
  }
  const checkpoints: Run['checkpoints'] = {}
  const ctx = {
    device: () => device,
    platform: () => platform,
    app: () => DEVELOP_APP_ID,
    account: () => ({
      username: 'hello',
      password: 'password',
      loginId: LOGIN_ID
    }),
    stack: { control },
    log: () => {},
    checkpoint: async (id: string, opts: CheckpointOptions) => {
      checkpoints[id] = opts
      device.log.push({ command: 'checkpoint', params: { id } })
      for (const { absent, ...selector } of opts.expect ?? []) {
        // The modal leaves the screen on a tap, which the fake does not act
        // out, so an absent text is only recorded:
        if (absent !== true) await device.assertVisible(selector)
      }
    }
  } as unknown as EdgeE2eContext

  // jestSetup fakes the timers, so the wait for the push's banner to leave
  // is run here:
  const done = spec.scenarios
    .tapOpensPriceModal(ctx)
    .then(() => undefined)
    .catch((error: unknown) => error)
  await jest.advanceTimersByTimeAsync(8000)
  const error = await done
  const all = device.steps()
  const open = platform === 'ios' ? 'assertVisible' : 'tapOn'
  return {
    device,
    steps: all.slice(all.indexOf(`${open} ${BITCOIN_UP}`)),
    checkpoints,
    calls,
    rates,
    error
  }
}

/** The stack's prices moved, then put back. */
const STACK_CALLS = ['set rates', 'put', 'set rates', 'remove', 'clear rates']

describe('the price push spec', () => {
  it('asks for a stack that delivers its pushes', () => {
    expect(spec.stackOptions).toEqual({
      tapOpensPriceModal: { push: 'deliver' }
    })
  })

  it('taps the push in the shade, checks the modal, then goes on to the swap scene', async () => {
    const { device, steps, checkpoints, calls, rates, error } = await run()
    expect(error).toBeUndefined()
    const all = device.steps()
    const tap = all.indexOf(`tapOn ${BITCOIN_UP}`)
    // The shade is open, its second look, when the push is tapped:
    expect(all.slice(tap - 3, tap)).toEqual([
      HOME,
      'swipe',
      'waitForAnimationToEnd'
    ])
    expect(steps).toEqual([
      `tapOn ${BITCOIN_UP}`,
      'assertVisible Price Notification',
      'checkpoint price-modal',
      'assertVisible Price Notification',
      `assertVisible ${MESSAGE_PATTERN}`,
      'hierarchy',
      'tapOn ^Exchange$',
      'checkpoint price-exchange',
      'assertVisible Select Source Wallet',
      'assertVisible Select Receiving Wallet',
      HOME
    ])
    expect(calls).toEqual(STACK_CALLS)
    expect(rates[0]).toEqual(WALLET_PRICES)

    // Both are the app's own screens, so the app must be in front:
    expect(checkpoints['price-modal'].systemScreen).toBeUndefined()
    expect(checkpoints['price-exchange'].systemScreen).toBeUndefined()
    expect(checkpoints['price-exchange'].expect).toContainEqual({
      text: 'Price Notification',
      absent: true
    })
  })

  it("opens an iPhone's notification with a swipe to the right across it", async () => {
    const { device, steps, error } = await run({ platform: 'ios' })
    expect(error).toBeUndefined()
    expect(steps.slice(0, 5)).toEqual([
      `assertVisible ${BITCOIN_UP}`,
      'hierarchy',
      'swipe',
      'assertVisible Price Notification',
      'checkpoint price-modal'
    ])
    expect(device.log).toContainEqual({
      command: 'swipe',
      params: { start: '60, 685', end: '379, 685', duration: 600 }
    })
    // The cleanup puts the Cover Sheet away too:
    expect(steps.slice(-2)).toEqual(['swipe', HOME])
  })

  it("expects the push's own text and its asset in the modal's one message", () => {
    const pattern = new RegExp(`^(?:${MESSAGE_PATTERN})$`)
    expect(pattern.test(MESSAGE)).toBe(true)
    expect(pattern.test(PUSH)).toBe(false)
    expect(pattern.test(MESSAGE.replace('exchange BTC', 'exchange ETH'))).toBe(
      false
    )
  })

  it("taps the modal's Exchange, below the message, and not the tab's", async () => {
    const { device } = await run()
    const taps = device.log.filter(
      ({ command, params }) =>
        command === 'tapOn' &&
        (params as { text?: string }).text === '^Exchange$'
    )
    expect(taps.map(({ params }) => params)).toEqual([
      expect.objectContaining({ below: { text: MESSAGE_PATTERN } })
    ])
  })

  it('fails the app for a missing button, and cleans up', async () => {
    const { steps, calls, error } = await run({ buttons: ['Buy', 'Exchange'] })
    expect(error).not.toBeInstanceOf(HarnessError)
    expect((error as Error).message).toBe(
      'The Price Notification modal has no Sell button under its message'
    )
    expect(steps.slice(-2)).toEqual(['hierarchy', HOME])
    expect(calls).toEqual(STACK_CALLS)
  })

  it('blames the stack for a push it failed to send, and cleans up', async () => {
    const failed = '{"deviceId":"mine","msg":"Unknown error"}'
    const { steps, calls, error } = await run({
      tappable: false,
      publishLog: `Send to device: mine\n${failed}\n`
    })
    expect(error).toBeInstanceOf(HarnessError)
    expect((error as Error).message).toContain(
      `The push server did not deliver the push:\n${failed}`
    )
    expect(steps).toEqual([`tapOn ${BITCOIN_UP}`, HOME])
    expect(calls).toEqual(STACK_CALLS)
  })

  it('keeps the failed tap as the cause when the publish log shows nothing wrong', async () => {
    const { steps, error } = await run({ tappable: false })
    expect(error).not.toBeInstanceOf(HarnessError)
    expect(error).toMatchObject({ code: 'COMMAND_FAILED' })
    expect(steps).toEqual([`tapOn ${BITCOIN_UP}`, HOME])
  })
})
