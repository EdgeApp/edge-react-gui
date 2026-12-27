import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { ReduceMotion } from 'react-native-reanimated'

import { getTextInputTiming } from '../../components/themed/textInputMotion'
import type * as FakeTextField from '../../util/fake/fakeTextField'
import { fakeDeviceSettings } from '../../util/fake/fakeTextField'

jest.mock('../../actions/DeviceSettingsActions', () =>
  jest
    .requireActual<typeof FakeTextField>('../../util/fake/fakeTextField')
    .makeFakeDeviceSettingsActions()
)

describe('getTextInputTiming', () => {
  beforeEach(() => {
    fakeDeviceSettings.disableAnimations = false
  })

  it("plays whatever the system's Reduce Motion says", () => {
    expect(getTextInputTiming()).toEqual({
      duration: 300,
      reduceMotion: ReduceMotion.Never
    })
  })

  it('ends at once with "disable animations" on', () => {
    fakeDeviceSettings.disableAnimations = true
    expect(getTextInputTiming().reduceMotion).toBe(ReduceMotion.Always)
  })
})
