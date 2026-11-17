import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import { mergeKeysOverlay, resolvePluginMaps } from '../../../configKeysMerge'
import { FiatProviderError } from '../../../plugins/gui/fiatProviderTypes'
import { btcdirectRampPlugin } from '../../../plugins/ramps/btcdirect/btcdirectRampPlugin'
import type { RampLinkHandler } from '../../../plugins/ramps/rampDeeplinkHandler'
import type {
  RampCheckSupportRequest,
  RampPlugin,
  RampPluginConfig,
  RampQuoteRequest
} from '../../../plugins/ramps/rampPluginTypes'
import { getBestQuoteError } from '../../../plugins/ramps/utils/getBestError'
import { openExternalWebView } from '../../../plugins/ramps/utils/webViewUtils'

jest.mock('../../../plugins/ramps/utils/webViewUtils', () => ({
  openExternalWebView: jest.fn(async () => 'deeplink-token')
}))

jest.mock('../../../util/rnUtils', () => ({
  makeUuid: async () => 'test-order-id'
}))

let mockAttestationToken: string | undefined
jest.mock('../../../util/attestation', () => ({
  initAttestation: () => {},
  attestedJsonHeaders: async () => ({
    'Content-Type': 'application/json',
    ...(mockAttestationToken != null
      ? { 'x-attestation-token': mockAttestationToken }
      : {})
  })
}))

interface FetchCall {
  origin: string
  pathname: string
  method: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

interface FetchOptions {
  method?: string
  body?: string
  headers?: Record<string, string>
}

const PROXY_PATH = '/v1/btcdirect'
const CHECKOUT_URL = 'https://checkout.btcdirect.test/?signature=abc'
const RETURN_URL =
  'https://return.edge.app/fiatprovider/buy/btcdirect?orderId=test-order-id'

let fetchCalls: FetchCall[] = []
const realFetch = global.fetch
const onLogEvent = jest.fn()

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    json: async () => body,
    text: async () => JSON.stringify(body)
  } as unknown as Response)

const errorResponse = (status: number, text: string): Response =>
  ({
    ok: false,
    status,
    text: async () => text
  } as unknown as Response)

/** Answers one endpoint with an error once, then falls back to the fake. */
const failOnce = (endpoint: string, response: Response): void => {
  let failed = false
  global.fetch = (async (url: string, options: FetchOptions = {}) => {
    const { pathname } = new URL(url)
    if (pathname === `${PROXY_PATH}${endpoint}` && !failed) {
      failed = true
      return response
    }
    return await fakeFetch(url, options)
  }) as typeof global.fetch
}

const rejectionOf = async (promise: Promise<unknown>): Promise<unknown> =>
  await promise.then(
    () => {
      throw new Error('Expected a rejection')
    },
    (error: unknown) => error
  )

const currencyPair = (
  code: string,
  caip19: string | undefined,
  status: string = 'enabled'
): object => ({
  currencyPair: `${code}-EUR`,
  baseCurrency: { code, ticker: code, chain: null, decimals: 8, caip19 },
  quoteCurrency: { code: 'EUR', name: 'Euro', decimals: 2 },
  buy: {
    status,
    min: { amount: 30, currencyCode: 'EUR' },
    max: { amount: 101000, currencyCode: 'EUR' }
  }
})

/**
 * Stands in for the info server, which passes BTC Direct replies through. The
 * response shapes come from the BTC Direct API reference.
 */
const fakeFetch = async (
  url: string,
  options: FetchOptions = {}
): Promise<Response> => {
  const { origin, pathname } = new URL(url)
  const body: Record<string, unknown> =
    options.body == null ? {} : JSON.parse(options.body)
  fetchCalls.push({
    origin,
    pathname,
    method: options.method ?? 'GET',
    headers: options.headers ?? {},
    body
  })

  switch (pathname) {
    case `${PROXY_PATH}/api/v1/system/currency-pairs`:
      return jsonResponse([
        currencyPair('BTC', 'bip122:000000000019d6689c085ae165831e93/slip44:0'),
        // The API reference gives an empty string for a missing identifier:
        currencyPair('POL', ''),
        currencyPair(
          'LTC',
          'bip122:12a765e31ffd4059bada1e25190f6e98/slip44:2',
          'disabled'
        ),
        { currencyPair: 'unparseable' }
      ])
    case `${PROXY_PATH}/api/v1/buy/payment-methods/preferred`:
      return jsonResponse({
        paymentMethods: [
          { code: 'creditCard', label: 'Credit Card', limit: 1000 },
          { code: 'iDeal', label: 'iDEAL', limit: 50000 },
          { code: 'bankTransfer', label: 'Bank Transfer', limit: 10000 },
          { code: 'bancontact', label: 'Bancontact', limit: 1000 }
        ],
        countries: {
          nl: ['iDeal', 'creditCard', 'bankTransfer'],
          be: ['bancontact', 'creditCard', 'bankTransfer']
        }
      })
    case `${PROXY_PATH}/api/v1/buy/quote`: {
      const fiatAmount = Number(body.fiatAmount)
      return jsonResponse({
        currencyPair: body.currencyPair,
        fiatAmount,
        cryptoAmount: fiatAmount / 100000,
        paymentMethod: body.paymentMethod,
        expiryDate: '2030-01-01T00:00:00Z'
      })
    }
    case `${PROXY_PATH}/api/v2/buy/checkout`:
      return jsonResponse({ checkoutUrl: CHECKOUT_URL })
  }
  throw new Error(`Unexpected fetch ${url}`)
}

