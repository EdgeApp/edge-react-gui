import { afterAll, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { Linking } from 'react-native'

import { launchDeepLink } from '../../actions/DeepLinkingActions'
import { linkReferralWithCurrencies } from '../../actions/WalletListActions'
import { CONFIG } from '../../config'
import type { DeepLink } from '../../types/DeepLinkTypes'
import type { Action, Dispatch, ThunkAction } from '../../types/reduxTypes'
import { fakeLoggedInDeepLinkState } from '../../util/fake/fakeDeepLinkState'
import {
  fakeNavigation,
  fakeNavigatorState
} from '../../util/fake/fakeSceneProps'

// These flags read the developer's local config.json. Each test sets them:
const mockIsMaestro = jest.fn<() => boolean>()
const mockUseTestServers = jest.fn<() => boolean>()
jest.mock('../../util/maestro', () => ({
  ...jest.requireActual<object>('../../util/maestro'),
  isMaestro: () => mockIsMaestro(),
  shouldUseTestServers: () => mockUseTestServers()
}))
const mockIsAgentTestMode = jest.fn<() => boolean>()
jest.mock('../../util/agentTestMode', () => ({
  isAgentTestMode: () => mockIsAgentTestMode()
}))

const SURVEY = 'https://1zvfhgkjjfy.typeform.com/to/LehMeyre'
const SURVEY_SCENE = `edge://scene/webView?title=Survey&uri=${encodeURIComponent(
  SURVEY
)}`
const push: DeepLink = {
  type: 'marketing',
  campaignId: 'pmf',
  link: {
    type: 'scene',
    sceneName: 'webView',
    query: { title: 'Survey', uri: SURVEY }
  }
}

const daysAgo = (days: number): Date =>
  new Date(Date.now() - days * 24 * 60 * 60 * 1000)

const state = fakeLoggedInDeepLinkState({
  account: { created: daysAgo(400), username: 'bob' },
  loginDates: { lastLogins: new Map(), priorLogin: daysAgo(45) }
})
const navigate = jest.spyOn(fakeNavigation, 'navigate')
jest
  .spyOn(fakeNavigation, 'getState')
  .mockReturnValue(fakeNavigatorState(['webView']))
// The cast covers the two overloads, which one arrow function cannot declare:
const dispatch: Dispatch = ((action: Action | ThunkAction<unknown>) =>
  typeof action === 'function'
    ? action(dispatch, () => state)
    : action) as Dispatch
const openURL = jest.spyOn(Linking, 'openURL')

const realDev = __DEV__
const realFakeCore = CONFIG.USE_FAKE_CORE
const realE2eStacks = CONFIG.ENABLE_E2E_STACKS
const setDev = (value: boolean): void => {
  Object.assign(globalThis, { __DEV__: value })
}

beforeEach(() => {
  setDev(false)
  CONFIG.USE_FAKE_CORE = false
  CONFIG.ENABLE_E2E_STACKS = false
  mockIsMaestro.mockReturnValue(false)
  mockUseTestServers.mockReturnValue(false)
  mockIsAgentTestMode.mockReturnValue(false)
  navigate.mockClear()
  openURL.mockReset()
  openURL.mockResolvedValue(undefined)
})
afterAll(() => {
  setDev(realDev)
  CONFIG.USE_FAKE_CORE = realFakeCore
  CONFIG.ENABLE_E2E_STACKS = realE2eStacks
})

describe('survey links', () => {
  it('opens a push survey with the push fields', async () => {
    await dispatch(launchDeepLink(fakeNavigation, push))
    expect(navigate).toHaveBeenCalledWith('webView', {
      title: 'Survey',
      uri: `${SURVEY}#eligible=true&recency=31-60&channel=push`
    })
  })

  it('opens a card survey in the browser with the card fields', async () => {
    await dispatch(linkReferralWithCurrencies(fakeNavigation, SURVEY))
    expect(openURL).toHaveBeenCalledWith(
      `${SURVEY}#eligible=true&recency=31-60&channel=card`
    )
  })

  it('opens a card survey in the app with the card fields', async () => {
    await dispatch(linkReferralWithCurrencies(fakeNavigation, SURVEY_SCENE))
    expect(navigate).toHaveBeenCalledWith('webView', {
      title: 'Survey',
      uri: `${SURVEY}#eligible=true&recency=31-60&channel=card`
    })
  })

  it('opens any other card link as is', async () => {
    const uri = 'https://edge.app/promo?eligible=1#top'
    await dispatch(linkReferralWithCurrencies(fakeNavigation, uri))
    expect(openURL).toHaveBeenCalledWith(uri)
  })

  it.each([
    [
      'development',
      () => {
        setDev(true)
      }
    ],
    [
      'fake core',
      () => {
        CONFIG.USE_FAKE_CORE = true
      }
    ],
    [
      'end-to-end test stack',
      () => {
        CONFIG.ENABLE_E2E_STACKS = true
      }
    ],
    ['maestro', () => mockIsMaestro.mockReturnValue(true)],
    ['test server', () => mockUseTestServers.mockReturnValue(true)],
    ['agent test', () => mockIsAgentTestMode.mockReturnValue(true)]
  ])('marks a %s build as not eligible', async (_name, turnOn) => {
    turnOn()
    await dispatch(linkReferralWithCurrencies(fakeNavigation, SURVEY))
    expect(openURL).toHaveBeenCalledWith(
      `${SURVEY}#eligible=false&recency=31-60&channel=card`
    )
  })
})
