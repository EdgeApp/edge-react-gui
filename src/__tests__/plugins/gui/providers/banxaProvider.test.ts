import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type { EdgeCurrencyWallet, EdgeTransaction } from 'edge-core-js'

import type {
  FiatPluginOpenExternalWebViewParams,
  FiatPluginUi
} from '../../../../plugins/gui/fiatPluginTypes'
import type { FiatProviderFactoryParams } from '../../../../plugins/gui/fiatProviderTypes'
import { banxaProvider } from '../../../../plugins/gui/providers/banxaProvider'
import type { FiatPluginOpenWebViewParams } from '../../../../plugins/gui/scenes/FiatPluginWebView'
import {
  FAKE_TX,
  fakeBitcoinConfig,
  getConfirmations,
  makeFakeInfoServer,
  makeInfoReply,
  PAYABLE_ORDER,
  SELL_RETURN_URL
} from '../../../../util/fake/fakeBanxaOrders'
import {
  type FakeFetchCall,
  installFakeFetch,
  makeTextResponse
} from '../../../../util/fake/fakeFetch'
import { fetchInfo, fetchInfoOnce } from '../../../../util/network'

jest.mock('../../../../components/modals/AirshipFullScreenSpinner', () => ({
  showFullScreenSpinner: async (_message: string, promise: Promise<unknown>) =>
    await promise
}))
jest.mock('../../../../util/attestation', () => ({
  attestedJsonHeaders: async () => ({})
}))
jest.mock('../../../../util/network', () => ({
  ...jest.requireActual<object>('../../../../util/network'),
  fetchInfo: jest.fn(),
  fetchInfoOnce: jest.fn()
}))

const mockFetchInfo = jest.mocked(fetchInfo)
const mockFetchInfoOnce = jest.mocked(fetchInfoOnce)

const mockInfoServer = (order?: object): void => {
  mockFetchInfo.mockImplementation(makeFakeInfoServer(order))
}

const confirmations = (): unknown[] =>
  getConfirmations(mockFetchInfo.mock.calls)

const makePaymentMethod = (
  id: number,
  paymentType: string,
  type: string
): object => ({
  id,
  paymentType,
  name: paymentType,
  status: 'ACTIVE',
  type,
  supported_fiat: ['AUD'],
  supported_coin: ['BTC'],
  transaction_limits: [{ fiat_code: 'AUD', min: '20', max: '15000' }]
})

const fakeBanxa = ({ url }: FakeFetchCall): Response => {
  const { pathname, searchParams } = new URL(url)
  const reply = (data: unknown): Response => makeTextResponse(200, { data })
  switch (pathname) {
    case '/api/countries':
      return reply({ countries: [{ country_code: 'AU' }] })
    case '/api/countries/us/states':
      return reply({ states: [] })
    case '/api/coins/buy':
    case '/api/coins/sell':
      return reply({
        coins: [{ coin_code: 'BTC', blockchains: [{ code: 'BTC' }] }]
      })
    case '/api/fiats/buy':
    case '/api/fiats/sell':
      return reply({ fiats: [{ fiat_code: 'AUD' }] })
    case '/api/payment-methods':
      return reply({
        payment_methods: [
          searchParams.get('source') === 'BTC'
            ? makePaymentMethod(2, 'DIRECTCREDIT', 'CRYPTO_TO_FIAT')
            : makePaymentMethod(1, 'PRIMERCC', 'FIAT_TO_CRYPTO')
        ]
      })
    case '/api/prices':
      return reply({
        spot_price: '100000',
        prices: [
          {
            payment_method_id: Number(searchParams.get('payment_method_id')),
            type: 'FIAT_TO_CRYPTO',
            spot_price_fee: '0',
            spot_price_including_fee: '100000',
            coin_amount: '0.001',
            coin_code: 'BTC',
            fiat_amount: '100',
            fiat_code: 'AUD',
            fee_amount: '0',
            network_fee: '0'
          }
        ]
      })
    case '/api/orders':
      return reply({
        order: { id: 'legacy-1', checkout_url: 'https://banxa.test/legacy' }
      })
  }
  throw new Error(`Unexpected fetch ${url}`)
}