const makePlugin = (initOptions: unknown = {}): RampPlugin => {
  const config: RampPluginConfig = {
    initOptions,
    store: {
      deleteItem: async () => {},
      listItemIds: async () => [],
      getItem: async () => '',
      setItem: async () => {}
    },

    account: {
      currencyConfig: { polygon: {} }
    } as unknown as RampPluginConfig['account'],
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    navigation: {} as RampPluginConfig['navigation'],
    onLogEvent,
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    disklet: {} as RampPluginConfig['disklet']
  }
  return btcdirectRampPlugin(config)
}

const makeSupportRequest = (
  overrides: Partial<RampCheckSupportRequest> = {}
): RampCheckSupportRequest => ({
  direction: 'buy',
  regionCode: { countryCode: 'NL' },
  fiatAsset: { currencyCode: 'EUR' },
  cryptoAsset: { pluginId: 'bitcoin', tokenId: null },
  ...overrides
})

const makeQuoteRequest = (
  overrides: Partial<RampQuoteRequest> = {}
): RampQuoteRequest => ({
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  wallet: { currencyInfo: { pluginId: 'bitcoin' } } as EdgeCurrencyWallet,
  tokenId: null,
  displayCurrencyCode: 'BTC',
  fiatCurrencyCode: 'iso:EUR',
  amountType: 'fiat',
  amountQuery: { exchangeAmount: '100' },
  direction: 'buy',
  regionCode: { countryCode: 'NL' },
  ...overrides
})

