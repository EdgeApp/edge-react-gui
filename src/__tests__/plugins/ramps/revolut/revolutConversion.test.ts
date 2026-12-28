import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import { ENV } from '../../../../env'
import type {
  FiatPluginUi,
  FiatPluginUtils,
  LinkHandler
} from '../../../../plugins/gui/fiatPluginTypes'
import type { FiatProvider } from '../../../../plugins/gui/fiatProviderTypes'
import { revolutProvider } from '../../../../plugins/gui/providers/revolutProvider'
import { rampDeeplinkManager } from '../../../../plugins/ramps/rampDeeplinkHandler'
import type {
  RampPluginConfig,
  RampQuote
} from '../../../../plugins/ramps/rampPluginTypes'
import { revolutRampPlugin } from '../../../../plugins/ramps/revolut/revolutRampPlugin'
import { btcCurrencyInfo } from '../../../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../../../util/fake/fakeCurrencyConfig'

jest.mock('../../../../components/services/AirshipInstance', () => ({
  Airship: { show: async () => undefined },
  showError: jest.fn(),
  showToast: jest.fn()
}))
jest.mock('react-native-safari-view', () => ({
  dismiss: () => {},
  show: async () => {}
}))
jest.mock('../../../../util/rnUtils', () => ({
  makeUuid: async () => 'order-uuid'
}))

const currencyConfig = makeFakeCurrencyConfig(btcCurrencyInfo)
const wallet = {
  id: 'wallet-id',
  currencyInfo: btcCurrencyInfo,
  currencyConfig,
  getAddresses: async () => [
    { addressType: 'publicAddress', publicAddress: 'bc1qwallet' }
  ]
} as unknown as EdgeCurrencyWallet

const money = (amount: number, currency: string): object => ({
  amount,
  currency
})

const bitcoin = { id: 'BTC', currency: 'BTC', blockchain: 'BITCOIN' }
let cryptos: object[]

const fakeRevolutApi = (url: string): unknown => {
  if (url.includes('/config')) {
    return {
      version: '1',
      countries: ['DE'],
      fiat: [{ currency: 'EUR', min_limit: 10, max_limit: 5000 }],
      crypto: cryptos,
      payment_methods: ['revolut']
    }
  }
  if (url.includes('/quote')) {
    return {
      service_fee: money(1, 'EUR'),
      network_fee: money(1, 'EUR'),
      partner_fee: money(1, 'EUR'),
      crypto: { amount: 0.001, currencyId: 'BTC' }
    }
  }
  return { ramp_redirect_url: 'https://ramp.revolut.com/' }
}

const urls: string[] = []
const originalFetch = global.fetch
const originalKey = ENV.PLUGIN_API_KEYS.revolut
beforeEach(() => {
  urls.length = 0
  cryptos = [bitcoin]
  ENV.PLUGIN_API_KEYS.revolut = { apiKey: 'key' }
  global.fetch = (async (url: string) => {
    urls.push(url)
    return { ok: true, json: async () => fakeRevolutApi(url) }
  }) as unknown as typeof fetch
})
afterEach(() => {
  ENV.PLUGIN_API_KEYS.revolut = originalKey
  global.fetch = originalFetch
})

/**
 * Checks the order id in the last request, then returns the link Revolut
 * redirects to: the return URL it was given, plus its own parameters.
 */
const makeReturnLink = (appended: string): URL => {
  const orderUrl = new URL(urls[urls.length - 1])
  expect(orderUrl.searchParams.get('orderId')).toBe('order-uuid')
  const returnUrl = orderUrl.searchParams.get('partnerRedirectUrl') ?? ''
  return new URL(returnUrl + appended)
}

const expectedEvent = {
  conversionValues: expect.objectContaining({
    fiatProviderId: 'revolut',
    orderId: 'order-uuid'
  })
}

// Revolut may append its order id with either separator:
const appendedForms = ['', '&orderId=order-uuid', '?orderId=order-uuid']

const fetchRampQuotes = async (onLogEvent: jest.Mock): Promise<RampQuote[]> => {
  const plugin = revolutRampPlugin({
    initOptions: { apiKey: 'key' },
    account: { currencyConfig: { bitcoin: currencyConfig } },
    navigation: { pop: () => {} },
    onLogEvent
  } as unknown as RampPluginConfig)
  return await plugin.fetchQuotes({
    wallet,
    tokenId: null,
    displayCurrencyCode: 'BTC',
    amountQuery: { exchangeAmount: '100' },
    fiatCurrencyCode: 'iso:EUR',
    amountType: 'fiat',
    direction: 'buy',
    regionCode: { countryCode: 'DE' }
  })
}

