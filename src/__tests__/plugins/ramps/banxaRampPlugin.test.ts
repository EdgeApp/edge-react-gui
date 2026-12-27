import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import { showError } from '../../../components/services/AirshipInstance'
import { banxaRampPlugin } from '../../../plugins/ramps/banxa/banxaRampPlugin'
import type {
  RampPlugin,
  RampPluginConfig,
  RampQuoteRequest
} from '../../../plugins/ramps/rampPluginTypes'

jest.mock('../../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>('../../../components/services/AirshipInstance'),
  showError: jest.fn(),
  showToast: jest.fn(),
  showToastSpinner: async (_message: string, promise: Promise<unknown>) =>
    await promise
}))
jest.mock('../../../components/services/PermissionsManager', () => ({
  ...jest.requireActual<object>(
    '../../../components/services/PermissionsManager'
  ),
  requestPermissionOnSettings: async () => false
}))
jest.mock('../../../util/attestation', () => ({
  attestedJsonHeaders: async () => ({})
}))
jest.mock('../../../util/network', () => ({
  ...jest.requireActual<object>('../../../util/network'),
  fetchInfo: async () => ({
    ok: true,
    json: async () => ({ signature: 'test-signature' })
  })
}))

const VIETQR_ID = 6186
const CREDIT_ID = 7001

const paymentMethods = {
  data: {
    payment_methods: [
      {
        // Field shape from the Banxa payment methods listing:
        id: VIETQR_ID,
        paymentType: 'OSLFCVIETQR',
        name: 'VietQR',
        status: 'ACTIVE',
        type: 'FIAT_TO_CRYPTO',
        supported_fiat: ['VND'],
        supported_coin: ['BTC'],
        transaction_limits: [
          { fiat_code: 'VND', min: '500000', max: '500000000' }
        ]
      },
      {
        // Sells must still quote, so an empty sell result can't pass by accident:
        id: CREDIT_ID,
        paymentType: 'CHECKOUTPO',
        name: 'Card',
        status: 'ACTIVE',
        type: 'CRYPTO_TO_FIAT',
        supported_fiat: ['VND'],
        supported_coin: ['BTC'],
        transaction_limits: [
          { fiat_code: 'VND', min: '500000', max: '500000000' }
        ]
      }
    ]
  }
}

const priceRequests: URLSearchParams[] = []
const realFetch = global.fetch

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    json: async () => body,
    text: async () => JSON.stringify(body)
  } as unknown as Response)

const fakeFetch = async (url: string): Promise<Response> => {
  const { pathname, searchParams } = new URL(url)
  switch (pathname) {
    case '/api/countries':
      return jsonResponse({
        data: { countries: [{ country_code: 'VN' }] }
      })
    case '/api/countries/us/states':
      return jsonResponse({ data: { states: [{ state_code: 'CA' }] } })
    case '/api/coins/buy':
    case '/api/coins/sell':
      return jsonResponse({
        data: {
          coins: [{ coin_code: 'BTC', blockchains: [{ code: 'BTC' }] }]
        }
      })
    case '/api/fiats/buy':
    case '/api/fiats/sell':
      return jsonResponse({ data: { fiats: [{ fiat_code: 'VND' }] } })
    case '/api/payment-methods':
      return jsonResponse(paymentMethods)
    case '/api/prices': {
      priceRequests.push(searchParams)
      return jsonResponse({
        data: {
          spot_price: '2500000000',
          prices: [
            {
              payment_method_id: Number(searchParams.get('payment_method_id')),
              type: 'FIAT_TO_CRYPTO',
              spot_price_fee: '0',
              spot_price_including_fee: '2500000000',
              coin_amount: '0.001',
              coin_code: 'BTC',
              fiat_amount: '2500000',
              fiat_code: 'VND',
              fee_amount: '0',
              network_fee: '0'
            }
          ]
        }
      })
    }
  }
  throw new Error(`Unexpected fetch ${url}`)
}

const makePlugin = (
  navigation: object = {},
  onLogEvent: RampPluginConfig['onLogEvent'] = () => {}
): RampPlugin => {
  const config: RampPluginConfig = {
    initOptions: {
      apiKey: 'test-api-key',
      hmacUser: 'test-hmac-user',
      apiUrl: 'https://banxa.test'
    },
    store: {
      deleteItem: async () => {},
      listItemIds: async () => [],
      getItem: async () => 'test-username',
      setItem: async () => {}
    },

    account: {
      currencyConfig: {
        bitcoin: { allTokens: {}, currencyInfo: { currencyCode: 'BTC' } }
      }
    } as unknown as RampPluginConfig['account'],
    navigation: navigation as RampPluginConfig['navigation'],
    onLogEvent,
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    disklet: {} as RampPluginConfig['disklet']
  }
  return banxaRampPlugin(config)
}