describe('btcdirectRampPlugin', () => {
  beforeEach(() => {
    fetchCalls = []
    mockAttestationToken = 'attestation-token'
    onLogEvent.mockClear()
    jest.mocked(openExternalWebView).mockClear()

    global.fetch = fakeFetch as typeof global.fetch
  })

  afterEach(() => {
    global.fetch = realFetch
  })

  describe('checkSupport', () => {
    it('supports an enabled EUR pair in a served country', async () => {
      const plugin = makePlugin()
      expect(await plugin.checkSupport(makeSupportRequest())).toEqual({
        supported: true,
        supportedAmountTypes: ['fiat']
      })
    })

    it('reads its config once from the info server', async () => {
      const plugin = makePlugin()
      await plugin.checkSupport(makeSupportRequest())
      await plugin.checkSupport(makeSupportRequest())

      expect(fetchCalls.map(call => call.pathname).sort()).toEqual([
        '/v1/btcdirect/api/v1/buy/payment-methods/preferred',
        '/v1/btcdirect/api/v1/system/currency-pairs'
      ])
      for (const call of fetchCalls) {
        expect(call.origin).toMatch(/^https:\/\/info[12]\.edge\.app$/)
        expect(call.method).toBe('GET')
        expect(call.headers.Accept).toBe('application/json')
      }
    })

    it.each([
      ['no keys', {}],
      ['an empty remote overlay', { rampPlugins: { btcdirect: {} } }]
    ])('turns on from config.json with %s', async (_name, overlay) => {
      const keys = mergeKeysOverlay({ rampPlugins: {} }, overlay)
      const { rampPlugins } = resolvePluginMaps(
        { rampPlugins: { btcdirect: {} } },
        keys as Record<string, unknown>
      )
      const plugin = makePlugin(rampPlugins.btcdirect)
      const result = await plugin.checkSupport(makeSupportRequest())
      expect(result.supported).toBe(true)
    })

    it('stays off with a bare true in config.json', () => {
      const { rampPlugins } = resolvePluginMaps(
        { rampPlugins: { btcdirect: true } },
        {}
      )
      // `useRampPlugins` skips a boolean, and the plugin refuses it too:
      expect(rampPlugins.btcdirect).toBe(true)
      expect(() => makePlugin(rampPlugins.btcdirect)).toThrow()
    })

    it('never sends credentials left over in its init options', async () => {
      const plugin = makePlugin({ username: 'partner', password: 'secret' })
      await plugin.fetchQuotes(makeQuoteRequest())

      expect(fetchCalls.length).toBeGreaterThan(0)
      expect(JSON.stringify(fetchCalls)).not.toMatch(/partner|secret/)
    })

    it('omits the attestation header without a token', async () => {
      mockAttestationToken = undefined
      const plugin = makePlugin()
      await plugin.checkSupport(makeSupportRequest())

      expect(fetchCalls.length).toBe(2)
      for (const call of fetchCalls) {
        expect(call.headers).not.toHaveProperty('x-attestation-token')
      }
    })

    it('retries the provider config after a failed fetch', async () => {
      failOnce(
        '/api/v1/system/currency-pairs',
        errorResponse(503, 'Service Unavailable')
      )

      const plugin = makePlugin()
      await rejectionOf(plugin.checkSupport(makeSupportRequest()))
      expect(await plugin.checkSupport(makeSupportRequest())).toEqual({
        supported: true,
        supportedAmountTypes: ['fiat']
      })
    })

    it.each([
      [400, '{"errors":{"ER100":{"code":"ER100"}}}'],
      [403, '{"success":false,"message":"Missing attestation token"}'],
      [404, 'Provider not found'],
      [502, '{"errors":{},"message":"BTC Direct is unavailable"}']
    ])('rejects a %s with its status and body', async (status, text) => {
      failOnce(
        '/api/v1/buy/payment-methods/preferred',
        errorResponse(status, text)
      )

      const plugin = makePlugin()
      const error = await rejectionOf(plugin.checkSupport(makeSupportRequest()))

      expect(String(error)).toContain(
        `Failed to fetch BTC Direct api/v1/buy/payment-methods/preferred: ${status} - ${text}`
      )
    })

    it('maps a native asset without a CAIP-19 identifier by plugin', async () => {
      const plugin = makePlugin()
      const result = await plugin.checkSupport(
        makeSupportRequest({
          cryptoAsset: { pluginId: 'polygon', tokenId: null }
        })
      )
      expect(result.supported).toBe(true)
    })

    it.each<[string, Partial<RampCheckSupportRequest>]>([
      ['sell', { direction: 'sell' }],
      ['a non-EUR fiat', { fiatAsset: { currencyCode: 'USD' } }],
      ['an unserved country', { regionCode: { countryCode: 'US' } }],
      [
        'a disabled pair',
        { cryptoAsset: { pluginId: 'litecoin', tokenId: null } }
      ],
      [
        'an unlisted asset',
        { cryptoAsset: { pluginId: 'dogecoin', tokenId: null } }
      ]
    ])('rejects %s', async (_name, overrides) => {
      const plugin = makePlugin()
      expect(await plugin.checkSupport(makeSupportRequest(overrides))).toEqual({
        supported: false
      })
    })
  })

  describe('fetchQuotes', () => {
    it('quotes each payment method offered in the country', async () => {
      const plugin = makePlugin()
      const quotes = await plugin.fetchQuotes(makeQuoteRequest())

      expect(quotes.map(quote => quote.paymentType)).toEqual([
        'credit',
        'ideal',
        'sepa'
      ])
      expect(quotes[0]).toMatchObject({
        pluginId: 'btcdirect',
        fiatAmount: '100',
        cryptoAmount: '0.001',
        isEstimate: false,
        expirationDate: new Date('2030-01-01T00:00:00Z')
      })
      const quoteBodies = fetchCalls
        .filter(call => call.pathname === `${PROXY_PATH}/api/v1/buy/quote`)
        .map(call => call.body)
      expect(quoteBodies).toEqual([
        {
          currencyPair: 'BTC-EUR',
          paymentMethod: 'creditCard',
          fiatAmount: 100
        },
        { currencyPair: 'BTC-EUR', paymentMethod: 'iDeal', fiatAmount: 100 },
        {
          currencyPair: 'BTC-EUR',
          paymentMethod: 'bankTransfer',
          fiatAmount: 100
        }
      ])
    })

    it('skips payment methods the country does not offer', async () => {
      const plugin = makePlugin()
      const quotes = await plugin.fetchQuotes(
        makeQuoteRequest({ regionCode: { countryCode: 'BE' } })
      )
      expect(quotes.map(quote => quote.paymentType)).toEqual(['credit', 'sepa'])
    })

    it('returns no quotes for a crypto amount', async () => {
      const plugin = makePlugin()
      expect(
        await plugin.fetchQuotes(makeQuoteRequest({ amountType: 'crypto' }))
      ).toEqual([])
    })

    it('reports the pair minimum for an amount under the limit', async () => {
      const plugin = makePlugin()
      const error = await rejectionOf(
        plugin.fetchQuotes(
          makeQuoteRequest({ amountQuery: { exchangeAmount: '10' } })
        )
      )
      if (!(error instanceof AggregateError)) {
        throw new Error('Expected an AggregateError')
      }
      for (const methodError of error.errors) {
        if (!(methodError instanceof FiatProviderError)) {
          throw new Error('Expected a FiatProviderError')
        }
        expect(methodError.quoteError).toEqual({
          providerId: 'btcdirect',
          errorType: 'underLimit',
          errorAmount: 30,
          displayCurrencyCode: 'EUR'
        })
      }
    })

    it.each([
      ['BE', '15000', 'SEPA', '10,000 EUR'],
      ['NL', '60000', 'iDEAL', '50,000 EUR']
    ])(
      'shows the highest limit for an amount over every limit in %s',
      async (countryCode, exchangeAmount, _method, shownLimit) => {
        const plugin = makePlugin()
        const error = await rejectionOf(
          plugin.fetchQuotes(
            makeQuoteRequest({
              amountQuery: { exchangeAmount },
              regionCode: { countryCode }
            })
          )
        )
        if (!(error instanceof AggregateError)) {
          throw new Error('Expected an AggregateError')
        }
        // The buy scene flattens the AggregateError the same way:
        const shown = getBestQuoteError(error.errors, 'EUR', 'buy')
        if (!(shown instanceof Error)) throw new Error('Expected an error')
        expect(shown.message).toContain(shownLimit)
      }
    )
  })

  describe('approveQuote', () => {
    const approve = async (): Promise<RampLinkHandler> => {
      const plugin = makePlugin()
      const [quote] = await plugin.fetchQuotes(makeQuoteRequest())
      await quote.approveQuote({
        coreWallet: {
          getAddresses: async () => [{ publicAddress: 'bc1qtest' }]
        } as unknown as EdgeCurrencyWallet
      })
      const params = jest.mocked(openExternalWebView).mock.calls[0][0]
      expect(params.url).toBe(CHECKOUT_URL)
      if (params.deeplink == null) throw new Error('Missing deeplink')
      expect(params.deeplink).toMatchObject({
        direction: 'buy',
        providerId: 'btcdirect'
      })
      return params.deeplink.handler
    }

    it('opens the checkout created for the quote', async () => {
      await approve()
      const checkoutCall = fetchCalls.find(
        call => call.pathname === `${PROXY_PATH}/api/v2/buy/checkout`
      )
      expect(checkoutCall?.method).toBe('POST')
      expect(checkoutCall?.headers['Content-Type']).toBe('application/json')
      expect(checkoutCall?.body).toEqual({
        baseCurrency: 'BTC',
        quoteCurrency: 'EUR',
        paymentMethod: 'creditCard',
        quoteCurrencyAmount: 100,
        walletAddress: 'bc1qtest',
        returnUrl: RETURN_URL,
        partnerOrderIdentifier: 'test-order-id'
      })
    })

    it('sends the attestation token on every call', async () => {
      await approve()
      const paths = new Set(fetchCalls.map(call => call.pathname))
      expect([...paths].sort()).toEqual([
        '/v1/btcdirect/api/v1/buy/payment-methods/preferred',
        '/v1/btcdirect/api/v1/buy/quote',
        '/v1/btcdirect/api/v1/system/currency-pairs',
        '/v1/btcdirect/api/v2/buy/checkout'
      ])
      for (const call of fetchCalls) {
        expect(call.headers['x-attestation-token']).toBe('attestation-token')
      }
    })

    it('rejects when the server refuses the attestation', async () => {
      const text =
        '{"success":false,"message":"Attestation assurance level too low"}'
      failOnce('/api/v2/buy/checkout', errorResponse(403, text))

      const error = await rejectionOf(approve())
      expect(String(error)).toContain(
        `Failed to fetch BTC Direct api/v2/buy/checkout: 403 - ${text}`
      )
      expect(openExternalWebView).not.toHaveBeenCalled()
    })

    it('does not report a purchase when the user returns', async () => {
      const handler = await approve()
      await handler({
        type: 'ramp',
        direction: 'buy',
        providerId: 'btcdirect',
        path: '',
        query: { orderId: 'test-order-id' },
        uri: RETURN_URL
      })
      expect(onLogEvent).not.toHaveBeenCalled()
    })
  })
})
