import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import type { PluginViewParams } from '../../../components/scenes/GuiPluginViewScene'
import type {
  RampPluginConfig,
  RampQuoteRequest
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

  it('turns off for the assets the info server filters out', async () => {
    setFilter({
      $nor: [{ rampPluginId: 'test-ramp', 'cryptoAsset.pluginId': 'bitcoin' }]
    })
    expect(await offered('DE')).toEqual({ supported: false, paymentTypes: [] })
  })

  it('drops only the payment types the info server filters out', async () => {
    setFilter({ $nor: [{ rampPluginId: 'test-ramp', paymentType: 'sepa' }] })
    expect(await offered('US')).toEqual({
      supported: true,
      paymentTypes: ['venmo']
    })
  })
})
