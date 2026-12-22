import { describe, expect, it } from '@jest/globals'

import { CheckpointFailure } from '../core/result'
import { makeDeviceContext } from '../test/deviceContext'
import { afterTap, type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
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
  afterTap(device, ({ text }, screen) => {
    if (text === '^Done$') screen.push(toast)
  })
  return device
}

/** Duress Mode, whose button opens Set Duress PIN. */
function duressModeScene(): FakeDevice {
  const device = makeFakeDevice({
    screen: [`^${ENABLE_DURESS}$`],
    elements: [{ id: 'chevronBack' }]
  })
  afterTap(device, ({ text }, screen) => {
    if (text === `^${ENABLE_DURESS}$`) screen.push(SET_DURESS_PIN)
  })
  return device
}

describe('submitDuressPin', () => {
  for (const outcome of ['refused', 'set'] as const) {
    it(`types into the focused input, taps Done, then asserts the ${outcome} toast at once`, async () => {
      const device = setDuressPinScene(TOAST[outcome])
      await submitDuressPin(makeDeviceContext(device), '2048', outcome, 'phone')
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
      submitDuressPin(makeDeviceContext(device), '2048', 'set', 'phone')
    ).rejects.toThrow(`${DURESS_PIN_SET} is not visible`)
  })
})

describe('openSetDuressPin', () => {
  it('taps Enable Duress Mode by its whole label and waits for Set Duress PIN', async () => {
    const device = duressModeScene()
    await openSetDuressPin(makeDeviceContext(device), 'phone')
    expect(device.steps()).toEqual([
      `tapOn ^${ENABLE_DURESS}$`,
      `assertVisible ${SET_DURESS_PIN}`
    ])
  })
})

describe('openSetDuressPin, when Set Duress PIN does not come', () => {
  it('looks, and taps Enable Duress Mode once more while it shows', async () => {
    const device = makeFakeDevice({ screen: [`^${ENABLE_DURESS}$`] })
    let taps = 0
    afterTap(device, (_, screen) => {
      // The first tap lands while the scene settles, and opens nothing:
      if (++taps === 2) screen.push(SET_DURESS_PIN)
    })
    await openSetDuressPin(makeDeviceContext(device, 'android'), 'phone')
    expect(device.steps()).toEqual([
      `tapOn ^${ENABLE_DURESS}$`,
      `assertVisible ${SET_DURESS_PIN}`,
      'hierarchy',
      `tapOn ^${ENABLE_DURESS}$`,
      `assertVisible ${SET_DURESS_PIN}`
    ])
  })

  it('returns without tapping again when the title came late', async () => {
    const device = makeFakeDevice({ screen: [`^${ENABLE_DURESS}$`] })
    const assertVisible = device.assertVisible
    device.assertVisible = async (...args) => {
      try {
        return await assertVisible(...args)
      } finally {
        // The scene opens just after the assert's wait ran out:
        device.screen.length = 0
        device.screen.push(SET_DURESS_PIN)
      }
    }
    await openSetDuressPin(makeDeviceContext(device, 'android'), 'phone')
    expect(device.steps()).toEqual([
      `tapOn ^${ENABLE_DURESS}$`,
      `assertVisible ${SET_DURESS_PIN}`,
      'hierarchy'
    ])
  })

  it('fails naming the screen when the button has gone, without tapping again', async () => {
    const device = makeFakeDevice({ screen: [`^${ENABLE_DURESS}$`] })
    afterTap(device, (_, screen) => {
      // The tap navigates somewhere else:
      screen.splice(0, screen.length, 'Settings')
    })
    const failing = openSetDuressPin(
      makeDeviceContext(device, 'android'),
      'phone'
    )
    await expect(failing).rejects.toThrow(
      new CheckpointFailure(
        `${SET_DURESS_PIN} did not open on the tap of ${ENABLE_DURESS}, whose button has gone, showing: Settings`
      )
    )
    await expect(failing).rejects.toBeInstanceOf(CheckpointFailure)
    expect(
      device.steps().filter(step => step.startsWith('tapOn'))
    ).toHaveLength(1)
  })

  it('fails naming the screen when the second tap opens nothing either', async () => {
    const device = makeFakeDevice({ screen: [`^${ENABLE_DURESS}$`] })
    const failing = openSetDuressPin(
      makeDeviceContext(device, 'android'),
      'phone'
    )
    await expect(failing).rejects.toThrow(
      new CheckpointFailure(
        `${SET_DURESS_PIN} did not open on a second tap of ${ENABLE_DURESS}, showing: ^${ENABLE_DURESS}$`
      )
    )
    await expect(failing).rejects.toBeInstanceOf(CheckpointFailure)
    expect(
      device.steps().filter(step => step.startsWith('tapOn'))
    ).toHaveLength(2)
  })
})

describe('reopenSetDuressPin', () => {
  it('goes back to Duress Mode the platform way, then opens a fresh Set Duress PIN', async () => {
    const ios = duressModeScene()
    await reopenSetDuressPin(makeDeviceContext(ios, 'ios'), 'phone')
    expect(ios.steps()).toEqual([
      'tapOn chevronBack',
      'waitForAnimationToEnd',
      `tapOn ^${ENABLE_DURESS}$`,
      `assertVisible ${SET_DURESS_PIN}`
    ])
    const android = duressModeScene()
    await reopenSetDuressPin(makeDeviceContext(android, 'android'), 'phone')
    expect(android.steps()).toEqual([
      'back',
      'waitForAnimationToEnd',
      `tapOn ^${ENABLE_DURESS}$`,
      `assertVisible ${SET_DURESS_PIN}`
    ])
  })
})
