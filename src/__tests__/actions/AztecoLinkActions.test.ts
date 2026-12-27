import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type { EdgeAccount } from 'edge-core-js'

import { launchDeepLink } from '../../actions/DeepLinkingActions'
import { Airship } from '../../components/services/AirshipInstance'
import type { DeepLink } from '../../types/DeepLinkTypes'
import type { Dispatch, RootState } from '../../types/reduxTypes'
import { fakeLoggedInDeepLinkState } from '../../util/fake/fakeDeepLinkState'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'

const link: DeepLink = {
  type: 'azteco',
  uri: 'https://azte.co/partners/fakeKey?ADDRESS='
}

const makeState = (addresses: Array<{ publicAddress: string }>): RootState => {
  // Only the fields the voucher path reads:
  const currencyWallets: unknown = {
    btc: {
      currencyInfo: { pluginId: 'bitcoin' },
      enabledTokenIds: [],
      getAddresses: async () => addresses
    }
  }
  return fakeLoggedInDeepLinkState({
    account: {
      currencyWallets: currencyWallets as EdgeAccount['currencyWallets'],
      username: 'fake user'
    }
  })
}

// The cast covers the two overloads. A voucher link dispatches nothing:
const dispatch = jest.fn() as unknown as Dispatch

const follow = async (state: RootState): Promise<boolean> =>
  await launchDeepLink(fakeNavigation, link)(dispatch, () => state)

describe('launchDeepLink azteco', () => {
  const realFetch = globalThis.fetch
  const showSpy = jest.spyOn(Airship, 'show')
  const navigate = jest.spyOn(fakeNavigation, 'navigate')
  const warn = jest.spyOn(console, 'warn')
  const fetchMock = jest.fn<typeof fetch>()

  beforeEach(() => {
    showSpy.mockReset()
    showSpy.mockResolvedValue(undefined)
    navigate.mockReset()
    warn.mockReset()
    fetchMock.mockReset()
    globalThis.fetch = fetchMock
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('follows a voucher the service accepts', async () => {
    fetchMock.mockResolvedValue(new Response('OK', { status: 200 }))
    expect(await follow(makeState([{ publicAddress: 'bc1fake' }]))).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://azte.co/partners/fakeKey?ADDRESS=bc1fake'
    )
    expect(warn).not.toHaveBeenCalled()
  })

  it.each([400, 503])(
    'logs the reply when the service answers %s',
    async status => {
      fetchMock.mockResolvedValue(new Response('Code used', { status }))
      expect(await follow(makeState([{ publicAddress: 'bc1fake' }]))).toBe(
        false
      )
      expect(warn).toHaveBeenCalledWith(
        `Azteco redeem failed ${status}: Code used`
      )
      // The user sees an error and lands on the home scene:
      expect(showSpy).toHaveBeenCalledTimes(1)
      expect(navigate).toHaveBeenCalledWith('home')
    }
  )

  it('sends nothing when the wallet has no address', async () => {
    expect(await follow(makeState([]))).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(showSpy).toHaveBeenCalledTimes(1)
  })
})
