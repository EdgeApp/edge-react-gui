import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import { launchDeepLink } from '../../actions/DeepLinkingActions'
import { Airship } from '../../components/services/AirshipInstance'
import type { DeepLink } from '../../types/DeepLinkTypes'
import type {
  Action,
  Dispatch,
  RootState,
  ThunkAction
} from '../../types/reduxTypes'
import { fakeLoggedInDeepLinkState } from '../../util/fake/fakeDeepLinkState'
import {
  fakeNavigation,
  fakeNavigatorState
} from '../../util/fake/fakeSceneProps'

const showSpy = jest.spyOn(Airship, 'show')
const navigate = jest.spyOn(fakeNavigation, 'navigate')
const getState = jest
  .spyOn(fakeNavigation, 'getState')
  .mockReturnValue(
    fakeNavigatorState(['edgeApp'], fakeNavigatorState(['home', 'webView']))
  )

const loggedIn = fakeLoggedInDeepLinkState()
const state: RootState = {
  ...loggedIn,
  ui: {
    ...loggedIn.ui,
    exchangeInfo: {
      ...loggedIn.ui.exchangeInfo,
      buy: { disablePlugins: { creditcard: true, libertyx: true } },
      sell: { disablePlugins: {} }
    }
  }
}
// The cast covers the two overloads, which one arrow function cannot declare:
const dispatch: Dispatch = ((action: Action | ThunkAction<unknown>) =>
  typeof action === 'function'
    ? action(dispatch, () => state)
    : action) as Dispatch

const follow = async (link: DeepLink): Promise<boolean> =>
  await launchDeepLink(fakeNavigation, link)(dispatch, () => state)

const refusedLinks: Array<[string, DeepLink]> = [
  [
    'an unknown plugin',
    { type: 'plugin', pluginId: 'nope', path: '', query: {} }
  ],
  [
    'a disabled plugin',
    { type: 'plugin', pluginId: 'libertyx', path: '', query: {} }
  ],
  ['an unknown fiat plugin', { type: 'fiatPlugin', pluginId: 'nope' }],
  ['a disabled fiat plugin', { type: 'fiatPlugin', pluginId: 'creditcard' }],
  ['a modal this app does not open', { type: 'modal', modalName: 'test' }],
  [
    'a ramp link with no ramp waiting for it',
    {
      type: 'ramp',
      direction: 'buy',
      providerId: 'nope',
      path: '',
      query: {},
      uri: 'edge://ramp/buy/nope'
    }
  ],
  [
    'a provider link with no buy or sell flow waiting for it',
    {
      type: 'fiatProvider',
      direction: 'buy',
      providerId: 'nope',
      path: '',
      query: {},
      uri: 'edge://fiatprovider/buy/nope'
    }
  ],
  [
    'a scene this app does not have',
    {
      type: 'scene',
      // A link can carry any text here:
      sceneName: 'webVeiw' as 'webView',
      query: {}
    }
  ],
  [
    'a campaign link around an unknown plugin',
    {
      type: 'marketing',
      campaignId: 'promo',
      link: { type: 'plugin', pluginId: 'nope', path: '', query: {} }
    }
  ]
]

describe('launchDeepLink refused links', () => {
  beforeEach(() => {
    showSpy.mockReset()
    showSpy.mockResolvedValue(undefined)
    navigate.mockReset()
  })

  it.each(refusedLinks)('reports %s as not followed', async (_, link) => {
    expect(await follow(link)).toBe(false)
    // The refusal is an error dropdown:
    expect(showSpy).toHaveBeenCalledTimes(1)
  })

  it('reports a payment link no wallet can use as not followed', async () => {
    const link: DeepLink = {
      type: 'other',
      protocol: 'nosuchcoin',
      uri: 'nosuchcoin:1234'
    }
    expect(await follow(link)).toBe(false)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('reports a scene in a nested navigator as followed', async () => {
    const link: DeepLink = { type: 'scene', sceneName: 'webView', query: {} }
    expect(await follow(link)).toBe(true)
    expect(navigate).toHaveBeenCalledWith('webView', {})
    expect(showSpy).not.toHaveBeenCalled()
  })

  it('follows a scene link when the open app does not report its scenes', async () => {
    getState.mockReturnValueOnce(fakeNavigatorState(['edgeApp']))
    const link: DeepLink = { type: 'scene', sceneName: 'webView', query: {} }
    expect(await follow(link)).toBe(true)
    expect(navigate).toHaveBeenCalledWith('webView', {})
    expect(showSpy).not.toHaveBeenCalled()
  })

  it('passes on the error when opening a scene fails', async () => {
    navigate.mockImplementation(() => {
      throw new Error('Scene failed')
    })
    const link: DeepLink = { type: 'scene', sceneName: 'webView', query: {} }
    await expect(follow(link)).rejects.toThrow('Scene failed')
  })
})
