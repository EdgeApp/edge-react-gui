import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import { moonpayRampPlugin } from '../../../plugins/ramps/moonpay/moonpayRampPlugin'
import type {
  RampPlugin,
  RampPluginConfig,
  RampQuoteRequest
} from '../../../plugins/ramps/rampPluginTypes'

const POLYGON_NATIVE_CONTRACT = '0x0000000000000000000000000000000000001010'

const quotePaths: string[] = []

jest.mock('../../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>('../../../components/services/AirshipInstance'),
  showError: jest.fn(),
  showToast: jest.fn()
}))

const realFetch = global.fetch

const jsonResponse = (body: unknown): Response =>
  ({ ok: true, json: async () => body } as unknown as Response)

const makePolygonCurrency = (
  code: string,
  isSuspended: boolean
): Record<string, unknown> => ({
  type: 'crypto',
  code,
  name: 'Polygon',
  maxAmount: null,
  minAmount: null,
  maxBuyAmount: null,
  minBuyAmount: null,
  metadata: {
    contractAddress: POLYGON_NATIVE_CONTRACT,
    networkCode: 'polygon'
  },
  isSellSupported: true,
  isSuspended,
  isSupportedInUS: true
})

const fakeFetch = async (url: string): Promise<Response> => {
  const { pathname } = new URL(url)
  if (pathname === '/v3/currencies') {
    // MoonPay lists both codes while the rename rolls out:
    return jsonResponse([
      makePolygonCurrency('pol_polygon', true),
      makePolygonCurrency('matic_polygon', false),
      {
        type: 'fiat',
        code: 'usd',
        name: 'US Dollar',
        maxAmount: 20000,
        minAmount: 20,
        maxBuyAmount: 20000,
        minBuyAmount: 20
      }
    ])
  }
  if (pathname === '/v3/countries') {
    return jsonResponse([
      {
        alpha2: 'US',
        isAllowed: true,
        isBuyAllowed: true,
        isSellAllowed: true,
        states: [
          {
            code: 'CA',
            isAllowed: true,
            isBuyAllowed: true,
            isSellAllowed: true
          }
        ]
      }
    ])
  }
  if (pathname.endsWith('/buy_quote/')) {
    quotePaths.push(pathname)
    return jsonResponse({
      baseCurrencyCode: 'usd',
      baseCurrencyAmount: 490,
      quoteCurrencyAmount: 7844,
      quoteCurrencyCode: 'matic_polygon',
      totalAmount: 500
    })
  }
  throw new Error(`Unexpected fetch ${url}`)
}

const makePlugin = (): RampPlugin => {
  const config: RampPluginConfig = {
    initOptions: { apiKey: 'test-api-key' },
    store: {
      deleteItem: async () => {},
      listItemIds: async () => [],
      getItem: async () => '',
      setItem: async () => {}
    },
    // Only the parts of an account the asset resolver reads:
    account: {
      currencyConfig: { polygon: { allTokens: {} } }
    } as unknown as RampPluginConfig['account'],
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    navigation: {} as RampPluginConfig['navigation'],
    onLogEvent: () => {},
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    disklet: {} as RampPluginConfig['disklet']
  }
  return moonpayRampPlugin(config)
}

const polygonBuy: RampQuoteRequest = {
  wallet: {
    currencyInfo: { pluginId: 'polygon' },
    getAddresses: async () => [{ publicAddress: '0xabc' }]
  } as unknown as EdgeCurrencyWallet,
  tokenId: null,
  displayCurrencyCode: 'MATIC',
  fiatCurrencyCode: 'iso:USD',
  amountType: 'fiat',
  amountQuery: { exchangeAmount: '500' },
  direction: 'buy',
  regionCode: { countryCode: 'US', stateProvinceCode: 'CA' }
}

describe('moonpayRampPlugin Polygon', () => {
  beforeEach(() => {
    quotePaths.length = 0
    global.fetch = fakeFetch as typeof global.fetch
  })

  afterEach(() => {
    global.fetch = realFetch
  })

  it('supports buying native Polygon', async () => {
    const result = await makePlugin().checkSupport({
      direction: 'buy',
      regionCode: { countryCode: 'US', stateProvinceCode: 'CA' },
      fiatAsset: { currencyCode: 'USD' },
      cryptoAsset: { pluginId: 'polygon', tokenId: null }
    })
    expect(result.supported).toBe(true)
  })

  it('quotes native Polygon under the active matic_polygon code', async () => {
    const quotes = await makePlugin().fetchQuotes(polygonBuy)

    expect(quotes.length).toBeGreaterThan(0)
    expect(quotes[0]).toMatchObject({
      displayCurrencyCode: 'MATIC',
      cryptoAmount: '7844',
      fiatAmount: '500'
    })
    expect(quotePaths.length).toBeGreaterThan(0)
    for (const path of quotePaths) {
      expect(path).toBe('/v3/currencies/matic_polygon/buy_quote/')
    }
  })
})
