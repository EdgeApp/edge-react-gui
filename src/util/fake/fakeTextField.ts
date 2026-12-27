import { jest } from '@jest/globals'

/**
 * What the suites of the text fields and of their motion share. A suite hands
 * the two factories to `jest.mock`, through `jest.requireActual`, since Jest
 * moves its mocks above the imports.
 */

const { ReducedMotionManager } = jest.requireActual<{
  ReducedMotionManager: { setEnabled: (enabled: boolean) => void }
}>('react-native-reanimated/lib/module/ReducedMotion')

/** The system's Reduce Motion, as Reanimated follows it. */
export const setReducedMotion = (enabled: boolean): void => {
  ReducedMotionManager.setEnabled(enabled)
}

/** What `getDeviceSettings` gives once `DeviceSettingsActions` is mocked. */
export const fakeDeviceSettings = { disableAnimations: false }

/** For `DeviceSettingsActions`. */
export const makeFakeDeviceSettingsActions = (): object => ({
  ...jest.requireActual<object>('../../actions/DeviceSettingsActions'),
  getDeviceSettings: () => fakeDeviceSettings
})

/** Each `setTextAndSelection` sent to a native field, without its view. */
export const sentCommand = jest.fn<(...args: unknown[]) => void>()

/**
 * For React Native's `codegenNativeCommands`. It has the commands it is asked
 * for and no others, as the real one does.
 */
export const makeFakeNativeCommands = (): object => ({
  __esModule: true,
  default: (options: { supportedCommands: string[] }) =>
    Object.fromEntries(
      options.supportedCommands.map(name => [
        name,
        (_view: unknown, ...args: unknown[]) => {
          if (name === 'setTextAndSelection') sentCommand(...args)
        }
      ])
    )
})
