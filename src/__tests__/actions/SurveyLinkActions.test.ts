import { afterAll, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { Linking } from 'react-native'

import { launchDeepLink } from '../../actions/DeepLinkingActions'
import { linkReferralWithCurrencies } from '../../actions/WalletListActions'
import { CONFIG } from '../../config'
import type { DeepLink } from '../../types/DeepLinkTypes'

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

const account: any = {
  activeWalletIds: [],
  created: daysAgo(400),
  currencyConfig: {},
  currencyWalletErrors: {},
  currencyWallets: {},
  loggedIn: true,
  username: 'bob',
  watch: () => () => {}
}
const state: any = {
  core: {
    account,
    context: { clientId: '1111111111111111' },
    loginDates: { lastLogins: {}, priorLogin: daysAgo(45) }
  },
  ui: { settings: { defaultIsoFiat: 'iso:USD' } }
}
const navigation: any = { navigate: jest.fn() }
const dispatch: any = jest.fn((action: any) =>
  typeof action === 'function' ? action(dispatch, () => state) : action
)
const openURL = jest.spyOn(Linking, 'openURL')

const realDev = __DEV__
const realFakeCore = CONFIG.USE_FAKE_CORE
const setDev = (value: boolean): void => {
  Object.assign(globalThis, { __DEV__: value })
}

beforeEach(() => {
  setDev(false)
  CONFIG.USE_FAKE_CORE = false
  mockIsMaestro.mockReturnValue(false)
  mockUseTestServers.mockReturnValue(false)
  mockIsAgentTestMode.mockReturnValue(false)
  navigation.navigate.mockClear()
  openURL.mockReset()
  openURL.mockResolvedValue(undefined)
})
afterAll(() => {
  setDev(realDev)
  CONFIG.USE_FAKE_CORE = realFakeCore
})

describe('survey links', () => {
  it('opens a push survey with the push fields', async () => {
    await dispatch(launchDeepLink(navigation, push))
    expect(navigation.navigate).toHaveBeenCalledWith('webView', {
      title: 'Survey',
      uri: `${SURVEY}#eligible=true&recency=31-60&channel=push`
    })
  })

  it('opens a card survey in the browser with the card fields', async () => {
    await dispatch(linkReferralWithCurrencies(navigation, SURVEY))
    expect(openURL).toHaveBeenCalledWith(
      `${SURVEY}#eligible=true&recency=31-60&channel=card`
    )
  })

  it('opens a card survey in the app with the card fields', async () => {
    await dispatch(linkReferralWithCurrencies(navigation, SURVEY_SCENE))
    expect(navigation.navigate).toHaveBeenCalledWith('webView', {
      title: 'Survey',
      uri: `${SURVEY}#eligible=true&recency=31-60&channel=card`
    })
  })

  it('opens any other card link as is', async () => {
    const uri = 'https://edge.app/promo?eligible=1#top'
    await dispatch(linkReferralWithCurrencies(navigation, uri))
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
    ['maestro', () => mockIsMaestro.mockReturnValue(true)],
    ['test server', () => mockUseTestServers.mockReturnValue(true)],
    ['agent test', () => mockIsAgentTestMode.mockReturnValue(true)]
  ])('marks a %s build as not eligible', async (_name, turnOn) => {
    turnOn()
    await dispatch(linkReferralWithCurrencies(navigation, SURVEY))
    expect(openURL).toHaveBeenCalledWith(
      `${SURVEY}#eligible=false&recency=31-60&channel=card`
    )
  })
})
