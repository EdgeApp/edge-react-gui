import { afterEach, describe, expect, it, jest } from '@jest/globals'

import type * as ConfigModule from '../../config'
import type * as KeysModule from '../../keys'

describe('PostHog setup', () => {
  afterEach(() => {
    global.posthog = undefined
  })

  it('saves to AsyncStorage, keeps person profiles and leaves out lifecycle events and surveys', () => {
    const makePostHog = jest.fn()
    const asyncStorage = { getItem: jest.fn(), setItem: jest.fn() }

    // tracking.ts creates the client as it loads, so load a fresh copy:
    jest.isolateModules(() => {
      jest.doMock('posthog-react-native', () => ({
        __esModule: true,
        default: makePostHog
      }))
      jest.doMock('@react-native-async-storage/async-storage', () => ({
        __esModule: true,
        default: asyncStorage
      }))
      jest.doMock('../../keys', () => {
        const actual: typeof KeysModule = jest.requireActual('../../keys')
        return {
          ...actual,
          KEYS: { ...actual.KEYS, POSTHOG_API_KEY: 'phc_test' }
        }
      })
      jest.doMock('../../config', () => {
        const actual: typeof ConfigModule = jest.requireActual('../../config')
        return {
          ...actual,
          CONFIG: { ...actual.CONFIG, POSTHOG_API_HOST: 'https://ph.example' }
        }
      })
      jest.requireActual('../../util/tracking')
    })

    expect(makePostHog).toHaveBeenCalledTimes(1)
    expect(makePostHog).toHaveBeenCalledWith('phc_test', {
      host: 'https://ph.example',
      customStorage: asyncStorage,
      personProfiles: 'always',
      captureAppLifecycleEvents: false,
      disableSurveys: true
    })
  })
})
