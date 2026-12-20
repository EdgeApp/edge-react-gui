import { describe, expect, it, jest } from '@jest/globals'

import { DEVELOP_APP_ID } from '../../../core/appName'
import type { CheckpointOptions, EdgeE2eContext } from '../../../core/context'
import { RATES_DATA } from '../../../core/rateHistory'
import { CheckpointFailure, HarnessError } from '../../../core/result'
import { BITCOIN_UP } from '../../../rigs/priceAlert'
import { WALLET_PRICES } from '../../../rigs/prices'
import type { FakeDevice } from '../../../test/fakeDevice'
import {
  type FakePushPhoneOptions,
  makeFakePushPhone,
  MESSAGE,
  MESSAGE_PATTERN,
  PUSH
} from '../../../test/fakePushPhone'
import { makeFakePushStack, PUSH_ACCOUNT } from '../../../test/fakePushStack'
import spec from './priceChange.e2e'

/** The steps that put the notifications away on an Android phone. */
const HOME = 'pressKey Home'

interface Options extends FakePushPhoneOptions {
  platform?: 'android' | 'ios'
  /** The publish daemon's log once the price has moved. */
  publishLog?: string
}

interface Run {
  device: FakeDevice
  /** The steps from opening the notification on. */
  steps: string[]
  checkpoints: Record<string, CheckpointOptions>
  /** Each change to the stack, in order. */
  calls: unknown[]
  /** What ended the scenario, if it failed. */
  error: unknown
}

/** Runs the scenario on a fake phone. */
async function run(options: Options = {}): Promise<Run> {
  const { platform = 'android', publishLog } = options
  const device = makeFakePushPhone(options)
  const stack = makeFakePushStack(device, {
    logs: publishLog == null ? {} : { 'push-publish': publishLog }
  })
  const checkpoints: Run['checkpoints'] = {}
  const ctx = {
    device: () => device,
    platform: () => platform,
    app: () => DEVELOP_APP_ID,
    account: () => PUSH_ACCOUNT,
    stack: { control: stack.control },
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
    calls: stack.calls,
    error
  }
}

/** The stack's prices moved, then put back. */
const STACK_CALLS = [
  { rates: WALLET_PRICES },
  { put: RATES_DATA, ids: expect.any(Array) },
  {
    rates: {
      ...WALLET_PRICES,
      overrides: [
        { rate: 10600, pluginId: 'bitcoin', tokenId: null },
        ...WALLET_PRICES.overrides
      ]
    }
  },
  { remove: RATES_DATA, ids: expect.any(Array) },
  { rates: null }
]

describe('the price push spec', () => {
  it('asks for a stack that delivers its pushes', () => {
    expect(spec.stackOptions).toEqual({
      tapOpensPriceModal: { push: 'deliver' }
    })
  })

  it('taps the push in the shade, checks the modal, then goes on to the swap scene', async () => {
    const { device, steps, checkpoints, calls, error } = await run()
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
    expect(steps.slice(0, 6)).toEqual([
      `assertVisible ${BITCOIN_UP}`,
      'hierarchy',
      'swipe',
      'hierarchy',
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
    expect(error).toBeInstanceOf(CheckpointFailure)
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
