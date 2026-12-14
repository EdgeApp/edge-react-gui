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

  it('offers Paybis iDEAL in the Netherlands only', () => {
    expect(check('paybis', 'ideal', 'NL')).toBe(true)
    expect(check('paybis', 'ideal', 'BE')).toBe(false)
  })

  // The gate takes the fiat code with or without its iso: prefix:
  describe.each(['', 'iso:'])(
    'Paybis Klarna with fiat codes like %sEUR',
    prefix => {
      it.each(['AT', 'BE', 'DE', 'ES', 'FI', 'NL'])(
        'offers it with EUR in %s',
        countryCode => {
          expect(
            check('paybis', 'klarna', countryCode, 'buy', `${prefix}EUR`)
          ).toBe(true)
        }
      )

      it.each(['SE', 'PT', 'IT'])('refuses it with EUR in %s', countryCode => {
        expect(
          check('paybis', 'klarna', countryCode, 'buy', `${prefix}EUR`)
        ).toBe(false)
      })

      it('offers it with SEK in Sweden only', () => {
        expect(check('paybis', 'klarna', 'SE', 'buy', `${prefix}SEK`)).toBe(
          true
        )
        expect(check('paybis', 'klarna', 'DE', 'buy', `${prefix}SEK`)).toBe(
          false
        )
      })

      it('refuses it with any other fiat', () => {
        expect(check('paybis', 'klarna', 'PL', 'buy', `${prefix}PLN`)).toBe(
          false
        )
      })
    }
  )

  it('leaves Banxa iDEAL and Klarna outside the Paybis gates', () => {
    expect(check('banxa', 'ideal', 'BE')).toBe(true)
    expect(check('banxa', 'klarna', 'SE', 'buy', 'iso:EUR')).toBe(true)
  })

  it('refuses Banxa ACH', () => {
    expect(check('banxa', 'ach', 'US')).toBe(false)
    expect(check('banxa', 'credit', 'US')).toBe(true)
  })

  it('passes Infinite', () => {
    expect(check('infinite', 'credit', 'US')).toBe(true)
  })
})
