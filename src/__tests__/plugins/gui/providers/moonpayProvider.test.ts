import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import { SendErrorNoTransaction } from '../../../../plugins/gui/fiatPlugin'
import type {
  FiatPluginOpenExternalWebViewParams,
  FiatPluginUi
} from '../../../../plugins/gui/fiatPluginTypes'
import { RETURN_URL_PAYMENT } from '../../../../plugins/gui/providers/common'
import { moonpayProvider } from '../../../../plugins/gui/providers/moonpayProvider'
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
jest.mock('../../../../plugins/gui/providers/moonpaySign', () => ({
  signMoonpayUrl: async (url: string) => url
}))

const limits = { maxAmount: 5000, minAmount: 20 }
const cryptoLimits = { maxAmount: 2, minAmount: 0.0001 }
const support = {
  maxBuyAmount: null,
  minBuyAmount: null,
  isSellSupported: true,
  isSupportedInUS: true
}
const replies: Record<string, unknown> = {
  '/v3/currencies': [
    {
      type: 'crypto',
      code: 'btc',
      name: 'Bitcoin',
      metadata: { contractAddress: null, networkCode: 'bitcoin' },
      ...cryptoLimits,
      ...support
    },
    { type: 'fiat', code: 'usd', name: 'US Dollar', ...limits, ...support }
  ],
  '/v3/countries': [
    { alpha2: 'US', isAllowed: true, isBuyAllowed: true, isSellAllowed: true }
  ],
  '/v3/currencies/btc/buy_quote/': {
    baseCurrencyCode: 'usd',
    baseCurrencyAmount: 95,
    quoteCurrencyAmount: 0.001,
    quoteCurrencyCode: 'btc',
    totalAmount: 100
  },
  '/v3/currencies/btc/sell_quote/': {
    baseCurrencyCode: 'btc',
    baseCurrencyAmount: 0.001,
    quoteCurrencyAmount: 100
  }
}

const showError = jest.fn<FiatPluginUi['showError']>(async () => {})
const trackConversion = jest.fn<FiatPluginUi['trackConversion']>()
const buttonModal = jest.fn(async () => undefined)
const send = jest.fn<FiatPluginUi['send']>()
const showToast = jest.fn<FiatPluginUi['showToast']>()

const loggedText = (): string =>
  JSON.stringify(jest.mocked(debugLog).mock.calls)

describe('moonpayProvider', () => {
  let fakeFetch: ReturnType<typeof installFakeFetch>

  beforeEach(() => {
    jest.clearAllMocks()
    trackConversion.mockImplementation(async () => {})
    showToast.mockImplementation(async () => {})
    fakeFetch = installFakeFetch(({ url }) => {
      const reply = replies[new URL(url).pathname]
      if (reply == null) throw new Error(`Unexpected fetch ${url}`)
      return makeTextResponse(200, reply)
    })
  })

  afterEach(() => {
    fakeFetch.restore()
  })

  const openBuyWidget =
    async (): Promise<FiatPluginOpenExternalWebViewParams> => {
      const quote = await getFakeFiatQuote(moonpayProvider, 'pk_secret', {
        direction: 'buy',
        paymentTypes: ['credit']
      })
      const opened: FiatPluginOpenExternalWebViewParams[] = []
      const showUi = makeFakeFiatUi({
        buttonModal,
        openExternalWebView: async params => {
          opened.push(params)
        },
        showError,
        trackConversion
      })
      await quote.approveQuote({ showUi, coreWallet: fakeFiatWallet })
      return opened[0]
    }

  const openSellWidget = async (): Promise<FiatPluginOpenWebViewParams> => {
    const quote = await getFakeFiatQuote(moonpayProvider, 'pk_secret', {
      direction: 'sell',
      paymentTypes: ['ach']
    })
    const opened: FiatPluginOpenWebViewParams[] = []
    const showUi = makeFakeFiatUi({
      openWebView: async params => {
        opened.push(params)
      },
      send,
      showError,
      showToast,
      trackConversion
    })
    await quote.approveQuote({ showUi, coreWallet: fakeFiatWallet })
    return opened[0]
  }

  const buyLink: Parameters<
    NonNullable<FiatPluginOpenExternalWebViewParams['deeplinkHandler']>
  >[0] = {
    type: 'fiatProvider',
    direction: 'buy',
    providerId: 'moonpay',
    path: '',
    query: { transactionId: 'tx1', transactionStatus: 'pending' },
    uri: 'https://deep.edge.app/fiatprovider/buy/moonpay?transactionId=tx1&walletAddress=bc1own'
  }

  it('tracks a buy, and logs neither the key nor the address', async () => {
    const { deeplinkHandler, url } = await openBuyWidget()
    expect(url).toContain('pk_secret')

    await deeplinkHandler?.(buyLink)
    await jest.advanceTimersByTimeAsync(0)

    expect(trackConversion).toHaveBeenCalledTimes(1)
    expect(trackConversion).toHaveBeenCalledWith('Buy_Success', {
      conversionValues: expect.objectContaining({
        fiatProviderId: 'moonpay',
        orderId: 'tx1'
      })
    })
    expect(buttonModal).toHaveBeenCalledTimes(1)
    expect(showError).not.toHaveBeenCalled()
    expect(loggedText()).toContain('transactionId=tx1')
    expect(loggedText()).not.toMatch(/pk_secret|my-address|bc1own/)
  })

  it('shows an error that stops the buy confirmation', async () => {
    const error = new Error('Tracking failed')
    trackConversion.mockRejectedValue(error)
    const { deeplinkHandler } = await openBuyWidget()

    await deeplinkHandler?.(buyLink)
    await jest.advanceTimersByTimeAsync(0)

    expect(showError).toHaveBeenCalledWith(error)
    expect(buttonModal).not.toHaveBeenCalled()
  })

  const paymentUrl = `${RETURN_URL_PAYMENT}moonpay/bitcoin/?baseCurrencyAmount=0.001&baseCurrencyCode=btc&depositWalletAddress=bc1deposit&transactionId=tx2`

  it('sends the sold coins to the order, and logs no address', async () => {
    send.mockImplementation(async () => await new Promise(() => {}))
    const { onUrlChange } = await openSellWidget()

    await onUrlChange?.(paymentUrl)
    await jest.advanceTimersByTimeAsync(0)

    expect(send.mock.calls[0][0].spendInfo?.spendTargets).toEqual([
      { nativeAmount: '100000', publicAddress: 'bc1deposit' }
    ])
    expect(loggedText()).toContain('transactionId=tx2')
    expect(loggedText()).not.toMatch(/pk_secret|my-address|bc1deposit/)
  })

  it('names the problem when the redirect lacks the order', async () => {
    const { onUrlChange } = await openSellWidget()

    await onUrlChange?.(RETURN_URL_PAYMENT)
    await jest.advanceTimersByTimeAsync(0)

    expect(send).not.toHaveBeenCalled()
    expect(String(showError.mock.calls[0][0])).toBe(
      'Error: Moonpay missing parameters'
    )
  })

  it('shows an error thrown while handling a send that failed', async () => {
    const error = new Error('No toast')
    send.mockRejectedValue(new Error(SendErrorNoTransaction))
    showToast.mockRejectedValue(error)
    const { onUrlChange } = await openSellWidget()

    await onUrlChange?.(paymentUrl)
    await jest.advanceTimersByTimeAsync(0)

    expect(showError.mock.calls).toEqual([[error]])
  })
})
