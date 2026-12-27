import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type { EdgeCurrencyWallet, EdgeTransaction } from 'edge-core-js'

import {
  SendErrorBackPressed,
  SendErrorNoTransaction
} from '../../../../plugins/gui/fiatPlugin'
import type {
  FiatPluginOpenExternalWebViewParams,
  FiatPluginUi
} from '../../../../plugins/gui/fiatPluginTypes'
import { banxaProvider } from '../../../../plugins/gui/providers/banxaProvider'
import { RETURN_URL_CANCEL } from '../../../../plugins/gui/providers/common'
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

jest.mock('../../../../util/attestation', () => ({
  attestedJsonHeaders: async () => ({})
}))
jest.mock('../../../../util/network', () => ({
  ...jest.requireActual<object>('../../../../util/network'),
  fetchInfo: async () => ({
    ok: true,
    json: async () => ({ signature: 'test-signature' })
  })
}))

const POLL_MS = 3000
const realFetch = global.fetch

const waitingOrder = {
  data: {
    order: {
      id: 'order-1',
      coin_amount: 0.001,
      wallet_address: 'banxa-deposit-address',
      status: 'waitingPayment'
    }
  }
}

const replies: Record<string, unknown> = {
  '/api/countries': { data: { countries: [{ country_code: 'GB' }] } },
  '/api/countries/us/states': { data: { states: [{ state_code: 'CA' }] } },
  '/api/coins/buy': {
    data: { coins: [{ coin_code: 'BTC', blockchains: [{ code: 'BTC' }] }] }
  },
  '/api/coins/sell': {
    data: { coins: [{ coin_code: 'BTC', blockchains: [{ code: 'BTC' }] }] }
  },
  '/api/fiats/buy': { data: { fiats: [{ fiat_code: 'USD' }] } },
  '/api/fiats/sell': { data: { fiats: [{ fiat_code: 'GBP' }] } },
  '/api/payment-methods': {
    data: {
      payment_methods: [
        {
          id: 7001,
          paymentType: 'CLEARJCNSELLFP',
          name: 'Faster Payments',
          status: 'ACTIVE',
          type: 'CRYPTO_TO_FIAT',
          supported_fiat: ['GBP'],
          supported_coin: ['BTC'],
          transaction_limits: [{ fiat_code: 'GBP', min: '50', max: '5000' }]
        },
        {
          id: 6001,
          paymentType: 'PRIMERCC',
          name: 'Card',
          status: 'ACTIVE',
          type: 'FIAT_TO_CRYPTO',
          supported_fiat: ['USD'],
          supported_coin: ['BTC'],
          transaction_limits: [{ fiat_code: 'USD', min: '50', max: '5000' }]
        }
      ]
    }
  },
  '/api/prices': {
    data: {
      spot_price: '80000',
      prices: [
        {
          payment_method_id: 7001,
          type: 'CRYPTO_TO_FIAT',
          spot_price_fee: '0',
          spot_price_including_fee: '80000',
          coin_amount: '0.001',
          coin_code: 'BTC',
          fiat_amount: '80',
          fiat_code: 'GBP',
          fee_amount: '0',
          network_fee: '0'
        }
      ]
    }
  },
  '/api/orders': {
    data: { order: { id: 'order-1', checkout_url: 'https://pay.banxa.test/x' } }
  }
}

interface WebViewParams {
  onClose: () => void
  onUrlChange: (url: string) => void
}

