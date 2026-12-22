import { describe, expect, it } from '@jest/globals'

import { DEVELOP_APP_ID } from '../core/appName'
import type { EdgeE2eContext } from '../core/context'
import { type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import {
  DURESS_PIN_RULE,
  DURESS_PIN_SET,
  type DuressPinOutcome,
  PIN_INPUT_ID,
  submitDuressPin
} from './duress'

const contextOf = (device: FakeDevice): EdgeE2eContext =>
  ({
    device: () => device,
    platform: () => 'ios',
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
  const device = makeFakeDevice({
    screen: ['^Done$'],
    elements: [{ id: PIN_INPUT_ID }]
  })
  const tapOn = device.tapOn
  device.tapOn = async (...args) => {
    const done = await tapOn(...args)
    if ((args[0] as { text?: string }).text === '^Done$')
      device.screen.push(toast)
    return done
  }
  return device
}

describe('submitDuressPin', () => {
  for (const outcome of ['refused', 'set'] as const) {
    it(`refocuses and clears the input, types the PIN, taps Done, then asserts the ${outcome} toast at once`, async () => {
      const device = setDuressPinScene(TOAST[outcome])
      await submitDuressPin(contextOf(device), '2048', outcome, 'phone')
      expect(device.steps()).toEqual([
        `tapOn ${PIN_INPUT_ID}`,
        'eraseText',
        'inputText 2',
        'inputText 0',
        'inputText 4',
        'inputText 8',
        'tapOn ^Done$',
        `assertVisible ${TOAST[outcome]}`
      ])
      expect(device.log[1].params).toMatchObject({ characters: 4 })
    })
  }

  it("fails when Done raises the other outcome's toast", async () => {
    const device = setDuressPinScene(DURESS_PIN_RULE)
    await expect(
      submitDuressPin(contextOf(device), '2048', 'set', 'phone')
    ).rejects.toThrow(`${DURESS_PIN_SET} is not visible`)
  })
})
