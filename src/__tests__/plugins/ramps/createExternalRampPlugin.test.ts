import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import type { PluginViewParams } from '../../../components/scenes/GuiPluginViewScene'
import type {
  RampPluginConfig,
  RampQuoteRequest,
  SettlementRange
} from '../../../plugins/ramps/rampPluginTypes'
import {
  createExternalRampPlugin,
  type DirectionSupportData
} from '../../../plugins/ramps/utils/createExternalRampPlugin'
import type { GuiPlugin } from '../../../types/GuiPluginTypes'
import { infoServerData } from '../../../util/network'

jest.mock('../../../components/services/AirshipInstance', () => ({
  showToastSpinner: async (message: string, promise: Promise<unknown>) =>
    await promise
}))

const GUI_PLUGIN: GuiPlugin = {
  pluginId: 'test-ramp',
  storeId: 'test.ramp',
  baseUri: 'https://ramp.example',
  displayName: 'Test Ramp'
} as unknown as GuiPlugin

const REQUEST: RampQuoteRequest = {
  wallet: {
    currencyInfo: { pluginId: 'bitcoin' }
  } as unknown as EdgeCurrencyWallet,
  tokenId: null,
  displayCurrencyCode: 'BTC',
  amountQuery: { exchangeAmount: '500' },
  fiatCurrencyCode: 'iso:EUR',
  amountType: 'fiat',
  direction: 'buy',
  regionCode: { countryCode: 'DE' }
}

/** Approves the plugin's first quote and returns the deep query it opened. */
async function approveWith(
  resolveDeepQuery: DirectionSupportData['resolveDeepQuery']
): Promise<PluginViewParams['deepQuery']> {
  const navigate = jest.fn()
  const plugin = createExternalRampPlugin(
    'test-ramp',
    {
      partnerIcon: 'icon.png',
      guiPlugin: GUI_PLUGIN,
      buy: {
        paymentTypes: ['sepa'],
        countries: ['DE'],
        cryptoAssets: [{ pluginId: 'bitcoin', tokenId: null }],
        settlementRange: {
          min: { value: 1, unit: 'days' },
          max: { value: 3, unit: 'days' }
        },
        deepPath: '/buy',
        deepQuery: { wallet: 'Edge', lang: 'en' },
        resolveDeepQuery
      }
    },
    { navigation: { navigate } } as unknown as RampPluginConfig
  )

  const [quote] = await plugin.fetchQuotes(REQUEST)
  await quote.approveQuote({ coreWallet: REQUEST.wallet })

  expect(navigate).toHaveBeenCalledTimes(1)
  const [route, params] = navigate.mock.calls[0] as [string, PluginViewParams]
  expect(route).toBe('pluginViewBuy')
  return params.deepQuery
}

describe('createExternalRampPlugin approveQuote', () => {
  it('merges the resolved query over the static deep query', async () => {
    const deepQuery = await approveWith(async () => ({
      session: 'jwt',
      lang: 'de'
    }))

    expect(deepQuery).toEqual({ wallet: 'Edge', lang: 'de', session: 'jwt' })
  })

  it('keeps the static deep query when the resolver returns nothing', async () => {
    const deepQuery = await approveWith(async () => undefined)

    expect(deepQuery).toEqual({ wallet: 'Edge', lang: 'en' })
  })
})

