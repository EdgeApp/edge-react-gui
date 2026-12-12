import { describe, expect, it, jest } from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import type {
  FiatProviderApproveQuoteParams,
  FiatProviderFactoryParams,
  FiatProviderGetQuoteParams,
  FiatProviderQuote
} from '../../plugins/gui/fiatProviderTypes'
import { simplexProvider } from '../../plugins/gui/providers/simplexProvider'

const jwtBodies: unknown[] = []
const openedUrls: string[] = []

jest.mock('../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>('../../components/services/AirshipInstance'),
  showError: jest.fn()
}))
jest.mock('../../util/attestation', () => ({
  attestedJsonHeaders: async () => ({})
}))
jest.mock('../../util/network', () => ({
  ...jest.requireActual<object>('../../util/network'),
  fetchInfo: async (_path: string, init: { body: string }) => {
    jwtBodies.push(JSON.parse(init.body))
    return { ok: true, json: async () => ({ token: 'test-token' }) }
  }
}))

const jsonResponse = (body: unknown): Response =>
  ({ ok: true, json: async () => body } as unknown as Response)

global.fetch = (async (url: string): Promise<Response> => {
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
}) as typeof global.fetch

const factoryParams: FiatProviderFactoryParams = {
  deviceId: 'test-device',
  apiKeys: {
    partner: 'edge',
    jwtTokenProvider: 'edge-simplex',
    publicKey: 'test-public-key'
  },
  getTokenId: () => null,
  getTokenIdFromContract: () => null,
  io: {
    makeUuid: async () => 'test-uuid',
    store: {
      deleteItem: async () => {},
      listItemIds: async () => [],
      getItem: async () => 'test-user-id',
      setItem: async () => {}
    }
  }
}

const regionCode = { countryCode: 'US', stateProvinceCode: 'CA' }

const quoteParams: FiatProviderGetQuoteParams = {
  pluginId: 'polygon',
  tokenId: null,
  displayCurrencyCode: 'MATIC',
  exchangeAmount: '500',
  fiatCurrencyCode: 'iso:USD',
  amountType: 'fiat',
  direction: 'buy',
  regionCode,
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  pluginUtils: {} as FiatProviderGetQuoteParams['pluginUtils'],
  paymentTypes: ['credit']
}

const makeApproveParams = (
  addresses: Array<{ publicAddress: string }>
): FiatProviderApproveQuoteParams => ({
  coreWallet: {
    getAddresses: async () => addresses
  } as unknown as EdgeCurrencyWallet,

  showUi: {
    openExternalWebView: async (params: { url: string }) => {
      openedUrls.push(params.url)
    }
  } as unknown as FiatProviderApproveQuoteParams['showUi']
})

const getMaticQuote = async (): Promise<FiatProviderQuote> => {
  const provider = await simplexProvider.makeProvider(factoryParams)
  await provider.getSupportedAssets({
    direction: 'buy',
    regionCode,
    paymentTypes: ['credit']
  })
  return await provider.getQuote(quoteParams)
}

describe('simplexProvider Polygon', () => {
  it('approves a MATIC quote with the first wallet address', async () => {
    const quote = await getMaticQuote()
    jwtBodies.length = 0
    openedUrls.length = 0

    await quote.approveQuote(makeApproveParams([{ publicAddress: '0xabc' }]))

    expect(jwtBodies[0]).toMatchObject({
      data: { crad: '0xabc', crcn: 'POL', ficn: 'USD', fiam: 500 }
    })
    expect(openedUrls).toEqual([
      'https://partners.simplex.com/?partner=edge&t=test-token'
    ])
  })

  it('refuses to approve when the wallet has no address', async () => {
    const quote = await getMaticQuote()
    openedUrls.length = 0

    await expect(quote.approveQuote(makeApproveParams([]))).rejects.toThrow(
      'No wallet address found'
    )
    expect(openedUrls).toEqual([])
  })
})
