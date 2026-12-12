import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import type {
  RampApproveQuoteParams,
  RampPlugin,
  RampPluginConfig,
  RampQuoteRequest
} from '../../../plugins/ramps/rampPluginTypes'
import { simplexRampPlugin } from '../../../plugins/ramps/simplex/simplexRampPlugin'

const jwtBodies: unknown[] = []
const openedUrls: string[] = []

jest.mock('../../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>('../../../components/services/AirshipInstance'),
  showError: jest.fn(),
  showToast: jest.fn()
}))
jest.mock('../../../util/attestation', () => ({
  attestedJsonHeaders: async () => ({})
}))
jest.mock('../../../util/network', () => ({
  ...jest.requireActual<object>('../../../util/network'),
  fetchInfo: async (_path: string, init: { body: string }) => {
    jwtBodies.push(JSON.parse(init.body))
    return { ok: true, json: async () => ({ token: 'test-token' }) }
  }
}))
jest.mock('../../../plugins/ramps/utils/webViewUtils', () => ({
  openExternalWebView: async (params: { url: string }) => {
    openedUrls.push(params.url)
    return 'deeplink-token'
  }
}))

const realFetch = global.fetch

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    json: async () => body
  } as unknown as Response)

const fakeFetch = async (url: string): Promise<Response> => {
  const { pathname } = new URL(url)
  if (pathname.endsWith('/supported_fiat_currencies')) {
    return jsonResponse([
      { ticker_symbol: 'USD', min_amount: '50', max_amount: '20000' }
    ])
  }
  if (pathname.endsWith('/supported_countries')) {
    return jsonResponse(['US-CA'])
  }
  if (pathname === '/api/quote') {
    return jsonResponse({
      digital_money: { currency: 'POL', amount: 7844 },
      fiat_money: { currency: 'USD', amount: 500 }
    })
  }
  throw new Error(`Unexpected fetch ${url}`)
}

const makePlugin = (): RampPlugin => {
  const config: RampPluginConfig = {
    initOptions: { publicKey: 'test-public-key' },
    store: {
      deleteItem: async () => {},
      listItemIds: async () => [],
      getItem: async () => 'test-user-id',
      setItem: async () => {}
    },
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    account: {} as RampPluginConfig['account'],
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    navigation: {} as RampPluginConfig['navigation'],
    onLogEvent: () => {},
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    disklet: {} as RampPluginConfig['disklet']
  }
  return simplexRampPlugin(config)
}

const polygonBuy: RampQuoteRequest = {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  wallet: { currencyInfo: { pluginId: 'polygon' } } as EdgeCurrencyWallet,
  tokenId: null,
  displayCurrencyCode: 'MATIC',
  fiatCurrencyCode: 'iso:USD',
  amountType: 'fiat',
  amountQuery: { exchangeAmount: '500' },
  direction: 'buy',
  regionCode: { countryCode: 'US', stateProvinceCode: 'CA' }
}

const makeApproveParams = (
  addresses: Array<{ publicAddress: string }>
): RampApproveQuoteParams =>
  ({
    coreWallet: { getAddresses: async () => addresses }
  } as unknown as RampApproveQuoteParams)

describe('simplexRampPlugin Polygon', () => {
  beforeEach(() => {
    jwtBodies.length = 0
    openedUrls.length = 0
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

  it('quotes the MATIC ticker as the Simplex POL code', async () => {
    const quotes = await makePlugin().fetchQuotes(polygonBuy)

    expect(quotes.length).toBeGreaterThan(0)
    expect(quotes[0]).toMatchObject({
      displayCurrencyCode: 'MATIC',
      cryptoAmount: '7844',
      fiatAmount: '500'
    })
    expect(jwtBodies[0]).toMatchObject({
      data: { socn: 'USD', tacn: 'POL', soam: 500 }
    })
  })

  it('still quotes the POL ticker from older currency plugins', async () => {
    const quotes = await makePlugin().fetchQuotes({
      ...polygonBuy,
      displayCurrencyCode: 'POL'
    })

    expect(quotes.length).toBeGreaterThan(0)
    expect(quotes[0]).toMatchObject({ displayCurrencyCode: 'POL' })
    expect(jwtBodies[0]).toMatchObject({ data: { tacn: 'POL' } })
  })

  it('sends the first wallet address to the Simplex widget', async () => {
    const [quote] = await makePlugin().fetchQuotes(polygonBuy)
    jwtBodies.length = 0

    await quote.approveQuote(makeApproveParams([{ publicAddress: '0xabc' }]))

    expect(jwtBodies[0]).toMatchObject({
      data: { crad: '0xabc', crcn: 'POL', ficn: 'USD', fiam: 500 }
    })
    expect(openedUrls).toEqual([
      'https://partners.simplex.com/?partner=edge&t=test-token'
    ])
  })

  it('refuses to approve when the wallet has no address', async () => {
    const [quote] = await makePlugin().fetchQuotes(polygonBuy)

    await expect(quote.approveQuote(makeApproveParams([]))).rejects.toThrow(
      'No wallet address found'
    )
    expect(openedUrls).toEqual([])
  })
})