const makeLegacyProvider = async (): Promise<FiatProvider> =>
  await revolutProvider.makeProvider({
    deviceId: 'device-id',
    apiKeys: {},
    getTokenId: () => null,
    getTokenIdFromContract: () => undefined,
    io: {
      makeUuid: async () => 'order-uuid',
      store: {
        deleteItem: async () => {},
        listItemIds: async () => [],
        getItem: async () => '',
        setItem: async () => {}
      }
    }
  })

it('warns once about each asset it cannot map', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  cryptos = [
    bitcoin,
    { id: 'NEW', currency: 'NEW', blockchain: 'NEWCHAIN' },
    {
      id: 'TKN',
      currency: 'TKN',
      blockchain: 'BITCOIN',
      smartContractAddress: '0xtoken'
    }
  ]
  for (let i = 0; i < 2; ++i) {
    expect(await fetchRampQuotes(jest.fn())).toHaveLength(1)
    const provider = await makeLegacyProvider()
    await provider.getSupportedAssets({
      direction: 'buy',
      regionCode: { countryCode: 'DE' },
      paymentTypes: ['revolut']
    })
  }
  const messages = warn.mock.calls.map(([message]) => String(message))
  warn.mockRestore()
  expect(messages.filter(message => message.includes('from Revolut'))).toEqual([
    'Unknown blockchain from Revolut: NEWCHAIN',
    'Unknown crypto currency from Revolut: TKN'
  ])
})

describe('Revolut ramp plugin', () => {
  it.each(appendedForms)(
    'logs the order id it sent when the return link ends in "%s"',
    async appended => {
      const onLogEvent = jest.fn()
      const [quote] = await fetchRampQuotes(onLogEvent)
      await quote.approveQuote({ coreWallet: wallet })

      const link = makeReturnLink(appended)
      rampDeeplinkManager.handleDeeplink({
        type: 'ramp',
        direction: 'buy',
        providerId: 'revolut',
        path: '',
        query: Object.fromEntries(link.searchParams),
        uri: link.href
      })
      expect(onLogEvent).toHaveBeenCalledTimes(1)
      expect(onLogEvent).toHaveBeenCalledWith('Buy_Success', expectedEvent)
    }
  )
})

describe('Revolut fiat provider', () => {
  it.each(appendedForms)(
    'logs the order id it sent when the return link ends in "%s"',
    async appended => {
      const provider = await makeLegacyProvider()
      const regionCode = { countryCode: 'DE' }
      await provider.getSupportedAssets({
        direction: 'buy',
        regionCode,
        paymentTypes: ['revolut']
      })
      const quote = await provider.getQuote({
        // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
        pluginUtils: {} as FiatPluginUtils,
        wallet,
        pluginId: 'bitcoin',
        tokenId: null,
        displayCurrencyCode: 'BTC',
        exchangeAmount: '100',
        fiatCurrencyCode: 'iso:EUR',
        amountType: 'fiat',
        direction: 'buy',
        paymentTypes: ['revolut'],
        regionCode
      })

      let handler: LinkHandler | undefined
      let onModal = (): void => {}
      const modalShown = new Promise<void>(resolve => {
        onModal = resolve
      })
      const trackConversion = jest.fn()
      const showUi = {
        trackConversion,
        buttonModal: async () => {
          onModal()
        },
        openExternalWebView: async (params: {
          deeplinkHandler: LinkHandler
        }) => {
          handler = params.deeplinkHandler
        }
      } as unknown as FiatPluginUi
      await quote.approveQuote({ showUi, coreWallet: wallet })

      const link = makeReturnLink(appended)
      await handler?.({
        type: 'fiatProvider',
        direction: 'buy',
        providerId: 'revolut',
        path: '',
        query: Object.fromEntries(link.searchParams),
        uri: link.href
      })
      await modalShown
      expect(trackConversion).toHaveBeenCalledTimes(1)
      expect(trackConversion).toHaveBeenCalledWith('Buy_Success', expectedEvent)
    }
  )
})
