import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type { EdgeTransaction } from 'edge-core-js'

import type {
  FiatPluginOpenExternalWebViewParams,
  FiatPluginUi
} from '../../../../plugins/gui/fiatPluginTypes'
import {
  RETURN_URL_FAIL,
  RETURN_URL_PAYMENT
} from '../../../../plugins/gui/providers/common'
import { paybisProvider } from '../../../../plugins/gui/providers/paybisProvider'
import type { FiatPluginOpenWebViewParams } from '../../../../plugins/gui/scenes/FiatPluginWebView'
import {
  installFakeFetch,
  makeTextResponse
} from '../../../../util/fake/fakeFetch'
import {
  fakeFiatWallet,
  getFakeFiatQuote,
  makeFakeFiatUi
} from '../../../../util/fake/fakeFiatProvider'
import { debugLog } from '../../../../util/logger'

jest.mock('../../../../util/logger', () => ({
  ...jest.requireActual<object>('../../../../util/logger'),
  debugLog: jest.fn()
}))
jest.mock('../../../../util/crypto', () => ({
  ...jest.requireActual<object>('../../../../util/crypto'),
  sha512HashAndSign: () => 'test-signature'
}))

const REQUEST_ID = 'request-1'
const btc = { amount: '0.001', currencyCode: 'BTC' }
const usd = { amount: '100.00', currencyCode: 'USD' }

const makeQuoteReply = (direction: 'buy' | 'sell'): unknown => {
  const isBuy = direction === 'buy'
  const method = {
    id: isBuy ? 'method-id-credit-card' : 'method-id-credit-card-out',
    amountFrom: isBuy ? usd : btc,
    amountTo: isBuy ? btc : usd,
    fees: { networkFee: usd, serviceFee: usd, totalFee: usd },
    expiration: '2030-01-01T00:00:00+00:00',
    expiresAt: '2030-01-01T00:00:00+00:00'
  }
  return {
    id: 'quote-1',
    currencyCodeFrom: isBuy ? 'USD' : 'BTC',
    currencyCodeTo: isBuy ? 'BTC' : 'USD',
    requestedAmount: usd,
    requestedAmountType: isBuy ? 'from' : 'to',
    paymentMethods: isBuy ? [method] : undefined,
    payoutMethods: isBuy ? undefined : [method]
  }
}

const showError = jest.fn<FiatPluginUi['showError']>(async () => {})
const trackConversion = jest.fn<FiatPluginUi['trackConversion']>()
const exitScene = jest.fn<FiatPluginUi['exitScene']>()
const send = jest.fn<FiatPluginUi['send']>()

const loggedText = (): string =>
  JSON.stringify(jest.mocked(debugLog).mock.calls)