describe('createExternalRampPlugin settlementRange', () => {
  const buyRange: SettlementRange = {
    min: { value: 10, unit: 'minutes' },
    max: { value: 30, unit: 'minutes' }
  }
  const sellRange: SettlementRange = {
    min: { value: 1, unit: 'days' },
    max: { value: 3, unit: 'days' }
  }

  const quotedRanges = async (
    settlementRange: DirectionSupportData['settlementRange'],
    direction: 'buy' | 'sell'
  ): Promise<SettlementRange[]> => {
    const support: DirectionSupportData = {
      paymentTypes: ['sepa'],
      countries: ['DE'],
      cryptoAssets: [{ pluginId: 'bitcoin', tokenId: null }],
      settlementRange,
      deepPath: '/'
    }
    const plugin = createExternalRampPlugin(
      'test-ramp',
      {
        partnerIcon: 'icon.png',
        guiPlugin: GUI_PLUGIN,
        buy: support,
        sell: support
      },
      {} as unknown as RampPluginConfig
    )
    const quotes = await plugin.fetchQuotes({ ...REQUEST, direction })
    return quotes.map(quote => quote.settlementRange)
  }

  it('shows a fixed range on every quote', async () => {
    expect(await quotedRanges(sellRange, 'buy')).toEqual([sellRange])
    expect(await quotedRanges(sellRange, 'sell')).toEqual([sellRange])
  })

  it('asks a range function for each request', async () => {
    const pickRange = (request: RampQuoteRequest): SettlementRange =>
      request.direction === 'buy' ? buyRange : sellRange

    expect(await quotedRanges(pickRange, 'buy')).toEqual([buyRange])
    expect(await quotedRanges(pickRange, 'sell')).toEqual([sellRange])
  })
})

describe('createExternalRampPlugin constraints', () => {
  const originalRollup = infoServerData.rollup

  afterEach(() => {
    infoServerData.rollup = originalRollup
  })

  const setFilter = (rampQuoteFilter: object): void => {
    infoServerData.rollup = {
      rampQuoteFilter
    } as unknown as typeof infoServerData.rollup
  }

  const support: DirectionSupportData = {
    paymentTypes: ['sepa', 'venmo'],
    countries: ['DE', 'US'],
    cryptoAssets: [{ pluginId: 'bitcoin', tokenId: null }],
    settlementRange: {
      min: { value: 1, unit: 'days' },
      max: { value: 3, unit: 'days' }
    },
    deepPath: '/'
  }
  const plugin = createExternalRampPlugin(
    'test-ramp',
    {
      partnerIcon: 'icon.png',
      guiPlugin: GUI_PLUGIN,
      buy: support,
      sell: support
    },
    {} as unknown as RampPluginConfig
  )

  const offered = async (
    countryCode: string,
    direction: 'buy' | 'sell' = 'buy'
  ): Promise<{ supported: boolean; paymentTypes: string[] }> => {
    const regionCode = { countryCode }
    const { supported } = await plugin.checkSupport({
      direction,
      regionCode,
      fiatAsset: { currencyCode: 'iso:EUR' },
      cryptoAsset: { pluginId: 'bitcoin', tokenId: null }
    })
    const quotes = await plugin.fetchQuotes({
      ...REQUEST,
      direction,
      regionCode
    })
    return { supported, paymentTypes: quotes.map(quote => quote.paymentType) }
  }

  it('quotes only the payment types the built-in constraints allow', async () => {
    infoServerData.rollup = undefined
    expect(await offered('DE')).toEqual({
      supported: true,
      paymentTypes: ['sepa']
    })
    expect(await offered('US')).toEqual({
      supported: true,
      paymentTypes: ['sepa', 'venmo']
    })
  })

  it('turns off when the info server filters out the provider', async () => {
    setFilter({ rampPluginId: { $ne: 'test-ramp' } })
    expect(await offered('DE')).toEqual({ supported: false, paymentTypes: [] })
  })

  it('stays on when the info server filters out another provider', async () => {
    setFilter({ rampPluginId: { $ne: 'other-ramp' } })
    expect(await offered('DE')).toEqual({
      supported: true,
      paymentTypes: ['sepa']
    })
  })

  it('turns off only the direction the info server filters out', async () => {
    setFilter({ direction: { $ne: 'sell' } })
    expect((await offered('DE', 'buy')).supported).toBe(true)
    expect(await offered('DE', 'sell')).toEqual({
      supported: false,
      paymentTypes: []
    })
  })
})
