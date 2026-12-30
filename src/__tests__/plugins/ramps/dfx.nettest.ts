/**
 * Live contract test for DFX `GET /v1/country` and `GET /v1/fiat`.
 *
 * Run with the package.json `nettest` script. Needs the network but no key,
 * and fails with RampIpCountryError from a country DFX blocks.
 *
 * Pins the odd-input catalog entry "DFX /v1/country and /v1/fiat: country and
 * SEPA Instant support live only in the reply": the plugin keeps its country
 * list and its SEPA Instant rule in code, so these cases compare both with
 * what DFX reports.
 */
import { describe, expect, it, jest } from '@jest/globals'
import { asArray, asBoolean, asJSON, asObject, asString } from 'cleaners'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import { fetchDfx } from '../../../plugins/ramps/dfx/dfxApi'
import { dfxRampPlugin } from '../../../plugins/ramps/dfx/dfxRampPlugin'
import { asDfxFiats } from '../../../plugins/ramps/dfx/dfxRampTypes'
import type { RampPluginConfig } from '../../../plugins/ramps/rampPluginTypes'

jest.mock('../../../components/services/AirshipInstance', () => ({
  showError: jest.fn(),
  showToast: jest.fn(),
  showToastSpinner: jest.fn()
}))

jest.mock('../../../components/services/PermissionsManager', () => ({
  requestPermissionOnSettings: async () => false
}))

const asCountries = asJSON(
  asArray(
    asObject({
      symbol: asString,
      bankAllowed: asBoolean,
      ibanAllowed: asBoolean,
      kycAllowed: asBoolean
    })
  )
)

const asInstantFiats = asJSON(
  asArray(
    asObject({
      name: asString,
      instantBuyable: asBoolean,
      instantSellable: asBoolean
    })
  )
)

const plugin = dfxRampPlugin({
  initOptions: {},
  navigation: { navigate: jest.fn() }
} as unknown as RampPluginConfig)

const isOffered = async (countryCode: string): Promise<boolean> => {
  const { supported } = await plugin.checkSupport({
    direction: 'buy',
    regionCode: { countryCode },
    fiatAsset: { currencyCode: 'EUR' },
    cryptoAsset: { pluginId: 'bitcoin', tokenId: null }
  })
  return supported
}

/** Whether a quote in Germany, a euro-area country, shows the short range. */
const showsInstant = async (
  fiat: string,
  direction: 'buy' | 'sell'
): Promise<boolean> => {
  const [quote] = await plugin.fetchQuotes({
    wallet: {
      currencyInfo: { pluginId: 'bitcoin' }
    } as unknown as EdgeCurrencyWallet,
    tokenId: null,
    displayCurrencyCode: 'BTC',
    amountQuery: { exchangeAmount: '500' },
    fiatCurrencyCode: `iso:${fiat}`,
    amountType: 'fiat',
    direction,
    regionCode: { countryCode: 'DE' }
  })
  return quote.settlementRange.max.unit === 'minutes'
}

describe('DFX live contract', () => {
  it('allows bank, IBAN and KYC in every country Edge offers', async () => {
    const countries = asCountries(await fetchDfx('/country'))

    // Ask the plugin about every two-letter code, so a country DFX drops from
    // its list fails too:
    const letters = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ')
    const codes = letters.flatMap(first => letters.map(last => first + last))
    const offered: string[] = []
    for (const code of codes) {
      if (await isOffered(code)) offered.push(code)
    }

    expect(offered).toContain('BG')
    expect(
      offered.map(code => countries.find(country => country.symbol === code))
    ).toEqual(
      offered.map(symbol => ({
        symbol,
        bankAllowed: true,
        ibanAllowed: true,
        kycAllowed: true
      }))
    )
  }, 30000)

  it('takes SEPA Instant where Edge shows the short range', async () => {
    const reply = await fetchDfx('/fiat')
    const quotable = asDfxFiats(reply).map(fiat => fiat.name)
    const fiats = asInstantFiats(reply)

    for (const name of ['EUR', 'CHF']) {
      expect(quotable).toContain(name)
      const fiat = fiats.find(fiat => fiat.name === name)
      // DFX names these from the fiat's side, so a crypto buy sells the fiat:
      expect(fiat).toEqual({
        name,
        instantSellable: await showsInstant(name, 'buy'),
        instantBuyable: await showsInstant(name, 'sell')
      })
    }
    expect(await showsInstant('EUR', 'buy')).toBe(true)
  }, 30000)
})
