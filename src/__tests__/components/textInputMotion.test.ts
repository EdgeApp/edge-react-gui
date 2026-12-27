import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { ReduceMotion } from 'react-native-reanimated'

import { getTextInputTiming } from '../../components/themed/textInputMotion'

const mockDisableAnimations = { current: false }
jest.mock('../../actions/DeviceSettingsActions', () => ({
  getDeviceSettings: () => ({
    disableAnimations: mockDisableAnimations.current
  })
}))

describe('getTextInputTiming', () => {
  beforeEach(() => {
    mockDisableAnimations.current = false
  })

  it("plays whatever the system's Reduce Motion says", () => {
    expect(getTextInputTiming()).toEqual({
      duration: 300,
      reduceMotion: ReduceMotion.Never
    })
  })

  it('ends at once with "disable animations" on', () => {
    mockDisableAnimations.current = true
    expect(getTextInputTiming().reduceMotion).toBe(ReduceMotion.Always)
  })
})
