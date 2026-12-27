import { describe, expect, it, jest } from '@jest/globals'

import { logoutRequest } from '../../actions/LoginActions'
import { clearFiatProviderDeeplink } from '../../plugins/gui/fiatPlugin'
import { rampDeeplinkManager } from '../../plugins/ramps/rampDeeplinkHandler'
import type { Dispatch, RootState } from '../../types/reduxTypes'
import { getLoginSession } from '../../util/loginSession'

jest.mock('../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>('../../components/services/AirshipInstance'),
  Airship: { clear: jest.fn() }
}))
jest.mock('../../plugins/gui/fiatPlugin', () => ({
  ...jest.requireActual<object>('../../plugins/gui/fiatPlugin'),
  clearFiatProviderDeeplink: jest.fn()
}))

describe('logoutRequest', () => {
  it('forgets the open checkouts of the account', async () => {
    const handler = jest.fn(() => {})
    rampDeeplinkManager.register('buy', 'banxa', handler)
    const session = getLoginSession()

    const logout = jest.fn(async () => {})
    const navigation = { getParent: () => undefined, replace: jest.fn() }
    await logoutRequest(
      navigation as unknown as Parameters<typeof logoutRequest>[0]
    )(
      jest.fn() as unknown as Dispatch,
      () => ({ core: { account: { logout } } } as unknown as RootState)
    )
    expect(logout).toHaveBeenCalledTimes(1)
    expect(getLoginSession()).not.toBe(session)

    expect(clearFiatProviderDeeplink).toHaveBeenCalledTimes(1)
    const result = rampDeeplinkManager.handleDeeplink({
      type: 'ramp',
      direction: 'buy',
      path: '',
      providerId: 'banxa',
      query: {},
      uri: 'https://deep.edge.app/ramp/buy/banxa'
    })
    expect(result.success).toBe(false)
    expect(handler).not.toHaveBeenCalled()
  })
})
