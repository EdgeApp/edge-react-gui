import { describe, expect, it, jest } from '@jest/globals'

import type {
  RampCheckSupportRequest,
  RampPlugin,
  RampPluginConfig
} from '../../../plugins/ramps/rampPluginTypes'
import { revolutRampPlugin } from '../../../plugins/ramps/revolut/revolutRampPlugin'
import {
  fetchRevolutConfig,
  type RevolutConfig
} from '../../../plugins/ramps/revolut/util/fetchRevolut'

jest.mock('../../../plugins/ramps/revolut/util/fetchRevolut', () => ({
  ...jest.requireActual<object>(
    '../../../plugins/ramps/revolut/util/fetchRevolut'
  ),
  fetchRevolutConfig: jest.fn()
}))

const mockFetchConfig = jest.mocked(fetchRevolutConfig)

const makeConfig = (polygonCurrency: string): RevolutConfig => ({
  version: '1',
  countries: ['DE'],
  fiat: [{ currency: 'EUR', min_limit: 10, max_limit: 10000 }],
  crypto: [
    {
      id: polygonCurrency,
      currency: polygonCurrency,
      blockchain: 'POLYGON',
      smartContractAddress: undefined
    }
  ],
  payment_methods: ['revolut']
})

const makePlugin = (): RampPlugin =>
  revolutRampPlugin({
    initOptions: { apiKey: 'test-api-key' },
    store: {
      deleteItem: async () => {},
      listItemIds: async () => [],
      getItem: async () => '',
      setItem: async () => {}
    },

    account: { currencyConfig: {} } as unknown as RampPluginConfig['account'],
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    navigation: {} as RampPluginConfig['navigation'],
    onLogEvent: () => {},
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    disklet: {} as RampPluginConfig['disklet']
  })

const polygonEurBuy: RampCheckSupportRequest = {
  direction: 'buy',
  regionCode: { countryCode: 'DE' },
  fiatAsset: { currencyCode: 'EUR' },
  cryptoAsset: { pluginId: 'polygon', tokenId: null }
}

describe('revolutRampPlugin Polygon', () => {
  it('supports native Polygon listed under the MATIC ticker', async () => {
    mockFetchConfig.mockResolvedValue(makeConfig('MATIC'))

    const result = await makePlugin().checkSupport(polygonEurBuy)

    expect(result).toEqual({ supported: true, supportedAmountTypes: ['fiat'] })
  })

  it('still supports native Polygon listed under the POL ticker', async () => {
    mockFetchConfig.mockResolvedValue(makeConfig('POL'))

    const result = await makePlugin().checkSupport(polygonEurBuy)

    expect(result.supported).toBe(true)
  })

  it('skips an unknown native Polygon ticker', async () => {
    mockFetchConfig.mockResolvedValue(makeConfig('UNKNOWN'))

    const result = await makePlugin().checkSupport(polygonEurBuy)

    expect(result.supported).not.toBe(true)
    expect(result.supportedAmountTypes).toBeUndefined()
  })
})
