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
import { RETURN_URL_SUCCESS } from '../../../../plugins/gui/providers/common'
import type { FiatPluginOpenWebViewParams } from '../../../../plugins/gui/scenes/FiatPluginWebView'
import {
  FAKE_TX,
  fakeBitcoinConfig,
  getConfirmations,
  makeFakeInfoServer,
  makeInfoReply,
  makeLegacyOrder,
  PAYABLE_ORDER,
  UNBOUND_WARNING
} from '../../../../util/fake/fakeBanxaOrders'
import {
  type FakeFetchCall,
  installFakeFetch,
  makeTextResponse
} from '../../../../util/fake/fakeFetch'
import { endLoginSession } from '../../../../util/loginSession'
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

let refuseLegacyOrder = false

/** How Banxa's older API answers about `legacy-1`. */
let legacyOrder: (() => Response | Promise<Response>) | undefined

const fakeBanxa = ({ url }: FakeFetchCall): Response | Promise<Response> => {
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
      if (refuseLegacyOrder) {
        return makeTextResponse(422, { errors: { title: 'Amount too low' } })
      }
      return reply({
        order: { id: 'legacy-1', checkout_url: 'https://banxa.test/legacy' }
      })
    case '/api/orders/legacy-1':
      if (legacyOrder != null) return legacyOrder()
  }
  throw new Error(`Unexpected fetch ${url}`)
}

