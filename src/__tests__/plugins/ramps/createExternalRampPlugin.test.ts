import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'
import type { InfoRollup } from 'edge-info-server'

import type { PluginViewParams } from '../../../components/scenes/GuiPluginViewScene'
import type { FiatPaymentType } from '../../../plugins/gui/fiatPluginTypes'
import type {
  RampPlugin,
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

describe('createExternalRampPlugin rampQuoteFilter', () => {
  afterEach(() => {
    delete infoServerData.rollup
  })

  /** Serves an info rollup whose rampQuoteFilter turns off `blocked`. */
  const blockQuotes = (blocked: object[]): void => {
    infoServerData.rollup = {
      rampQuoteFilter: { $nor: blocked }
    } as unknown as InfoRollup
  }

  const makePlugin = (paymentTypes: FiatPaymentType[]): RampPlugin =>
    createExternalRampPlugin(
      'test-ramp',
      {
        partnerIcon: 'icon.png',
        guiPlugin: GUI_PLUGIN,
        buy: {
          paymentTypes,
          countries: ['DE'],
          cryptoAssets: [{ pluginId: 'bitcoin', tokenId: null }],
          settlementRange: {
            min: { value: 1, unit: 'days' },
            max: { value: 3, unit: 'days' }
          },
          deepPath: '/buy'
        }
      },
      { navigation: { navigate: jest.fn() } } as unknown as RampPluginConfig
    )

  /** Whether the plugin supports a buy of BTC for EUR in Germany. */
  const isSupported = async (plugin: RampPlugin): Promise<boolean> => {
    const { supported } = await plugin.checkSupport({
      direction: 'buy',
      regionCode: { countryCode: 'DE' },
      fiatAsset: { currencyCode: 'EUR' },
      cryptoAsset: { pluginId: 'bitcoin', tokenId: null }
    })
    return supported
  }

  /** The payment types of the plugin's quotes for REQUEST. */
  const quotedPaymentTypes = async (
    plugin: RampPlugin
  ): Promise<FiatPaymentType[]> => {
    const quotes = await plugin.fetchQuotes(REQUEST)
    return quotes.map(quote => quote.paymentType)
  }

  it('turns the plugin off for the assets the filter blocks', async () => {
    blockQuotes([
      { rampPluginId: 'test-ramp', 'cryptoAsset.pluginId': 'bitcoin' }
    ])
    const plugin = makePlugin(['sepa'])

    expect(await isSupported(plugin)).toBe(false)
    expect(await quotedPaymentTypes(plugin)).toEqual([])
  })

  it('drops only the payment types the filter blocks', async () => {
    blockQuotes([{ rampPluginId: 'test-ramp', paymentType: 'sepa' }])
    const plugin = makePlugin(['sepa', 'credit'])

    expect(await isSupported(plugin)).toBe(true)
    expect(await quotedPaymentTypes(plugin)).toEqual(['credit'])
  })

  it('keeps the quotes the filter does not block', async () => {
    blockQuotes([
      { rampPluginId: 'test-ramp', direction: 'sell' },
      { rampPluginId: 'other-ramp' }
    ])
    const plugin = makePlugin(['sepa'])

    expect(await isSupported(plugin)).toBe(true)
    expect(await quotedPaymentTypes(plugin)).toEqual(['sepa'])
  })
})