describe('paybisProvider', () => {
  let fakeFetch: ReturnType<typeof installFakeFetch>
  const externalWebViews: FiatPluginOpenExternalWebViewParams[] = []
  const webViews: FiatPluginOpenWebViewParams[] = []

  /** Approves a 100 USD card trade, which opens its widget. */
  const approve = async (
    direction: 'buy' | 'sell',
    soldAssetId: string = 'NEWCOIN'
  ): Promise<void> => {
    const replies: Record<string, unknown> = {
      '/v2/public/currency/pairs/buy-crypto': {
        data: [
          {
            name: 'method-id-credit-card',
            pairs: [
              { from: 'USD', to: [{ currency: 'BTC', currencyCode: 'BTC' }] }
            ]
          }
        ]
      },
      '/v2/public/currency/pairs/sell-crypto': {
        data: [
          {
            name: 'method-id-credit-card-out',
            pairs: [{ fromAssetId: 'BTC', to: ['USD'] }]
          }
        ]
      },
      '/v2/public/user/test-user/status': { hasTransactions: false },
      '/v2/public/quote': makeQuoteReply(direction),
      '/v2/public/request': {
        requestId: REQUEST_ID,
        oneTimeToken: 'login-secret'
      },
      [`/v2/request/${REQUEST_ID}/payment-details`]: {
        assetId: soldAssetId,
        blockchain: 'newchain',
        network: 'mainnet',
        depositAddress: 'deposit-address',
        currencyCode: 'NEW',
        amount: '1'
      }
    }
    fakeFetch = installFakeFetch(({ url }) => {
      const reply = replies[new URL(url).pathname]
      if (reply == null) throw new Error(`Unexpected fetch ${url}`)
      return makeTextResponse(200, reply)
    })
    const quote = await getFakeFiatQuote(
      paybisProvider,
      {
        apiKey: 'paybis-secret',
        partnerUrl: 'https://paybis.test',
        privateKeyB64: 'a2V5'
      },
      { direction, paymentTypes: ['credit'] }
    )
    const showUi = makeFakeFiatUi({
      exitScene,
      openExternalWebView: async params => {
        externalWebViews.push(params)
      },
      openWebView: async params => {
        webViews.push(params)
      },
      requestPermission: async () => true,
      send,
      showError,
      showToastSpinner: async (_message, promise) => await promise,
      trackConversion,
      waitForAnimationFrame: async () => {}
    })
    await quote.approveQuote({ showUi, coreWallet: fakeFiatWallet })
  }

  beforeEach(() => {
    jest.clearAllMocks()
    exitScene.mockImplementation(async () => {})
    trackConversion.mockImplementation(async () => {})
    externalWebViews.length = 0
    webViews.length = 0
  })

  afterEach(() => {
    fakeFetch.restore()
  })

  it('shows an error that stops the buy confirmation', async () => {
    const error = new Error('Tracking failed')
    trackConversion.mockRejectedValue(error)
    await approve('buy')
    const [{ deeplinkHandler, url }] = externalWebViews
    expect(url).toContain('login-secret')

    await deeplinkHandler?.({
      type: 'fiatProvider',
      direction: 'buy',
      providerId: 'paybis',
      path: '',
      query: { transactionStatus: 'success' },
      uri: 'https://return.edge.app/fiatprovider/buy/paybis?transactionStatus=success&oneTimeToken=login-secret'
    })
    await jest.advanceTimersByTimeAsync(0)

    expect(trackConversion).toHaveBeenCalledWith('Buy_Success', {
      conversionValues: expect.objectContaining({
        fiatProviderId: 'paybis',
        orderId: REQUEST_ID
      })
    })
    expect(showError).toHaveBeenCalledWith(error)
    expect(loggedText()).toContain('/fiatprovider/buy/paybis')
    expect(loggedText()).not.toContain('login-secret')
  })

  it('logs a sell under the Paybis id, not the chain id', async () => {
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    send.mockResolvedValueOnce({ txid: 'txid-1' } as EdgeTransaction)
    await approve('sell', 'BTC')

    await webViews[0].onUrlChange?.(RETURN_URL_PAYMENT)
    await jest.advanceTimersByTimeAsync(0)

    expect(send).toHaveBeenCalledTimes(1)
    expect(trackConversion).toHaveBeenCalledWith('Sell_Success', {
      conversionValues: expect.objectContaining({
        fiatProviderId: 'paybis',
        orderId: REQUEST_ID
      })
    })
    expect(showError).not.toHaveBeenCalled()
  })

  it('names an asset Edge does not know, and opens the widget again', async () => {
    await approve('sell')
    expect(webViews).toHaveLength(1)

    await webViews[0].onUrlChange?.(
      `${RETURN_URL_PAYMENT}?oneTimeToken=login-secret`
    )
    await jest.advanceTimersByTimeAsync(0)

    expect(send).not.toHaveBeenCalled()
    expect(webViews).toHaveLength(2)
    expect(String(showError.mock.calls[0][0])).toBe(
      'Error: Unknown Paybis asset NEWCOIN'
    )
    expect(loggedText()).toContain('widget.paybis.com')
    expect(loggedText()).not.toContain('login-secret')
  })

  it('shows an error thrown while leaving a failed sell', async () => {
    const error = new Error('No scene')
    await approve('sell')
    exitScene.mockRejectedValue(error)

    await webViews[0].onUrlChange?.(RETURN_URL_FAIL)
    await jest.advanceTimersByTimeAsync(0)

    expect(showError.mock.calls).toEqual([[error]])
  })
})