describe('banxaProvider orders', () => {
  let fake: ReturnType<typeof installFakeFetch>
  let warnings: string[]
  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(console, 'log').mockImplementation(() => {})
    warnings = []
    jest.spyOn(console, 'warn').mockImplementation(message => {
      warnings.push(message)
    })
    // Each test starts with nothing learned about Banxa:
    endLoginSession()
    legacyOrder = undefined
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
  const showToastSpinner = jest.fn(
    async (_message: string, promise: Promise<unknown>) => await promise
  )
  const showToast = jest.fn(async (_message: string) => {})
  const showError = jest.fn(async (_error: unknown) => {})

  interface ApproveOpts {
    allowCamera?: boolean
    amountType?: 'crypto' | 'fiat'
    /** How many times the customer taps before the order is ready. */
    taps?: number
    partnerUrl?: string
  }

  const approve = async (
    direction: 'buy' | 'sell',
    status: number,
    reply: unknown,
    opts: ApproveOpts = {}
  ): Promise<unknown> => {
    const {
      allowCamera = true,
      amountType = 'crypto',
      partnerUrl = 'https://banxa.test',
      taps = 1
    } = opts
    mockFetchInfoOnce.mockResolvedValue(makeInfoReply(status, reply))
    const provider = await banxaProvider.makeProvider({
      apiKeys: {
        apiKey: 'test-api-key',
        hmacUser: 'test-hmac-user',
        partnerUrl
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
      pluginId: partnerUrl.includes('sandbox') ? 'bitcointestnet' : 'bitcoin',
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
        showToastSpinner,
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
    await openWebView.mock.calls[0][0].onUrlChange?.(RETURN_URL_SUCCESS)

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

  it('retries a failed lookup of an older buy', async () => {
    await approve('buy', 404, 'Not found')
    const { deeplinkHandler } = openExternalWebView.mock.calls[0][0]
    const link = {
      type: 'fiatProvider',
      path: '',
      direction: 'buy',
      providerId: 'banxa',
      query: { status: 'success' },
      uri: 'https://deep.edge.app/fiatprovider/buy/banxa'
    } as const
    await expect(deeplinkHandler?.(link)).rejects.toThrow('Unexpected fetch')
    expect(trackConversion).not.toHaveBeenCalled()
    legacyOrder = () => makeLegacyOrder('complete')
    await deeplinkHandler?.(link)
    expect(trackConversion).toHaveBeenCalledTimes(1)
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

  /** Runs an older sell with its status page open. */
  const pollOlderSell = async (
    run: (webView: FiatPluginOpenWebViewParams) => Promise<void>
  ): Promise<void> => {
    await approve('sell', 404, 'Not found')
    jest.useFakeTimers()
    try {
      const webView = openWebView.mock.calls[0][0]
      await webView.onUrlChange?.('https://banxa.test/status/legacy-1')
      await run(webView)
      webView.onClose?.()
    } finally {
      jest.useRealTimers()
    }
  }

  it('checks an older sell one request at a time', async () => {
    const lookUp = jest.fn(async () => await new Promise<Response>(() => {}))
    legacyOrder = lookUp
    await pollOlderSell(async () => {
      await jest.advanceTimersByTimeAsync(3000 * 4)
    })
    expect(lookUp).toHaveBeenCalledTimes(1)
  })

  it('does not pay an older sell after closing', async () => {
    let answer: ((response: Response) => void) | undefined
    legacyOrder = async () =>
      await new Promise<Response>(resolve => {
        answer = resolve
      })
    await pollOlderSell(async webView => {
      await jest.advanceTimersByTimeAsync(3000)
      webView.onClose?.()
      answer?.(makeLegacyOrder('waitingPayment'))
      await jest.advanceTimersByTimeAsync(3000)
    })
    expect(send).not.toHaveBeenCalled()
  })

  it('ignores a check of an older sell that fails after closing', async () => {
    let fail: ((error: Error) => void) | undefined
    legacyOrder = async () =>
      await new Promise<Response>((_resolve, reject) => {
        fail = reject
      })
    await pollOlderSell(async webView => {
      await jest.advanceTimersByTimeAsync(3000)
      webView.onClose?.()
      fail?.(new Error('offline'))
      await jest.advanceTimersByTimeAsync(3000)
    })
    expect(fail).toBeDefined()
    expect(showError).not.toHaveBeenCalled()
    expect(warnings).toEqual([UNBOUND_WARNING])
  })

  it.each(['success', 'cancel', 'fail'])(
    'leaves an older sell once when its %s return repeats',
    async kind => {
      await pollOlderSell(async webView => {
        const returnUrl = `https://deep.edge.app/redirect/${kind}/`
        await Promise.all([
          webView.onUrlChange?.(returnUrl),
          webView.onUrlChange?.(returnUrl)
        ])
        await webView.onUrlChange?.(returnUrl)
      })
      expect(exitScene).toHaveBeenCalledTimes(1)
      expect(showToast).toHaveBeenCalledTimes(kind === 'success' ? 0 : 1)
    }
  )

  it.each([{ wallet_address: null }, { coin_amount: 0 }])(
    'does not pay an older sell with %j',
    async missing => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
      legacyOrder = async () => makeLegacyOrder('waitingPayment', missing)
      await pollOlderSell(async () => {
        await jest.advanceTimersByTimeAsync(3000 * 4)
      })
      expect(send).not.toHaveBeenCalled()
      expect(showError).toHaveBeenCalledTimes(1)
      warn.mockRestore()
    }
  )

  it('confirms an older sell even when logging it fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    trackConversion.mockRejectedValueOnce(new Error('No analytics'))
    legacyOrder = async () => makeLegacyOrder('waitingPayment')
    await pollOlderSell(async () => {
      await jest.advanceTimersByTimeAsync(3000)
    })
    expect(warn).toHaveBeenCalledWith(
      'Failed to log Banxa sell: Error: No analytics'
    )
    // The fake Banxa refuses it, which shows that the request was made:
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to confirm Banxa order legacy-1')
    )
    expect(showError).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('says why the info server did not sign a request', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    await pollOlderSell(async () => {
      mockFetchInfo.mockImplementation(async () =>
        makeInfoReply(403, { success: false, message: 'Not attested' })
      )
      await jest.advanceTimersByTimeAsync(3000)
    })
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/sign a request \(status 403\).*Not attested/)
    )
    warn.mockRestore()
  })

  it('logs an older sell that Banxa does not confirm', async () => {
    send.mockResolvedValue(FAKE_TX)
    legacyOrder = () => makeLegacyOrder('waitingPayment')
    await pollOlderSell(async () => {
      await jest.advanceTimersByTimeAsync(3000)
    })
    expect(send).toHaveBeenCalledTimes(1)
    expect(warnings).toEqual([
      UNBOUND_WARNING,
      expect.stringContaining(
        'Failed to confirm Banxa order legacy-1 with transaction txid-1'
      )
    ])
  })

  it('reports an older buy once when its link arrives twice', async () => {
    await approve('buy', 404, 'Not found')
    legacyOrder = () => makeLegacyOrder('complete')
    const { deeplinkHandler } = openExternalWebView.mock.calls[0][0]
    const link = {
      type: 'fiatProvider',
      path: '',
      direction: 'buy',
      providerId: 'banxa',
      query: { status: 'success' },
      uri: 'https://deep.edge.app/fiatprovider/buy/banxa'
    } as const
    await deeplinkHandler?.(link)
    await deeplinkHandler?.(link)
    expect(trackConversion).toHaveBeenCalledTimes(1)
  })

  it.each([
    [200, checkout],
    [404, 'Not found']
  ])(
    'opens no checkout after a logout (create status %d)',
    async (status, reply) => {
      showToastSpinner.mockImplementationOnce(async (_message, promise) => {
        const created = await promise
        endLoginSession()
        return created
      })
      await approve('buy', status, reply)
      expect(openExternalWebView).not.toHaveBeenCalled()
    }
  )

  it('asks Banxa what it supports once per login', async () => {
    const countCountries = (): number =>
      fake.calls.filter(call => call.url.endsWith('/api/countries')).length
    await approve('buy', 200, checkout)
    await approve('buy', 200, checkout)
    expect(countCountries()).toBe(1)
    endLoginSession()
    await approve('buy', 200, checkout)
    expect(countCountries()).toBe(2)
  })

  it('keeps the testnet of a sandbox to itself', async () => {
    const sandbox = { partnerUrl: 'https://sandbox.banxa.test' }
    expect(await approve('buy', 200, checkout, sandbox)).toMatchObject({
      testnet: true
    })
    mockFetchInfoOnce.mockClear()
    expect(await approve('buy', 200, checkout)).toMatchObject({
      testnet: false
    })
  })

  it("shows Banxa's own explanation of a refused older order", async () => {
    refuseLegacyOrder = true
    try {
      await expect(approve('buy', 404, 'Not found')).rejects.toThrow(
        'Amount too low'
      )
    } finally {
      refuseLegacyOrder = false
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
