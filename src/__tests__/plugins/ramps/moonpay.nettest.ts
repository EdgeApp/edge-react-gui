/**
 * Live contract test for MoonPay `GET /v3/currencies`.
 *
 * Run with the package.json `nettest` script. Needs the network and
 * `MOONPAY_API_KEY` (MoonPay's publishable `pk_live_` key); without the key
 * every case is skipped with a printed reason.
 *
 * Pins the odd-input catalog entry "MoonPay /v3/currencies: Polygon native
 * token under a precompile address": native Polygon is listed under the zero
 * address (`pol_polygon`) or under Polygon's native-token precompile
 * `0x0000000000000000000000000000000000001010` (`matic_polygon`), and both
 * must resolve to native Polygon rather than a token.
 */
import { describe, expect, it } from '@jest/globals'
import type { EdgeAccount } from 'edge-core-js'

import {
  getMoonpayTokenContract,
  resolveMoonpayAsset
} from '../../../plugins/ramps/moonpay/moonpayAssetUtils'
import {
  asMoonpayCurrencies,
  type MoonpayCurrency
} from '../../../plugins/ramps/moonpay/moonpayRampTypes'

const apiKey = process.env.MOONPAY_API_KEY
const apiUrl = process.env.MOONPAY_API_URL ?? 'https://api.moonpay.com'

const POLYGON_NATIVE_CODES = ['matic_polygon', 'pol_polygon']
const POLYGON_NATIVE_CONTRACTS = [
  '0x0000000000000000000000000000000000000000',
  '0x0000000000000000000000000000000000001010'
]

// Native assets resolve without reading the account's tokens:
const emptyAccount = {
  currencyConfig: { polygon: { allTokens: {} } }
} as unknown as EdgeAccount

const fetchCurrencies = async (): Promise<MoonpayCurrency[]> => {
  const response = await fetch(`${apiUrl}/v3/currencies?apiKey=${apiKey}`)
  expect(response.status).toBe(200)
  return asMoonpayCurrencies(await response.json())
}

const polygonCrypto = (currencies: MoonpayCurrency[]): MoonpayCurrency[] =>
  currencies.filter(
    currency =>
      currency.type === 'crypto' && currency.metadata?.networkCode === 'polygon'
  )

const isNativeRecord = (currency: MoonpayCurrency): boolean => {
  const contract = currency.metadata?.contractAddress?.toLowerCase()
  return (
    POLYGON_NATIVE_CODES.includes(currency.code) ||
    (contract != null && POLYGON_NATIVE_CONTRACTS.includes(contract))
  )
}

const itWithKey = apiKey == null ? it.skip : it
if (apiKey == null) {
  console.log('MoonPay nettest skipped: MOONPAY_API_KEY is not set')
}

describe('MoonPay /v3/currencies', () => {
  itWithKey(
    'parses every Polygon native record as native Polygon',
    async () => {
      const currencies = await fetchCurrencies()
      const natives = polygonCrypto(currencies).filter(isNativeRecord)
      console.log(
        'Polygon native records:',
        natives.map(c => `${c.code} ${c.metadata?.contractAddress ?? 'null'}`)
      )

      expect(natives.length).toBeGreaterThan(0)
      for (const currency of natives) {
        if (currency.metadata == null) throw new Error(currency.code)
        expect(getMoonpayTokenContract(currency.metadata)).toBe(null)
        expect(resolveMoonpayAsset(emptyAccount, currency.metadata)).toEqual({
          pluginId: 'polygon',
          tokenId: null
        })
      }
    },
    30000
  )

  itWithKey(
    'keeps every other Polygon record as a token contract',
    async () => {
      const currencies = await fetchCurrencies()
      const tokens = polygonCrypto(currencies).filter(
        currency => !isNativeRecord(currency)
      )

      expect(tokens.length).toBeGreaterThan(0)
      for (const currency of tokens) {
        if (currency.metadata == null) throw new Error(currency.code)
        expect(getMoonpayTokenContract(currency.metadata)).toBe(
          currency.metadata.contractAddress
        )
      }
    },
    30000
  )
})
