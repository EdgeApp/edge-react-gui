import { describe, expect, it } from '@jest/globals'

import type { FiatPaymentType } from '../../../plugins/gui/fiatPluginTypes'
import { validateRampConstraintParams } from '../../../plugins/ramps/rampConstraints'
import { fakeFiatPaymentTypes } from '../../../util/fake/fakeFiatPaymentTypes'

const check = (
  rampPluginId: string,
  paymentType: FiatPaymentType,
  countryCode: string,
  direction: 'buy' | 'sell' = 'buy',
  fiatCurrencyCode = 'iso:EUR',
  stateProvinceCode?: string
): boolean =>
  validateRampConstraintParams({
    rampPluginId,
    cryptoAsset: { pluginId: 'bitcoin', tokenId: null },
    fiatCurrencyCode,
    direction,
    regionCode: { countryCode, stateProvinceCode },
    paymentType
  })

// The US states and territories Paybis's docs exclude from PayPal, Puerto
// Rico apart, which Edge's region list holds as a country:
const payPalExcludedStates = [
  'AK',
  'AL',
  'AR',
  'LA',
  'MN',
  'ND',
  'NM',
  'NV',
  'NY',
  'VT',
  'WA'
]

// The payment types a Paybis sell pays out to:
const paybisPayoutTypes: FiatPaymentType[] = [
  'credit',
  'neteller',
  'sepa',
  'skrill',
  'wire'
]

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
    expect(check('moonpay', 'paypal', 'BG')).toBe(false)
  })

  it.each(['buy', 'sell'] as const)(
    'refuses a Paybis %s in GB for every payment type',
    direction => {
      for (const paymentType of fakeFiatPaymentTypes) {
        expect(check('paybis', paymentType, 'GB', direction)).toBe(false)
      }
    }
  )

  it('keeps Paybis card sells to the US', () => {
    expect(check('paybis', 'credit', 'US', 'sell')).toBe(true)
    expect(check('paybis', 'credit', 'DE', 'sell')).toBe(false)
    expect(check('paybis', 'credit', 'CA', 'sell')).toBe(false)
  })

  it.each<[FiatPaymentType, string]>([
    ['neteller', 'DE'],
    ['sepa', 'FR'],
    ['skrill', 'CA'],
    ['wire', 'CH']
  ])(
    'offers a Paybis %s sell outside the US, as in %s, and not in the US',
    (paymentType, countryCode) => {
      expect(check('paybis', paymentType, countryCode, 'sell')).toBe(true)
      expect(check('paybis', paymentType, 'US', 'sell')).toBe(false)
    }
  )

  it('refuses a Paybis sell to any other payment type', () => {
    for (const paymentType of fakeFiatPaymentTypes) {
      if (paybisPayoutTypes.includes(paymentType)) continue
      for (const countryCode of ['US', 'DE', 'MX', 'BR', 'CO']) {
        expect(check('paybis', paymentType, countryCode, 'sell')).toBe(false)
      }
    }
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

  it.each(['buy', 'sell'] as const)(
    'offers Paybis SEPA %ss in the EU only',
    direction => {
      for (const countryCode of ['DE', 'FR', 'HR', 'HU', 'PL', 'SE']) {
        expect(check('paybis', 'sepa', countryCode, direction)).toBe(true)
      }
      for (const countryCode of ['CH', 'IS', 'LI', 'NO', 'US']) {
        expect(check('paybis', 'sepa', countryCode, direction)).toBe(false)
      }
    }
  )

  it('offers Paybis PayPal in the EEA except Croatia, Hungary and Iceland', () => {
    for (const countryCode of ['AT', 'DE', 'NL', 'NO', 'PL', 'SE']) {
      expect(check('paybis', 'paypal', countryCode)).toBe(true)
    }
    for (const countryCode of ['HR', 'HU', 'IS', 'CH', 'CA', 'AU']) {
      expect(check('paybis', 'paypal', countryCode)).toBe(false)
    }
  })

  it('offers Paybis PayPal in the US outside the states Paybis excludes', () => {
    expect(check('paybis', 'paypal', 'US', 'buy', 'iso:USD')).toBe(true)
    for (const stateProvinceCode of ['CA', 'FL', 'TX']) {
      expect(
        check('paybis', 'paypal', 'US', 'buy', 'iso:USD', stateProvinceCode)
      ).toBe(true)
    }
    for (const stateProvinceCode of payPalExcludedStates) {
      expect(
        check('paybis', 'paypal', 'US', 'buy', 'iso:USD', stateProvinceCode)
      ).toBe(false)
    }
    expect(check('paybis', 'paypal', 'PR', 'buy', 'iso:USD')).toBe(false)
  })

  it('offers Paybis PayPal in the EEA countries the shared PayPal list leaves out', () => {
    for (const countryCode of [
      'BG',
      'CY',
      'EE',
      'LI',
      'LT',
      'LU',
      'LV',
      'MT',
      'RO',
      'SI',
      'SK'
    ]) {
      expect(check('paybis', 'paypal', countryCode)).toBe(true)
    }
  })

  it.each(['buy', 'sell'] as const)(
    'offers Paybis Neteller %ss everywhere but the US',
    direction => {
      for (const countryCode of ['DE', 'BR', 'CA', 'JP']) {
        expect(check('paybis', 'neteller', countryCode, direction)).toBe(true)
      }
      expect(check('paybis', 'neteller', 'US', direction)).toBe(false)
    }
  )

  it.each(['skrill', 'wire'] as const)(
    'offers Paybis %s buys in every country but GB',
    paymentType => {
      for (const countryCode of ['US', 'DE', 'BR', 'CA', 'JP']) {
        expect(check('paybis', paymentType, countryCode)).toBe(true)
      }
    }
  )

  it("leaves other providers' PayPal, SEPA, Neteller and Skrill outside the Paybis gates", () => {
    expect(check('moonpay', 'paypal', 'CA')).toBe(true)
    expect(check('moonpay', 'paypal', 'US', 'buy', 'iso:USD', 'WA')).toBe(true)
    expect(check('banxa', 'sepa', 'CH')).toBe(true)
    expect(check('banxa', 'sepa', 'US', 'sell')).toBe(true)
    expect(check('moonpay', 'neteller', 'US')).toBe(true)
    expect(check('moonpay', 'skrill', 'US')).toBe(true)
    expect(check('moonpay', 'skrill', 'US', 'sell')).toBe(true)
  })

  it('refuses Banxa ACH', () => {
    expect(check('banxa', 'ach', 'US')).toBe(false)
    expect(check('banxa', 'credit', 'US')).toBe(true)
  })

  it('passes Infinite', () => {
    expect(check('infinite', 'credit', 'US')).toBe(true)
  })
})
