import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import type {
  FiatPluginUi,
  FiatPluginUtils
} from '../../../../plugins/gui/fiatPluginTypes'
import { moonpayProvider } from '../../../../plugins/gui/providers/moonpayProvider'
import { moonpayRampPlugin } from '../../../../plugins/ramps/moonpay/moonpayRampPlugin'
import type { RampPluginConfig } from '../../../../plugins/ramps/rampPluginTypes'
import { openExternalWebView } from '../../../../plugins/ramps/utils/webViewUtils'
import { btcCurrencyInfo } from '../../../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../../../util/fake/fakeCurrencyConfig'

jest.mock('../../../../components/services/AirshipInstance', () => ({
  showError: jest.fn(),
  showToast: jest.fn()
}))
jest.mock('../../../../components/services/PermissionsManager', () => ({
  requestPermissionOnSettings: async () => false
}))
jest.mock('../../../../components/modals/ButtonsModal', () => ({
  showButtonsModal: async () => 'ok'
}))
jest.mock('../../../../plugins/gui/providers/moonpaySign', () => ({
  signMoonpayUrl: async (url: string) => url
}))
jest.mock('../../../../plugins/ramps/utils/webViewUtils', () => ({
  openExternalWebView: jest.fn(async () => 'deeplink-token')
}))

const limits = { maxAmount: null, minAmount: null }
const currencies = [
  {
    ...limits,
    type: 'crypto',
    code: 'btc',
    name: 'Bitcoin',
    maxBuyAmount: 2,
    minBuyAmount: 0.0001,
    metadata: { contractAddress: null, networkCode: 'bitcoin' },
    isSuspended: false,
    isSupportedInUS: true
  },
  {
    ...limits,
    type: 'fiat',
    code: 'usd',
    name: 'US Dollar',
    maxBuyAmount: 10000,
    minBuyAmount: 20
  }
]
const countries = [
  { alpha2: 'US', isAllowed: true, isBuyAllowed: true, isSellAllowed: true }
]
const amounts = { baseCurrencyAmount: 100, quoteCurrencyAmount: 0.001 }

const fakeMoonpayApi = (url: string): unknown => {
  const { pathname } = new URL(url)
  if (pathname.endsWith('/currencies')) return currencies
  if (pathname.endsWith('/countries')) return countries
  if (pathname.includes('/transactions/')) return amounts
  return {
    ...amounts,
    baseCurrencyCode: 'usd',
    quoteCurrencyCode: 'btc',
    totalAmount: 100
  }
}

const currencyConfig = makeFakeCurrencyConfig(btcCurrencyInfo, {})
const wallet = {
  id: 'wallet-id',
  currencyInfo: btcCurrencyInfo,
  currencyConfig,
  getAddresses: async () => [
    { addressType: 'segwitAddress', publicAddress: 'bc1qaddress' }
  ]
} as unknown as EdgeCurrencyWallet

const store = {
  deleteItem: async () => {},
  listItemIds: async () => [],
  getItem: async () => '',
  setItem: async () => {}
}

const buyRequest = {
  wallet,
  tokenId: null,
  displayCurrencyCode: 'BTC',
  fiatCurrencyCode: 'iso:USD',
  amountType: 'fiat' as const,
  direction: 'buy' as const,
  regionCode: { countryCode: 'US' }
}

const makeLink = (
  transactionStatus: string
): { query: Record<string, string>; uri: string } => ({
  query: { transactionId: 'order-id', transactionStatus },
  uri: 'edge://ramp/buy/moonpay'
})

/** Buys through the ramp plugin and returns to the app with a status. */
const buyWithRampPlugin = async (status: string): Promise<jest.Mock> => {
  const onLogEvent = jest.fn()
  const plugin = moonpayRampPlugin({
    initOptions: { apiKey: 'key', apiUrl: 'https://moonpay.test' },
    store,
    account: { currencyConfig: { bitcoin: currencyConfig } },
    navigation: {},
    onLogEvent
  } as unknown as RampPluginConfig)
  const quotes = await plugin.fetchQuotes({
    ...buyRequest,
    amountQuery: { exchangeAmount: '100' }
  })
  const quote = quotes.find(({ paymentType }) => paymentType === 'credit')
  await quote?.approveQuote({ coreWallet: wallet })
  const [{ deeplink }] = jest.mocked(openExternalWebView).mock.lastCall ?? [
    { deeplink: undefined }
  ]
  await deeplink?.handler({
    type: 'ramp',
    direction: 'buy',
    providerId: 'moonpay',
    path: '',
    ...makeLink(status)
  })
  return onLogEvent
}

