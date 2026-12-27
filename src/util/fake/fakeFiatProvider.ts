import type { EdgeCurrencyWallet } from 'edge-core-js'

import type { FiatPluginUi } from '../../plugins/gui/fiatPluginTypes'
import type {
  FiatProvider,
  FiatProviderFactory,
  FiatProviderGetQuoteParams,
  FiatProviderQuote
} from '../../plugins/gui/fiatProviderTypes'

const bitcoinInfo = {
  pluginId: 'bitcoin',
  currencyCode: 'BTC',
  denominations: [{ name: 'BTC', multiplier: '100000000' }]
}

/** A Bitcoin wallet with the parts a fiat provider's approval reads. */
export const fakeFiatWallet = {
  id: 'wallet-1',
  currencyInfo: bitcoinInfo,
  currencyConfig: { allTokens: {}, currencyInfo: bitcoinInfo },
  getAddresses: async () => [
    { addressType: 'segwitAddress', publicAddress: 'my-address' }
  ],
  getReceiveAddress: async () => ({ publicAddress: 'my-address' })
} as unknown as EdgeCurrencyWallet

/** Quotes a 100 USD Bitcoin trade in California, ready to approve. */
export const getFakeFiatQuote = async (
  factory: FiatProviderFactory,
  apiKeys: unknown,
  trade: Pick<FiatProviderGetQuoteParams, 'direction' | 'paymentTypes'>
): Promise<FiatProviderQuote> => {
  const provider: FiatProvider = await factory.makeProvider({
    deviceId: 'test-device',
    io: {
      store: {
        deleteItem: async () => {},
        listItemIds: async () => [],
        getItem: async () => 'test-user',
        setItem: async () => {}
      },
      makeUuid: async () => 'test-uuid'
    },
    getTokenId: () => null,
    getTokenIdFromContract: () => undefined,
    apiKeys
  })
  const regionCode = { countryCode: 'US', stateProvinceCode: 'CA' }
  await provider.getSupportedAssets({ ...trade, regionCode })
  return await provider.getQuote({
    ...trade,
    pluginId: 'bitcoin',
    tokenId: null,
    displayCurrencyCode: 'BTC',
    exchangeAmount: '100',
    fiatCurrencyCode: 'iso:USD',
    amountType: 'fiat',
    regionCode,
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    pluginUtils: {} as FiatProviderGetQuoteParams['pluginUtils']
  })
}

/** The plugin UI, with only the methods a test passes in. */
export const makeFakeFiatUi = (methods: Partial<FiatPluginUi>): FiatPluginUi =>
  methods as FiatPluginUi