describe('banxaProvider sell poll', () => {
  const showError = jest.fn(async (_error: unknown) => {})
  const send = jest.fn<() => Promise<EdgeTransaction>>()
  const exitScene = jest.fn<FiatPluginUi['exitScene']>()
  const showToast = jest.fn<FiatPluginUi['showToast']>()
  const trackConversion = jest.fn<FiatPluginUi['trackConversion']>()
  let fetchOrder: () => Promise<unknown>
  let orderFetches = 0

  beforeEach(() => {
    jest.useFakeTimers()
    showError.mockClear()
    exitScene.mockReset()
    exitScene.mockImplementation(async () => {})
    showToast.mockReset()
    showToast.mockImplementation(async () => {})
    trackConversion.mockReset()
    trackConversion.mockImplementation(async () => {})
    send.mockReset()
    // The user is still looking at the send scene:
    send.mockImplementation(async () => await new Promise(() => {}))
    orderFetches = 0
    const fakeFetch = async (url: string): Promise<Response> => {
      const { pathname } = new URL(url)
      let body = replies[pathname]
      if (pathname === '/api/orders/order-1') {
        orderFetches++
        body = await fetchOrder()
      }
      if (body == null) throw new Error(`Unexpected fetch ${url}`)
      return { ok: true, json: async () => body } as unknown as Response
    }
    global.fetch = fakeFetch as typeof global.fetch
  })

  afterEach(() => {
    global.fetch = realFetch
    jest.useRealTimers()
  })

  /** Approves a sell and brings the widget to its status page. */
  const openWidget = async (): Promise<WebViewParams> => {
    const provider = await banxaProvider.makeProvider({
      deviceId: 'test-device',
      io: {
        store: {
          deleteItem: async () => {},
          listItemIds: async () => [],
          getItem: async () => 'test-username',
          setItem: async () => {}
        },
        makeUuid: async () => 'test-uuid'
      },
      getTokenId: () => null,
      getTokenIdFromContract: () => undefined,
      apiKeys: {
        apiKey: 'test-api-key',
        hmacUser: 'test-hmac-user',
        partnerUrl: 'https://banxa.test'
      }
    })
    const regionCode = { countryCode: 'GB' }
    await provider.getSupportedAssets({
      direction: 'sell',
      paymentTypes: ['fasterpayments'],
      regionCode
    })
    const quote = await provider.getQuote({
      pluginId: 'bitcoin',
      tokenId: null,
      displayCurrencyCode: 'BTC',
      exchangeAmount: '80',
      fiatCurrencyCode: 'iso:GBP',
      amountType: 'fiat',
      direction: 'sell',
      regionCode,
      paymentTypes: ['fasterpayments'],
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
      pluginUtils: {} as Parameters<typeof provider.getQuote>[0]['pluginUtils']
    })

    let webView: WebViewParams | undefined
    const showUi = {
      requestPermission: async () => true,
      openWebView: async (params: WebViewParams) => {
        webView = params
      },
      exitScene,
      showError,
      showToast,
      send,
      trackConversion
    } as unknown as FiatPluginUi
    const coreWallet = {
      id: 'wallet-1',
      currencyConfig: {
        allTokens: {},
        currencyInfo: {
          currencyCode: 'BTC',
          denominations: [{ name: 'BTC', multiplier: '100000000' }]
        }
      },
      getAddresses: async () => [
        { addressType: 'segwitAddress', publicAddress: 'my-address' }
      ]
    } as unknown as EdgeCurrencyWallet
    await quote.approveQuote({ showUi, coreWallet })
    if (webView == null) throw new Error('The widget did not open')
    webView.onUrlChange('https://pay.banxa.test/status/order-1')
    return webView
  }

  it('shows a repeated failure once', async () => {
    fetchOrder = async () => {
      throw new Error('Banxa is down')
    }
    await openWidget()
    await jest.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(orderFetches).toBe(3)
    expect(showError).toHaveBeenCalledTimes(1)
  })

  it('opens one send scene however long the user takes', async () => {
    fetchOrder = async () => waitingOrder
    await openWidget()
    await jest.advanceTimersByTimeAsync(POLL_MS * 4)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('opens nothing when the widget closes during a poll', async () => {
    let reply: (body: unknown) => void = () => {}
    fetchOrder = async () =>
      await new Promise(resolve => {
        reply = resolve
      })
    const webView = await openWidget()
    await jest.advanceTimersByTimeAsync(POLL_MS)
    expect(orderFetches).toBe(1)

    webView.onClose()
    reply(waitingOrder)
    await jest.advanceTimersByTimeAsync(POLL_MS)
    expect(send).not.toHaveBeenCalled()
    expect(showError).not.toHaveBeenCalled()
  })

  it('counts a sale whose transaction id Banxa refuses', async () => {
    fetchOrder = async () => waitingOrder
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    send.mockResolvedValueOnce({ txid: 'txid-1' } as EdgeTransaction)
    // The fake server has no reply for the confirm request:
    await openWidget()
    await jest.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(orderFetches).toBe(1)
    expect(trackConversion).toHaveBeenCalledTimes(1)
    expect(trackConversion).toHaveBeenCalledWith('Sell_Success', {
      conversionValues: expect.objectContaining({
        fiatProviderId: 'banxa',
        orderId: 'order-1'
      })
    })
    expect(showError).not.toHaveBeenCalled()
  })

  it('explains a send that made no transaction', async () => {
    fetchOrder = async () => waitingOrder
    send.mockRejectedValueOnce(new Error(SendErrorNoTransaction))
    await openWidget()
    await jest.advanceTimersByTimeAsync(POLL_MS)
    expect(exitScene).toHaveBeenCalledTimes(1)
    expect(showToast).toHaveBeenCalledTimes(1)
    expect(showError).not.toHaveBeenCalled()
  })

  it('shows an error thrown while leaving the send scene', async () => {
    const error = new Error('No scene')
    fetchOrder = async () => waitingOrder
    send.mockRejectedValueOnce(new Error(SendErrorBackPressed))
    exitScene.mockRejectedValueOnce(error)
    await openWidget()
    await jest.advanceTimersByTimeAsync(POLL_MS)
    expect(showError.mock.calls).toEqual([[error]])
  })

  it('shows an error thrown while leaving a cancelled sell', async () => {
    const error = new Error('No scene')
    fetchOrder = async () => waitingOrder
    exitScene.mockRejectedValueOnce(error)
    const webView = await openWidget()
    webView.onUrlChange(RETURN_URL_CANCEL)
    await jest.advanceTimersByTimeAsync(0)
    expect(showError.mock.calls).toEqual([[error]])
  })
})

describe('banxaProvider buy', () => {
  const showError = jest.fn<FiatPluginUi['showError']>(async () => {})
  const showToast = jest.fn<FiatPluginUi['showToast']>()
  const exitScene = jest.fn<FiatPluginUi['exitScene']>(async () => {})

  beforeEach(() => {
    // The provider loads one direction's payment methods per day, and the
    // sell tests above used today's:
    jest.useFakeTimers({ now: Date.now() + 2 * 24 * 60 * 60 * 1000 })
    jest.clearAllMocks()
    showToast.mockImplementation(async () => {})
    const fakeFetch = async (url: string): Promise<Response> => {
      const { pathname } = new URL(url)
      const body =
        pathname === '/api/orders/order-1' ? waitingOrder : replies[pathname]
      if (body == null) throw new Error(`Unexpected fetch ${url}`)
      return { ok: true, json: async () => body } as unknown as Response
    }
    global.fetch = fakeFetch as typeof global.fetch
  })

  afterEach(() => {
    global.fetch = realFetch
  })

  /** Approves a card buy, then returns to Edge from a failed payment. */
  const failBuy = async (): Promise<void> => {
    const quote = await getFakeFiatQuote(
      banxaProvider,
      {
        apiKey: 'test-api-key',
        hmacUser: 'test-hmac-user',
        partnerUrl: 'https://banxa.test'
      },
      { direction: 'buy', paymentTypes: ['credit'] }
    )
    const opened: FiatPluginOpenExternalWebViewParams[] = []
    const showUi = makeFakeFiatUi({
      exitScene,
      openExternalWebView: async params => {
        opened.push(params)
      },
      requestPermission: async () => true,
      showError,
      showToast
    })
    await quote.approveQuote({ showUi, coreWallet: fakeFiatWallet })
    await opened[0].deeplinkHandler?.({
      type: 'fiatProvider',
      direction: 'buy',
      providerId: 'banxa',
      path: '',
      query: { status: 'failure?' },
      uri: 'https://deep.edge.app/fiatprovider/buy/banxa?status=failure?&orderId=order-1'
    })
    await jest.advanceTimersByTimeAsync(0)
  }

  it('leaves a failed buy with a toast, and logs no order link', async () => {
    await failBuy()
    expect(showToast).toHaveBeenCalledTimes(1)
    expect(exitScene).toHaveBeenCalledTimes(1)
    const logged = JSON.stringify(jest.mocked(debugLog).mock.calls)
    expect(logged).toContain('/fiatprovider/buy/banxa')
    expect(logged).not.toContain('order-1')
  })

  it('shows an error thrown while leaving a failed buy', async () => {
    const error = new Error('No toast')
    showToast.mockRejectedValue(error)
    await failBuy()
    expect(showError.mock.calls).toEqual([[error]])
    expect(exitScene).not.toHaveBeenCalled()
  })
})