describe('banxaProvider orders', () => {
  let fake: ReturnType<typeof installFakeFetch>
  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(console, 'log').mockImplementation(() => {})
    fake = installFakeFetch(fakeBanxa)
    mockInfoServer()
  })
  afterEach(() => {
    fake.restore()
    jest.restoreAllMocks()
  })

  const openExternalWebView = jest.fn(
    async (_params: FiatPluginOpenExternalWebViewParams) => {}
  )
  const openWebView = jest.fn(
    async (_params: FiatPluginOpenWebViewParams) => {}
  )
  const trackConversion = jest.fn(
    async (_event: string, _opts: { conversionValues: object }) => {}
  )
  const send = jest.fn(
    async (_params: object): Promise<EdgeTransaction> => FAKE_TX
  )
  const exitScene = jest.fn(async () => {})
  const showToast = jest.fn(async (_message: string) => {})
  const showError = jest.fn(async (_error: unknown) => {})

  interface ApproveOpts {
    allowCamera?: boolean
    amountType?: 'crypto' | 'fiat'
    /** How many times the customer taps before the order is ready. */
    taps?: number
  }

  const approve = async (
    direction: 'buy' | 'sell',
    status: number,
    reply: unknown,
    opts: ApproveOpts = {}
  ): Promise<unknown> => {
    const { allowCamera = true, amountType = 'crypto', taps = 1 } = opts
    mockFetchInfoOnce.mockResolvedValue(makeInfoReply(status, reply))
    const provider = await banxaProvider.makeProvider({
      apiKeys: {
        apiKey: 'test-api-key',
        hmacUser: 'test-hmac-user',
        partnerUrl: 'https://banxa.test'
      },
      getTokenId: () => null,
      io: {
        makeUuid: async () => 'unused',
        store: { getItem: async () => 'test-username' }
      }
    } as unknown as FiatProviderFactoryParams)
    const regionCode = { countryCode: 'AU' }
    const paymentTypes =
      direction === 'buy' ? (['credit'] as const) : (['directtobank'] as const)
    await provider.getSupportedAssets({
      direction,
      paymentTypes: [...paymentTypes],
      regionCode
    })
    const quote = await provider.getQuote({
      wallet: undefined,
      amountType,
      direction,
      displayCurrencyCode: 'BTC',
      exchangeAmount: amountType === 'crypto' ? '0.001' : '100',
      fiatCurrencyCode: 'iso:AUD',
      paymentTypes: [...paymentTypes],
      pluginId: 'bitcoin',
      pluginUtils: {
        getHistoricalCryptoRate: async () => 1,
        getHistoricalFiatRate: async () => 1
      },
      regionCode,
      tokenId: null
    })
    const approveParams = {
      showUi: {
        requestPermission: async () => allowCamera,
        showToastSpinner: async (_message: string, promise: Promise<unknown>) =>
          await promise,
        showToast,
        showError,
        openExternalWebView,
        openWebView,
        trackConversion,
        send,
        exitScene
      } as unknown as FiatPluginUi,
      coreWallet: {
        id: 'wallet-1',
        currencyConfig: fakeBitcoinConfig,
        currencyInfo: fakeBitcoinConfig.currencyInfo,
        getAddresses: async () => [
          { addressType: 'publicAddress', publicAddress: 'my-address' }
        ]
      } as unknown as EdgeCurrencyWallet
    }
    await Promise.all(
      Array.from({ length: taps }, async () => {
        await quote.approveQuote(approveParams)
      })
    )
    const [create] = mockFetchInfoOnce.mock.calls
    return create == null ? undefined : JSON.parse(create[1]?.body as string)
  }

  const legacyOrders = (): FakeFetchCall[] =>
    fake.calls.filter(call => call.url === 'https://banxa.test/api/orders')

  const checkout = { id: 'order-1', checkoutUrl: 'https://banxa.test/portal' }
  const shared = {
    testnet: false,
    crypto: 'BTC',
    blockchain: 'BTC',
    fiat: 'AUD',
    cryptoAmount: '0.001',
    walletAddress: 'my-address',
    externalCustomerId: 'test-username'
  }

  it('opens a buy bound by the info server', async () => {
    expect(await approve('buy', 200, checkout)).toEqual({
      ...shared,
      orderType: 'buy',
      redirectUrl: 'https://deep.edge.app/fiatprovider/buy/banxa',
      paymentMethodId: 'debit-credit-card'
    })
    expect(openExternalWebView.mock.calls[0][0].url).toBe(checkout.checkoutUrl)
    expect(legacyOrders()).toEqual([])
  })

  it('opens a sell bound by the info server', async () => {
    expect(await approve('sell', 200, checkout)).toEqual({
      ...shared,
      orderType: 'sell',
      redirectUrl: 'https://deep.edge.app/redirect/success/',
      paymentMethodId: 'payid-bank-transfer'
    })
    const webView = openWebView.mock.calls[0][0]
    expect(webView.url).toBe(checkout.checkoutUrl)
    expect(webView.onShouldStartLoad).toBeInstanceOf(Function)
    expect(legacyOrders()).toEqual([])
  })

  it.each(['buy', 'sell'] as const)(
    'binds a %s of a fiat amount',
    async direction => {
      const request = await approve(direction, 200, checkout, {
        amountType: 'fiat'
      })
      expect(request).toMatchObject({
        orderType: direction,
        fiatAmount: '100'
      })
      expect(request).not.toHaveProperty('cryptoAmount')
    }
  )

  it('creates one order for two taps', async () => {
    await approve('buy', 200, checkout, { taps: 2 })
    expect(mockFetchInfoOnce).toHaveBeenCalledTimes(1)
    expect(openExternalWebView).toHaveBeenCalledTimes(1)
  })

  it('creates no order without the camera', async () => {
    await approve('buy', 200, checkout, { allowCamera: false })
    expect(showToast).toHaveBeenCalledTimes(1)
    expect(mockFetchInfoOnce).not.toHaveBeenCalled()
    expect(legacyOrders()).toEqual([])
    expect(openExternalWebView).not.toHaveBeenCalled()
  })

  it('reports a buy once when its link arrives twice', async () => {
    await approve('buy', 200, checkout)
    mockInfoServer({ ...PAYABLE_ORDER, status: 'complete' })
    const { deeplinkHandler } = openExternalWebView.mock.calls[0][0]
    if (deeplinkHandler == null) throw new Error('No link handler')
    const link = {
      type: 'fiatProvider',
      path: '',
      providerId: 'banxa',
      query: {},
      uri: 'https://deep.edge.app/fiatprovider/buy/banxa'
    } as const
    await deeplinkHandler({ ...link, direction: 'sell' })
    expect(exitScene).not.toHaveBeenCalled()

    await deeplinkHandler({ ...link, direction: 'buy' })
    await deeplinkHandler({ ...link, direction: 'buy' })
    expect(trackConversion).toHaveBeenCalledTimes(1)
    expect(trackConversion.mock.calls[0][0]).toBe('Buy_Success')
    expect(trackConversion.mock.calls[0][1]).toMatchObject({
      conversionValues: {
        conversionType: 'buy',
        sourceFiatAmount: '100',
        destAmount: { nativeAmount: '150000' },
        orderId: 'order-1'
      }
    })
    expect(exitScene).toHaveBeenCalledTimes(1)
  })

  it('sends a sell to the deposit address and confirms it', async () => {
    send.mockResolvedValue(FAKE_TX)
    await approve('sell', 200, checkout)
    mockInfoServer(PAYABLE_ORDER)
    await openWebView.mock.calls[0][0].onUrlChange?.(SELL_RETURN_URL)

    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0]).toMatchObject({
      walletId: 'wallet-1',
      spendInfo: {
        spendTargets: [
          { nativeAmount: '150000', publicAddress: 'deposit-address' }
        ],
        memos: [{ type: 'text', value: 'deposit-tag' }]
      }
    })
    expect(trackConversion).toHaveBeenCalledTimes(1)
    expect(trackConversion.mock.calls[0][0]).toBe('Sell_Success')
    expect(trackConversion.mock.calls[0][1]).toMatchObject({
      conversionValues: {
        conversionType: 'sell',
        destFiatAmount: '100',
        sourceAmount: { nativeAmount: '150000' },
        orderId: 'order-1'
      }
    })
    expect(confirmations()).toEqual([
      {
        transactionHash: 'txid-1',
        sourceAddress: 'my-address',
        targetAddress: 'deposit-address',
        targetAddressTag: 'deposit-tag'
      }
    ])
    expect(exitScene).toHaveBeenCalledTimes(1)
  })

  it('uses the older API when the info server does not bind orders', async () => {
    await approve('sell', 404, 'Not found')
    expect(legacyOrders()).toHaveLength(1)
    expect(openWebView.mock.calls[0][0].url).toBe('https://banxa.test/legacy')
  })

  it('passes on a failed lookup of an older buy', async () => {
    await approve('buy', 404, 'Not found')
    const { deeplinkHandler } = openExternalWebView.mock.calls[0][0]
    await expect(
      deeplinkHandler?.({
        type: 'fiatProvider',
        path: '',
        direction: 'buy',
        providerId: 'banxa',
        query: { status: 'success' },
        uri: 'https://deep.edge.app/fiatprovider/buy/banxa'
      })
    ).rejects.toThrow('Unexpected fetch')
    expect(trackConversion).not.toHaveBeenCalled()
  })

  it('shows a failing check of an older sell once', async () => {
    await approve('sell', 404, 'Not found')
    jest.useFakeTimers()
    try {
      const webView = openWebView.mock.calls[0][0]
      await webView.onUrlChange?.('https://banxa.test/status/legacy-1')
      await jest.advanceTimersByTimeAsync(3000 * 3)
      expect(showError).toHaveBeenCalledTimes(1)
      webView.onClose?.()
    } finally {
      jest.useRealTimers()
    }
  })

  it('shows a refusal instead of making a second order', async () => {
    await expect(
      approve('buy', 403, { success: false, message: 'Refused' })
    ).rejects.toThrow('Refused')
    expect(legacyOrders()).toEqual([])
    expect(openExternalWebView).not.toHaveBeenCalled()
  })
})
