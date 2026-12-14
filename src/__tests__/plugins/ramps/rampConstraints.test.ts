import { describe, expect, it } from '@jest/globals'

import type { FiatPaymentType } from '../../../plugins/gui/fiatPluginTypes'
import { validateRampConstraintParams } from '../../../plugins/ramps/rampConstraints'
import { fakeFiatPaymentTypes } from '../../../util/fake/fakeFiatPaymentTypes'

const check = (
  rampPluginId: string,
  paymentType: FiatPaymentType,
  countryCode: string,
  direction: 'buy' | 'sell' = 'buy',
  fiatCurrencyCode = 'iso:EUR'
): boolean =>
  validateRampConstraintParams({
    rampPluginId,
    cryptoAsset: { pluginId: 'bitcoin', tokenId: null },
    fiatCurrencyCode,
    direction,
    regionCode: { countryCode },
    paymentType
  })

// Each domestic scheme with its home country and a neighbour:
const domesticSchemes: Array<[FiatPaymentType, string, string]> = [
  ['bancomatpay', 'IT', 'FR'],
  ['bancontact', 'BE', 'NL'],
  ['belfius', 'BE', 'NL'],
  ['blik', 'PL', 'DE'],
  ['eps', 'AT', 'DE'],
  ['mbway', 'PT', 'ES'],
  ['multibanco', 'PT', 'ES'],
  ['swish', 'SE', 'NO']
]

describe('validateRampConstraintParams', () => {
  describe.each(['paybis', 'moonpay'])('%s buys', rampPluginId => {
    it.each(domesticSchemes)(
      'offers %s in %s, not in %s',
      (paymentType, homeCountry, neighbour) => {
        expect(check(rampPluginId, paymentType, homeCountry)).toBe(true)
        expect(check(rampPluginId, paymentType, neighbour)).toBe(false)
      }
    )
  })

  it('keeps ACH, Venmo and Cash App Pay to the US', () => {
    for (const paymentType of ['ach', 'venmo', 'cashapp'] as const) {
      expect(check('moonpay', paymentType, 'US')).toBe(true)
      expect(check('moonpay', paymentType, 'CA')).toBe(false)
    }
  })

  it('keeps Revolut to its countries', () => {
    expect(check('moonpay', 'revolut', 'PL')).toBe(true)
    expect(check('moonpay', 'revolut', 'US')).toBe(false)
  })

  it('keeps PayPal to its countries', () => {
    expect(check('moonpay', 'paypal', 'DE')).toBe(true)
    expect(check('moonpay', 'paypal', 'UA')).toBe(false)
  })

  it('refuses Paybis in GB for every payment type', () => {
    for (const paymentType of fakeFiatPaymentTypes) {
      expect(check('paybis', paymentType, 'GB')).toBe(false)
    }
  })

  it('allows a Paybis sell only in the US with a card', () => {
    expect(check('paybis', 'credit', 'US', 'sell')).toBe(true)
    expect(check('paybis', 'credit', 'DE', 'sell')).toBe(false)
    expect(check('paybis', 'applepay', 'US', 'sell')).toBe(false)
  })

  it('refuses Banxa ACH', () => {
    expect(check('banxa', 'ach', 'US')).toBe(false)
    expect(check('banxa', 'credit', 'US')).toBe(true)
  })

  it('passes Infinite', () => {
    expect(check('infinite', 'credit', 'US')).toBe(true)
  })
})