const makeRequest = (
  direction: RampQuoteRequest['direction']
): RampQuoteRequest => ({
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  wallet: { currencyInfo: { pluginId: 'bitcoin' } } as EdgeCurrencyWallet,
  tokenId: null,
  displayCurrencyCode: 'BTC',
  fiatCurrencyCode: 'iso:VND',
  amountType: 'fiat',
  amountQuery: { exchangeAmount: '2500000' },
  direction,
  regionCode: { countryCode: 'VN' }
})

describe('banxaRampPlugin VietQR', () => {
  beforeEach(() => {
    priceRequests.length = 0
    global.fetch = fakeFetch as typeof global.fetch
  })

  afterEach(() => {
    global.fetch = realFetch
  })

  it('quotes a VND buy with the Banxa VietQR payment method', async () => {
    const quotes = await makePlugin().fetchQuotes(makeRequest('buy'))
    const vietqr = quotes.find(quote => quote.paymentType === 'vietqr')

    expect(vietqr).toMatchObject({
      direction: 'buy',
      fiatAmount: '2500000',
      fiatCurrencyCode: 'iso:VND',
      cryptoAmount: '0.001'
    })
    const vietqrPrice = priceRequests.find(
      params => params.get('payment_method_id') === String(VIETQR_ID)
    )
    expect(vietqrPrice?.get('source')).toBe('VND')
    expect(vietqrPrice?.get('target')).toBe('BTC')
  })

  it('does not quote VietQR on the sell path', async () => {
    const quotes = await makePlugin().fetchQuotes(makeRequest('sell'))

    expect(quotes.map(quote => quote.paymentType)).toEqual(['credit'])
    expect(
      priceRequests.map(params => params.get('payment_method_id'))
    ).toEqual([String(CREDIT_ID)])
  })
})

interface WebViewParams {
  onClose: () => void
  onUrlChange: (url: string) => Promise<void>
}

describe('banxaRampPlugin sell poll', () => {
  const POLL_MS = 3000
  const navigate = jest.fn<(scene: string, params: unknown) => void>()
  let fetchOrder: () => Promise<Response>
  let orderFetches = 0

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

  beforeEach(() => {
    jest.useFakeTimers()
    navigate.mockClear()
    jest.mocked(showError).mockClear()
    orderFetches = 0
    const fetchWithOrders = async (
      url: string,
      opts?: RequestInit
    ): Promise<Response> => {
      const { pathname } = new URL(url)
      if (pathname === '/api/orders' && opts?.method === 'POST') {
        return jsonResponse({
          data: {
            order: { id: 'order-1', checkout_url: 'https://pay.banxa.test/x' }
          }
        })
      }
      if (pathname === '/api/orders/order-1') {
        orderFetches++
        return await fetchOrder()
      }
      return await fakeFetch(url)
    }
    global.fetch = fetchWithOrders as typeof global.fetch
  })

  afterEach(() => {
    global.fetch = realFetch
    jest.useRealTimers()
  })

  /** Approves a sell and brings the widget to its status page. */
  const openWidget = async (): Promise<WebViewParams> => {
    const plugin = makePlugin({ navigate, pop: jest.fn() })
    const [quote] = await plugin.fetchQuotes(makeRequest('sell'))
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
    await quote.approveQuote({ coreWallet })
    const call = navigate.mock.calls.find(
      ([scene]) => scene === 'guiPluginWebView'
    )
    const webView = call?.[1] as WebViewParams
    await webView.onUrlChange('https://pay.banxa.test/status/order-1')
    return webView
  }

  const sendScenes = (): unknown[] =>
    navigate.mock.calls.filter(([scene]) => scene === 'send2')

  it('shows a repeated failure once, until a poll succeeds', async () => {
    fetchOrder = async () => {
      throw new Error('Banxa is down')
    }
    await openWidget()
    await jest.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(orderFetches).toBe(3)
    expect(showError).toHaveBeenCalledTimes(1)

    const pending = { ...waitingOrder.data.order, status: 'pendingPayment' }
    fetchOrder = async () => jsonResponse({ data: { order: pending } })
    await jest.advanceTimersByTimeAsync(POLL_MS)
    fetchOrder = async () => {
      throw new Error('Banxa is down')
    }
    await jest.advanceTimersByTimeAsync(POLL_MS)
    expect(showError).toHaveBeenCalledTimes(2)
  })

  it('opens the send scene once when payment is due', async () => {
    fetchOrder = async () => jsonResponse(waitingOrder)
    await openWidget()
    await jest.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(sendScenes()).toHaveLength(1)
  })

  it('opens nothing when the widget closes during a poll', async () => {
    let reply: (response: Response) => void = () => {}
    fetchOrder = async () =>
      await new Promise<Response>(resolve => {
        reply = resolve
      })
    const webView = await openWidget()
    await jest.advanceTimersByTimeAsync(POLL_MS)
    expect(orderFetches).toBe(1)

    webView.onClose()
    reply(jsonResponse(waitingOrder))
    await jest.advanceTimersByTimeAsync(POLL_MS)
    expect(sendScenes()).toHaveLength(0)
    expect(showError).not.toHaveBeenCalled()
  })
})
