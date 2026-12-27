import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import { banxaRampPlugin } from '../../../plugins/ramps/banxa/banxaRampPlugin'
import type {
  RampPlugin,
  RampPluginConfig,
  RampQuoteRequest
} from '../../../plugins/ramps/rampPluginTypes'
import { openExternalWebView } from '../../../plugins/ramps/utils/webViewUtils'
import {
  FAKE_TX,
  fakeBitcoinConfig,
  getConfirmations,
  makeFakeInfoServer,
  makeInfoReply,
  PAYABLE_ORDER,
  SELL_RETURN_URL
} from '../../../util/fake/fakeBanxaOrders'
import { fetchInfo, fetchInfoOnce } from '../../../util/network'

jest.mock('../../../components/modals/AirshipFullScreenSpinner', () => ({
  showFullScreenSpinner: async (_message: string, promise: Promise<unknown>) =>
    await promise
}))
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
  fetchInfo: jest.fn(),
  fetchInfoOnce: jest.fn()
}))
jest.mock('../../../plugins/ramps/utils/webViewUtils', () => ({
  openExternalWebView: jest.fn(async () => 'link-token')
}))

const mockFetchInfo = jest.mocked(fetchInfo)

const mockInfoServer = (order?: object): void => {
  mockFetchInfo.mockImplementation(makeFakeInfoServer(order))
}

const confirmations = (): unknown[] =>
  getConfirmations(mockFetchInfo.mock.calls)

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
const legacyOrders: unknown[] = []
const realFetch = global.fetch

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    json: async () => body,
    text: async () => JSON.stringify(body)
  } as unknown as Response)

