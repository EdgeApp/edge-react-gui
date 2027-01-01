import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import { surveyShows } from '../../../rigs/survey'
import { makeDeviceContext } from '../../../test/deviceContext'
import { commandFailure } from '../../../test/fakeDevice'
import {
  makeScenePhone,
  runOnScenes,
  type SceneElement
} from '../../../test/fakeScenes'
import type * as Mocks from '../../../test/walletSpecMocks'
import spec from './survey.e2e'

const TITLE = 'How Did You Discover Edge?'

/** The install, which the mocked rigs sign in to. */
const mockApp = {
  logins: 0,
  /** The login the survey comes at. */
  comesAt: 1,
  dismissed: false,
  open: false,
  /** Dismiss leaves the survey open. */
  stuck: false,
  /** What was tapped on the survey. */
  taps: [] as string[],
  /** It comes again after it was dismissed, this many ms after a login. */
  comesBack: undefined as number | undefined
}
const mockLogin = async (): Promise<void> => {
  mockApp.logins += 1
  mockApp.open = !mockApp.dismissed && mockApp.logins >= mockApp.comesAt
  if (mockApp.dismissed && mockApp.comesBack != null) {
    setTimeout(() => {
      mockApp.open = true
    }, mockApp.comesBack)
  }
}

jest.mock('../../../rigs/launch', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').launch()
)
jest.mock('../../../rigs/login', () => ({
  signInWithPassword: async () => {
    await mockLogin()
  }
}))
jest.mock('../../../rigs/modals', () => ({
  ...jest.requireActual<object>('../../../rigs/modals'),
  declineNotifications: async () => {},
  dismissWeb3Offer: async () => {}
}))
jest.mock('../../../rigs/hiddenBalances', () => ({
  waitForCard: async () => {}
}))
jest.mock('../../../rigs/savedAccounts', () => ({
  relaunchByPin: async () => {
    await mockLogin()
  }
}))

const draw = (): SceneElement[] =>
  !mockApp.open
    ? [{ text: 'Total Balance' }]
    : [
        { text: TITLE },
        {
          text: 'Submit',
          tap: () => {
            mockApp.taps.push('Submit')
          }
        },
        {
          text: 'Dismiss',
          tap: () => {
            mockApp.taps.push('Dismiss')
            if (mockApp.stuck) return
            mockApp.open = false
            mockApp.dismissed = true
          }
        }
      ]

const run = async (): ReturnType<typeof runOnScenes> =>
  await runOnScenes(spec.scenarios.oncePerInstall, makeScenePhone(draw))

describe('the install survey spec', () => {
  beforeEach(() => {
    Object.assign(mockApp, {
      logins: 0,
      comesAt: 1,
      dismissed: false,
      open: false,
      stuck: false,
      taps: [],
      comesBack: undefined
    })
  })

  it.each([1, 2])('passes when it comes at login %i, once', async comesAt => {
    mockApp.comesAt = comesAt
    const { error, reached } = await run()
    expect(error).toBeUndefined()
    expect(reached).toEqual(['survey', 'not-asked-again'])
    // Never an answer, which is `SurveyModal.test.tsx`'s:
    expect(mockApp.taps).toEqual(['Dismiss'])
  })

  it('fails when it never comes', async () => {
    mockApp.comesAt = 9
    expect(String((await run()).error)).toContain('did not come at the first')
  })

  it.each([0, 15000])(
    'fails when it comes again %i ms after the next login',
    async comesBack => {
      mockApp.comesBack = comesBack
      const { error, reached } = await run()
      expect(String(error)).toContain('came up again after')
      expect(reached).toEqual(['survey'])
    }
  )

  it('fails when Dismiss leaves it open', async () => {
    mockApp.stuck = true
    const { error, reached } = await run()
    expect(String(error)).toContain('still How Did You Discover Edge?')
    expect(reached).toEqual(['survey'])
  })

  it('gives it 20 s to come after a login', async () => {
    const device = makeScenePhone(() => [])
    let waited: number | undefined
    device.assertVisible = async (...args) => {
      waited = (args[0] as { timeout?: number }).timeout
      throw commandFailure('nothing')
    }
    expect(await surveyShows(makeDeviceContext(device))).toBe(false)
    expect(waited).toBe(20000)
  })
})
