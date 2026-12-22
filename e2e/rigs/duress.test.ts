import { describe, expect, it } from '@jest/globals'

import { DEVELOP_APP_ID } from '../core/appName'
import type { EdgeE2eContext } from '../core/context'
import { type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import {
  DURESS_PIN_RULE,
  DURESS_PIN_SET,
  type DuressPinOutcome,
  ENABLE_DURESS,
  openSetDuressPin,
  reopenSetDuressPin,
  SET_DURESS_PIN,
  submitDuressPin
} from './duress'

const contextOf = (
  device: FakeDevice,
  platform: 'android' | 'ios' = 'ios'
): EdgeE2eContext =>
  ({
    device: () => device,
    platform: () => platform,
    app: () => DEVELOP_APP_ID
  } as unknown as EdgeE2eContext)

const TOAST: Record<DuressPinOutcome, string> = {
  refused: DURESS_PIN_RULE,
  set: DURESS_PIN_SET
}

/**
 * Set Duress PIN, whose `Done` raises `toast`: the toast is on screen only
 * once `Done` is tapped, as the app's is.
 */
function setDuressPinScene(toast: string): FakeDevice {
  const device = makeFakeDevice({ screen: ['^Done$'] })
  const tapOn = device.tapOn
  device.tapOn = async (...args) => {
    const done = await tapOn(...args)
    if ((args[0] as { text?: string }).text === '^Done$')
      device.screen.push(toast)
    return done
  }
  return device
}

/** Duress Mode, whose button opens Set Duress PIN. */
function duressModeScene(): FakeDevice {
  const device = makeFakeDevice({
    screen: [`^${ENABLE_DURESS}$`],
    elements: [{ id: 'chevronBack' }]
  })
  const tapOn = device.tapOn
  device.tapOn = async (...args) => {
    const done = await tapOn(...args)
    if ((args[0] as { text?: string }).text === `^${ENABLE_DURESS}$`)
      device.screen.push(SET_DURESS_PIN)
    return done
  }
  return device
}

describe('submitDuressPin', () => {
  for (const outcome of ['refused', 'set'] as const) {
    it(`types into the focused input, taps Done, then asserts the ${outcome} toast at once`, async () => {
      const device = setDuressPinScene(TOAST[outcome])
      await submitDuressPin(contextOf(device), '2048', outcome, 'phone')
      expect(device.steps()).toEqual([
        'inputText 2',
        'inputText 0',
        'inputText 4',
        'inputText 8',
        'tapOn ^Done$',
        `assertVisible ${TOAST[outcome]}`
      ])
    })
  }

  it("fails when Done raises the other outcome's toast", async () => {
    const device = setDuressPinScene(DURESS_PIN_RULE)
    await expect(
      submitDuressPin(contextOf(device), '2048', 'set', 'phone')
    ).rejects.toThrow(`${DURESS_PIN_SET} is not visible`)
  })
})

describe('openSetDuressPin', () => {
  it('taps Enable Duress Mode by its whole label and waits for Set Duress PIN', async () => {
    const device = duressModeScene()
    await openSetDuressPin(contextOf(device), 'phone')
    expect(device.steps()).toEqual([
      `tapOn ^${ENABLE_DURESS}$`,
      `assertVisible ${SET_DURESS_PIN}`
    ])
  })
})

describe('openSetDuressPin, when a tap is lost', () => {
  it('taps Enable Duress Mode once more', async () => {
    const device = makeFakeDevice({ screen: [`^${ENABLE_DURESS}$`] })
    const tapOn = device.tapOn
    let taps = 0
    device.tapOn = async (...args) => {
      const done = await tapOn(...args)
      // The first tap lands while the scene settles, and opens nothing:
      if (++taps === 2) device.screen.push(SET_DURESS_PIN)
      return done
    }
    await openSetDuressPin(contextOf(device, 'android'), 'phone')
    expect(device.steps()).toEqual([
      `tapOn ^${ENABLE_DURESS}$`,
      `assertVisible ${SET_DURESS_PIN}`,
      `tapOn ^${ENABLE_DURESS}$`,
      `assertVisible ${SET_DURESS_PIN}`
    ])
  })

  it('fails when the second tap opens nothing either', async () => {
    const device = makeFakeDevice({ screen: [`^${ENABLE_DURESS}$`] })
    await expect(
      openSetDuressPin(contextOf(device, 'android'), 'phone')
    ).rejects.toThrow(`${SET_DURESS_PIN} is not visible`)
    expect(
      device.steps().filter(step => step.startsWith('tapOn'))
    ).toHaveLength(2)
  })
})

describe('reopenSetDuressPin', () => {
  it('goes back to Duress Mode the platform way, then opens a fresh Set Duress PIN', async () => {
    const ios = duressModeScene()
    await reopenSetDuressPin(contextOf(ios, 'ios'), 'phone')
    expect(ios.steps()).toEqual([
      'tapOn chevronBack',
      'waitForAnimationToEnd',
      `tapOn ^${ENABLE_DURESS}$`,
      `assertVisible ${SET_DURESS_PIN}`
    ])
    const android = duressModeScene()
    await reopenSetDuressPin(contextOf(android, 'android'), 'phone')
    expect(android.steps()).toEqual([
      'back',
      'waitForAnimationToEnd',
      `tapOn ^${ENABLE_DURESS}$`,
      `assertVisible ${SET_DURESS_PIN}`
    ])
  })
})
