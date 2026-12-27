import { afterEach, describe, expect, it, jest } from '@jest/globals'
import SafariView from 'react-native-safari-view'

import { rampDeeplinkManager } from '../../../../plugins/ramps/rampDeeplinkHandler'
import { openExternalWebView } from '../../../../plugins/ramps/utils/webViewUtils'
import { debugLog } from '../../../../util/logger'

jest.mock('../../../../util/logger', () => ({
  ...jest.requireActual<object>('../../../../util/logger'),
  debugLog: jest.fn()
}))

const url = 'https://buy.moonpay.com/?apiKey=pk_live&walletAddress=bc1own'

describe('openExternalWebView', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('opens the whole URL, and logs it without the query', async () => {
    const show = jest.spyOn(SafariView, 'show')

    await openExternalWebView({ url })

    expect(show).toHaveBeenCalledWith({ url })
    expect(debugLog).toHaveBeenCalledWith(
      'ramps',
      'openExternalWebView https://buy.moonpay.com/'
    )
  })

  it('drops the deep link handler when the browser does not open', async () => {
    const error = new Error('No browser')
    jest.spyOn(SafariView, 'show').mockImplementation(() => {
      throw error
    })
    const register = jest.spyOn(rampDeeplinkManager, 'register')
    const unregister = jest.spyOn(rampDeeplinkManager, 'unregister')

    await expect(
      openExternalWebView({
        url,
        deeplink: { direction: 'buy', providerId: 'moonpay', handler: () => {} }
      })
    ).rejects.toBe(error)

    expect(unregister).toHaveBeenCalledWith(register.mock.results[0].value)
  })
})