const fakeFetch = async (
  url: string,
  options?: RequestInit
): Promise<Response> => {
  const { pathname, searchParams } = new URL(url)
  switch (pathname) {
    case '/api/orders':
      legacyOrders.push(JSON.parse(options?.body as string))
      return jsonResponse({
        data: {
          order: {
            id: 'legacy-1',
            checkout_url: 'https://banxa.test/legacy'
          }
        }
      })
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

const navigate = jest.fn<(scene: string, params: any) => void>()
const pop = jest.fn()
const onLogEvent = jest.fn<(event: string, params?: object) => void>()

const makePlugin = (): RampPlugin => {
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
    navigation: { navigate, pop } as unknown as RampPluginConfig['navigation'],
    onLogEvent,
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    disklet: {} as RampPluginConfig['disklet']
  }
  return banxaRampPlugin(config)
}

const makeRequest = (
  direction: RampQuoteRequest['direction'],
  amountType: RampQuoteRequest['amountType'] = 'fiat'
): RampQuoteRequest => ({
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  wallet: { currencyInfo: { pluginId: 'bitcoin' } } as EdgeCurrencyWallet,
  tokenId: null,
  displayCurrencyCode: 'BTC',
  fiatCurrencyCode: 'iso:VND',
  amountType,
  amountQuery: { exchangeAmount: amountType === 'fiat' ? '2500000' : '0.001' },
  direction,
  regionCode: { countryCode: 'VN' }
})

describe('banxaRampPlugin VietQR', () => {
  beforeEach(() => {
    priceRequests.length = 0
    mockInfoServer()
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

describe('banxaRampPlugin orders', () => {
  const mockFetchInfoOnce = jest.mocked(fetchInfoOnce)
  const mockOpenExternalWebView = jest.mocked(openExternalWebView)

  const coreWallet = {
    id: 'wallet-1',
    currencyConfig: fakeBitcoinConfig,
    currencyInfo: fakeBitcoinConfig.currencyInfo,
    getAddresses: async () => [
      { addressType: 'publicAddress', publicAddress: 'legacy-address' },
      { addressType: 'segwitAddress', publicAddress: 'segwit-address' }
    ]
  } as unknown as EdgeCurrencyWallet

  const approve = async (
    direction: RampQuoteRequest['direction'],
    status: number,
    reply: unknown,
    amountType?: RampQuoteRequest['amountType']
  ): Promise<unknown> => {
    mockFetchInfoOnce.mockResolvedValue(makeInfoReply(status, reply))
    const quotes = await makePlugin().fetchQuotes(
      makeRequest(direction, amountType)
    )
    const paymentType = direction === 'buy' ? 'vietqr' : 'credit'
    const quote = quotes.find(quote => quote.paymentType === paymentType)
    if (quote == null) throw new Error(`No ${paymentType} quote`)
    await quote.approveQuote({ coreWallet })
    expect(mockFetchInfoOnce).toHaveBeenCalledTimes(1)
    return JSON.parse(mockFetchInfoOnce.mock.calls[0][1]?.body as string)
  }

  const checkout = { id: 'order-1', checkoutUrl: 'https://banxa.test/portal' }

  beforeEach(() => {
    legacyOrders.length = 0
    jest.clearAllMocks()
    mockInfoServer()
    global.fetch = fakeFetch as typeof global.fetch
  })

  afterEach(() => {
    global.fetch = realFetch
  })

  it('opens a buy bound by the info server', async () => {
    expect(await approve('buy', 200, checkout)).toEqual({
      orderType: 'buy',
      testnet: false,
      crypto: 'BTC',
      blockchain: 'BTC',
      fiat: 'VND',
      fiatAmount: '2500000',
      walletAddress: 'segwit-address',
      redirectUrl: 'https://deep.edge.app/ramp/buy/banxa',
      paymentMethodId: 'viet-qr',
      externalCustomerId: 'test-username'
    })
    expect(mockOpenExternalWebView.mock.calls[0][0]).toMatchObject({
      url: checkout.checkoutUrl,
      deeplink: { direction: 'buy', providerId: 'banxa' }
    })
    expect(legacyOrders).toEqual([])
  })

  it('opens a sell bound by the info server', async () => {
    expect(await approve('sell', 200, checkout)).toEqual({
      orderType: 'sell',
      testnet: false,
      crypto: 'BTC',
      blockchain: 'BTC',
      fiat: 'VND',
      fiatAmount: '2500000',
      walletAddress: 'segwit-address',
      redirectUrl: 'https://deep.edge.app/redirect/success/',
      paymentMethodId: 'debit-credit-card',
      externalCustomerId: 'test-username'
    })
    expect(navigate).toHaveBeenCalledWith(
      'guiPluginWebView',
      expect.objectContaining({
        url: checkout.checkoutUrl,
        onShouldStartLoad: expect.any(Function)
      })
    )
    expect(legacyOrders).toEqual([])
  })

  it.each(['buy', 'sell'] as const)(
    'binds a %s of a crypto amount',
    async direction => {
      const request = await approve(direction, 200, checkout, 'crypto')
      expect(request).toMatchObject({
        orderType: direction,
        cryptoAmount: '0.001'
      })
      expect(request).not.toHaveProperty('fiatAmount')
    }
  )

  it('reports a buy once Banxa has the payment', async () => {
    await approve('buy', 200, checkout)
    mockInfoServer({ ...PAYABLE_ORDER, status: 'complete' })
    const { deeplink } = mockOpenExternalWebView.mock.calls[0][0]
    await deeplink?.handler({
      type: 'ramp',
      path: '',
      direction: 'buy',
      providerId: 'banxa',
      query: {},
      uri: 'https://deep.edge.app/ramp/buy/banxa'
    })
    expect(onLogEvent).toHaveBeenCalledTimes(1)
    expect(onLogEvent.mock.calls[0][0]).toBe('Buy_Success')
    expect(onLogEvent.mock.calls[0][1]).toMatchObject({
      conversionValues: {
        conversionType: 'buy',
        sourceFiatAmount: '2500000',
        destAmount: { nativeAmount: '150000' },
        orderId: 'order-1'
      }
    })
    expect(pop).toHaveBeenCalledTimes(1)
  })

  /** Returns from the checkout, and gives the send scene's parameters. */
  const openSend = async (): Promise<{ done: Promise<void>; scene: any }> => {
    await approve('sell', 200, checkout)
    mockInfoServer(PAYABLE_ORDER)
    const webView = navigate.mock.calls[0][1]
    const opened = new Promise<any>(resolve => {
      navigate.mockImplementation((_scene, params) => {
        resolve(params)
      })
    })
    const done = webView.onUrlChange(SELL_RETURN_URL)
    const scene = await opened
    navigate.mockReset()
    return { done, scene }
  }

  it('sends a sell to the deposit address and confirms it', async () => {
    const { done, scene } = await openSend()
    expect(scene).toMatchObject({
      walletId: 'wallet-1',
      spendInfo: {
        spendTargets: [
          { nativeAmount: '150000', publicAddress: 'deposit-address' }
        ],
        memos: [{ type: 'text', value: 'deposit-tag' }]
      }
    })
    scene.onDone(null, FAKE_TX)
    await done

    expect(onLogEvent).toHaveBeenCalledTimes(1)
    expect(onLogEvent.mock.calls[0][0]).toBe('Sell_Success')
    expect(onLogEvent.mock.calls[0][1]).toMatchObject({
      conversionValues: {
        conversionType: 'sell',
        destFiatAmount: '2500000',
        sourceAmount: { nativeAmount: '150000' },
        orderId: 'order-1'
      }
    })
    expect(confirmations()).toEqual([
      {
        transactionHash: 'txid-1',
        sourceAddress: 'segwit-address',
        targetAddress: 'deposit-address',
        targetAddressTag: 'deposit-tag'
      }
    ])
    expect(pop).toHaveBeenCalledTimes(1)
  })

  it.each<[string, (scene: any) => void]>([
    ['goes back', scene => scene.onBack()],
    ['closes without a transaction', scene => scene.onDone(null)],
    ['fails', scene => scene.onDone(new Error('Send failed'))]
  ])('leaves a sell unconfirmed when the send scene %s', async (_, leave) => {
    const { done, scene } = await openSend()
    leave(scene)
    await done
    expect(onLogEvent).not.toHaveBeenCalled()
    expect(confirmations()).toEqual([])
    expect(pop).toHaveBeenCalledTimes(1)
  })

  it('uses the older API when the info server does not bind orders', async () => {
    await approve('buy', 404, 'Not found')
    expect(legacyOrders).toEqual([
      {
        payment_method_id: VIETQR_ID,
        account_reference: 'test-username',
        source: 'VND',
        target: 'BTC',
        blockchain: 'BTC',
        source_amount: '2500000',
        wallet_address: 'segwit-address',
        return_url_on_success:
          'https://deep.edge.app/ramp/buy/banxa?status=success',
        return_url_on_cancelled:
          'https://deep.edge.app/ramp/buy/banxa?status=cancelled',
        return_url_on_failure:
          'https://deep.edge.app/ramp/buy/banxa?status=failure'
      }
    ])
    expect(mockOpenExternalWebView.mock.calls[0][0].url).toBe(
      'https://banxa.test/legacy'
    )
  })

  it.each([403, 502])(
    'shows a %d instead of making a second order',
    async status => {
      await expect(
        approve('buy', status, { success: false, message: 'Refused' })
      ).rejects.toThrow('Refused')
      expect(legacyOrders).toEqual([])
      expect(mockOpenExternalWebView).not.toHaveBeenCalled()
    }
  )
})