/** Buys through the legacy provider and returns to the app with a status. */
const buyWithLegacyProvider = async (
  status: string,
  overrides: object = {}
): Promise<jest.Mock> => {
  const provider = await moonpayProvider.makeProvider({
    deviceId: 'device-id',
    apiKeys: 'key',
    getTokenId: () => null,
    getTokenIdFromContract: () => undefined,
    io: { makeUuid: async () => 'uuid', store }
  })
  const paymentTypes = ['credit' as const]
  const { direction, regionCode } = buyRequest
  await provider.getSupportedAssets({ direction, paymentTypes, regionCode })
  const quote = await provider.getQuote({
    ...buyRequest,
    exchangeAmount: '100',
    paymentTypes,
    pluginId: 'bitcoin',
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    pluginUtils: {} as FiatPluginUtils
  })
  const trackConversion = jest.fn()
  const showUi = {
    buttonModal: async () => 'ok',
    openExternalWebView: async (params: {
      deeplinkHandler: (link: unknown) => Promise<void>
    }) => {
      // The app shows the errors of a link handler:
      await params.deeplinkHandler(makeLink(status)).catch(showUi.showError)
    },
    trackConversion,
    ...overrides
  } as unknown as FiatPluginUi
  await quote.approveQuote({ showUi, coreWallet: wallet })
  return trackConversion
}

describe.each([
  ['ramp plugin', buyWithRampPlugin],
  ['legacy provider', buyWithLegacyProvider]
])('MoonPay buy with the %s', (_name, buy) => {
  const originalFetch = global.fetch
  afterEach(() => {
    global.fetch = originalFetch
  })

  it.each([
    ['pending', 1],
    ['completed', 1],
    ['failed', 0]
  ])('counts a %s order %d time(s)', async (status, count) => {
    global.fetch = (async (url: string) => ({
      ok: true,
      json: async () => fakeMoonpayApi(url)
    })) as unknown as typeof fetch
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const logged = await buy(status)
    const warnings = warn.mock.calls
    warn.mockRestore()
    expect(logged).toHaveBeenCalledTimes(count)
    if (count === 0) {
      expect(warnings).toEqual([['Moonpay buy order-id returned as failed']])
      return
    }
    expect(logged).toHaveBeenCalledWith(
      'Buy_Success',
      expect.objectContaining({
        conversionValues: expect.objectContaining({
          fiatProviderId: 'moonpay',
          orderId: 'order-id'
        })
      })
    )
  })
})

it('shows why the legacy provider could not finish a buy', async () => {
  const originalFetch = global.fetch
  global.fetch = (async (url: string) => ({
    ok: true,
    json: async () => fakeMoonpayApi(url)
  })) as unknown as typeof fetch
  const showError = jest.fn(async (_error: unknown) => {})
  const buttonModal = async (): Promise<void> => {
    throw new Error('no modal')
  }
  await buyWithLegacyProvider('pending', { buttonModal, showError })
  global.fetch = originalFetch
  expect(showError).toHaveBeenCalledTimes(1)
  expect(showError).toHaveBeenCalledWith(new Error('no modal'))
})

it('logs why a buy could not be verified', async () => {
  const originalFetch = global.fetch
  global.fetch = (async (url: string) =>
    new URL(url).pathname.includes('/transactions/')
      ? { ok: false, status: 404, text: async () => 'not found' }
      : {
          ok: true,
          json: async () => fakeMoonpayApi(url)
        }) as unknown as typeof fetch
  const logged = await buyWithRampPlugin('completed')
  global.fetch = originalFetch
  expect(logged).toHaveBeenCalledTimes(1)
  expect(logged).toHaveBeenCalledWith(
    'Buy_Tracking_Mismatch',
    expect.objectContaining({
      error:
        'API query failed: Moonpay: Unable to fetch transaction order-id: 404 not found'
    })
  )
})
