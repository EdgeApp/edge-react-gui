import { afterEach, describe, expect, it, jest } from '@jest/globals'

import type * as ConfigModule from '../../config'
import type * as KeysModule from '../../keys'

describe('PostHog setup', () => {
  afterEach(() => {
    global.posthog = undefined
  })

  const makePostHog = jest.fn()
  const asyncStorage = { getItem: jest.fn(), setItem: jest.fn() }

  /** Loads a fresh copy of tracking.ts, which creates the client as it loads. */
  const load = (POSTHOG_API_KEY: string, POSTHOG_API_HOST: string): void => {
    makePostHog.mockClear()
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
          KEYS: { ...actual.KEYS, POSTHOG_API_KEY }
        }
      })
      jest.doMock('../../config', () => {
        const actual: typeof ConfigModule = jest.requireActual('../../config')
        return {
          ...actual,
          CONFIG: { ...actual.CONFIG, POSTHOG_API_HOST }
        }
      })
      jest.requireActual('../../util/tracking')
    })
  }

  // An end-to-end build has both blank (`turnReportsOff` in the Masonfile):
  it.each([
    ['', ''],
    ['phc_test', ''],
    ['', 'https://ph.example']
  ])('makes no client for the key %j and the host %j', (key, host) => {
    load(key, host)
    expect(makePostHog).not.toHaveBeenCalled()
    expect(global.posthog).toBeUndefined()
  })

  it('saves to AsyncStorage, keeps person profiles and leaves out lifecycle events and surveys', () => {
    load('phc_test', 'https://ph.example')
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
