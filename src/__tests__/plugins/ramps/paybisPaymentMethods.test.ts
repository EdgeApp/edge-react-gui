import { describe, expect, it } from '@jest/globals'

import type { FiatPaymentType } from '../../../plugins/gui/fiatPluginTypes'
import {
  getPaybisDisplayNameMethodIds,
  getPaybisListedBuyMethodId,
  getPaybisListedSellMethodId,
  getPaybisSellPaymentType
} from '../../../plugins/ramps/paybis/paybisPaymentMethods'
import type {
  PaybisBuyMethod,
  PaybisSellMethod
} from '../../../plugins/ramps/paybis/paybisRampTypes'
import {
  fakePaybisDisplayNameBuyMethods,
  fakePaybisLiveBuyMethods
} from '../../../util/fake/fakePaybisBuyPairs'
import { fakePaybisLiveSellMethods } from '../../../util/fake/fakePaybisSellPairs'

/** Bitcoin and Ether, as a buy-pairs entry lists them. */
const BTC = { currencyCode: 'BTC' }
const ETH = { currencyCode: 'ETH' }

/** A method buying Bitcoin with EUR, under the ID and display name given. */
const makeMethod = (name?: string, displayName?: string): PaybisBuyMethod => ({
  name,
  displayName,
  pairs: [{ from: 'EUR', to: [BTC] }]
})

describe('getPaybisDisplayNameMethodIds', () => {
  it('files each method under its type, fiat and crypto, Klarna under two fiats', () => {
    expect(
      getPaybisDisplayNameMethodIds(fakePaybisDisplayNameBuyMethods)
    ).toEqual({
      bancomatpay: { EUR: { BTC: 'test-id-bancomatpay' } },
      bancontact: { EUR: { BTC: 'test-id-bancontact' } },
      belfius: { EUR: { BTC: 'test-id-belfius' } },
      blik: { PLN: { BTC: 'test-id-blik' } },
      eps: { EUR: { BTC: 'test-id-eps' } },
      ideal: { EUR: { BTC: 'test-id-ideal' } },
      klarna: {
        EUR: { BTC: 'test-id-klarna-eur' },
        SEK: { BTC: 'test-id-klarna-sek' }
      },
      mbway: { EUR: { BTC: 'test-id-mbway' } },
      multibanco: { EUR: { BTC: 'test-id-multibanco' } },
      swish: { SEK: { BTC: 'test-id-swish' } }
    })
  })

  it.each<[string, FiatPaymentType]>([
    ['MB WAY', 'mbway'],
    ['BANCOMAT Pay', 'bancomatpay'],
    [' blik ', 'blik'],
    ['Belfius Pay', 'belfius'],
    ['iDEAL | Wero', 'ideal']
  ])('files the spelling %j under %s', (displayName, paymentType) => {
    expect(
      getPaybisDisplayNameMethodIds([
        makeMethod('test-id-variant', displayName)
      ])
    ).toEqual({ [paymentType]: { EUR: { BTC: 'test-id-variant' } } })
  })

  it('files a method under every fiat and crypto it lists', () => {
    expect(
      getPaybisDisplayNameMethodIds([
        {
          name: 'test-id-swish',
          displayName: 'Swish',
          pairs: [
            { from: 'SEK', to: [BTC, ETH] },
            { from: 'EUR', to: [BTC] }
          ]
        }
      ])
    ).toEqual({
      swish: {
        EUR: { BTC: 'test-id-swish' },
        SEK: { BTC: 'test-id-swish', ETH: 'test-id-swish' }
      }
    })
  })

  it('leaves out methods with known IDs', () => {
    expect(
      getPaybisDisplayNameMethodIds([
        makeMethod('method-id-credit-card', 'iDEAL'),
        makeMethod('test-id-ideal', 'iDEAL')
      ])
    ).toEqual({ ideal: { EUR: { BTC: 'test-id-ideal' } } })
  })

  it('leaves out a method without an ID, or with an unknown ID and no display name', () => {
    expect(
      getPaybisDisplayNameMethodIds([
        makeMethod(undefined, 'BLIK'),
        makeMethod('test-id-unknown')
      ])
    ).toEqual({})
  })

  it('gives nothing for the recorded live reply', () => {
    expect(getPaybisDisplayNameMethodIds(fakePaybisLiveBuyMethods)).toEqual({})
  })

  it.each(['iDEAL in3', 'iDEAL | in3', 'iDEAL in3 (EUR)'])(
    'leaves out %j, which starts with a brand but names another product',
    displayName => {
      const in3 = makeMethod('test-id-ideal-in3', displayName)
      const wero = makeMethod('test-id-ideal-wero', 'iDEAL | Wero')

      expect(getPaybisDisplayNameMethodIds([in3])).toEqual({})
      expect(getPaybisDisplayNameMethodIds([in3, wero])).toEqual({
        ideal: { EUR: { BTC: 'test-id-ideal-wero' } }
      })
    }
  )

  it('keeps one ID per type, fiat and crypto: the exact name, or else the first listed', () => {
    const ideal = makeMethod('test-id-ideal', 'iDEAL')
    const idealEur = makeMethod('test-id-ideal-eur', 'iDEAL (EUR)')
    const wero = makeMethod('test-id-ideal-wero', 'iDEAL | Wero')

    expect(getPaybisDisplayNameMethodIds([wero, ideal])).toEqual({
      ideal: { EUR: { BTC: 'test-id-ideal' } }
    })
    expect(getPaybisDisplayNameMethodIds([ideal, wero])).toEqual({
      ideal: { EUR: { BTC: 'test-id-ideal' } }
    })
    expect(getPaybisDisplayNameMethodIds([idealEur, wero])).toEqual({
      ideal: { EUR: { BTC: 'test-id-ideal-eur' } }
    })
    expect(getPaybisDisplayNameMethodIds([wero, idealEur])).toEqual({
      ideal: { EUR: { BTC: 'test-id-ideal-wero' } }
    })
    // The exact name wins only the cryptos it lists:
    expect(
      getPaybisDisplayNameMethodIds([
        { ...wero, pairs: [{ from: 'EUR', to: [BTC, ETH] }] },
        ideal
      ])
    ).toEqual({
      ideal: { EUR: { BTC: 'test-id-ideal', ETH: 'test-id-ideal-wero' } }
    })
  })

  it('lets the exact name win only the fiats it lists', () => {
    expect(
      getPaybisDisplayNameMethodIds([
        makeMethod('test-id-klarna', 'Klarna'),
        {
          name: 'test-id-klarna-sek',
          displayName: 'Klarna (SEK)',
          pairs: [{ from: 'SEK', to: [BTC] }]
        }
      ])
    ).toEqual({
      klarna: {
        EUR: { BTC: 'test-id-klarna' },
        SEK: { BTC: 'test-id-klarna-sek' }
      }
    })
  })

  it('matches a brand only at the start of a display name', () => {
    expect(
      getPaybisDisplayNameMethodIds([
        {
          name: 'test-id-pay-by-blik',
          displayName: 'Pay by BLIK',
          pairs: [{ from: 'PLN', to: [BTC] }]
        }
      ])
    ).toEqual({})
  })

  it('files a fiat code such as __proto__ as its own entry, never on Object.prototype', () => {
    const methodIds = getPaybisDisplayNameMethodIds([
      {
        name: 'test-id-blik',
        displayName: 'BLIK',
        pairs: [
          { from: '__proto__', to: [{ currencyCode: 'polluted' }] },
          { from: 'constructor', to: [{ currencyCode: 'polluted' }] }
        ]
      }
    ])

    expect(Object.getOwnPropertyNames(Object.prototype)).not.toContain(
      'polluted'
    )
    expect(Object.getOwnPropertyNames(Object)).not.toContain('polluted')
    expect(Object.entries(methodIds.blik ?? {})).toEqual([
      ['__proto__', { polluted: 'test-id-blik' }],
      ['constructor', { polluted: 'test-id-blik' }]
    ])
  })
})

describe('getPaybisListedBuyMethodId', () => {
  it.each<[FiatPaymentType, string]>([
    ['applepay', 'method-id-apple-pay-credit-card'],
    ['googlepay', 'method-id-google-pay-credit-card']
  ])(
    'gives %s its own ID where the recorded reply lists it',
    (paymentType, methodId) => {
      for (const fiat of ['EUR', 'USD']) {
        expect(
          getPaybisListedBuyMethodId(
            fakePaybisLiveBuyMethods,
            paymentType,
            fiat,
            'BTC'
          )
        ).toBe(methodId)
      }
    }
  )

  it('needs one pair that lists both the fiat and the crypto', () => {
    const applePay: PaybisBuyMethod = {
      name: 'method-id-apple-pay-credit-card',
      displayName: 'Apple Pay',
      pairs: [
        { from: 'EUR', to: [BTC] },
        { from: 'USD', to: [ETH] }
      ]
    }

    expect(
      getPaybisListedBuyMethodId([applePay], 'applepay', 'USD', 'ETH')
    ).toBe('method-id-apple-pay-credit-card')
    expect(
      getPaybisListedBuyMethodId([applePay], 'applepay', 'EUR', 'ETH')
    ).toBeUndefined()
    expect(
      getPaybisListedBuyMethodId([applePay], 'applepay', 'MXN', 'BTC')
    ).toBeUndefined()
  })

  it('gives nothing when the reply leaves the method out', () => {
    expect(
      getPaybisListedBuyMethodId(
        fakePaybisDisplayNameBuyMethods,
        'applepay',
        'EUR',
        'BTC'
      )
    ).toBeUndefined()
  })

  it('gives nothing for a type with no method of its own, even beside a method with no ID', () => {
    const methods = [makeMethod(undefined, 'Card'), ...fakePaybisLiveBuyMethods]

    for (const paymentType of ['credit', 'revolut', 'blik'] as const) {
      expect(
        getPaybisListedBuyMethodId(methods, paymentType, 'EUR', 'BTC')
      ).toBeUndefined()
    }
  })

  it.each<[FiatPaymentType, string, string, string]>([
    ['neteller', 'method-id_bridgerpay_neteller', 'EUR', 'PLN'],
    ['paypal', 'method-id_bridgerpay_paypal', 'SEK', 'MXN'],
    ['sepa', 'method-id-manual-bank-transfer', 'EUR', 'USD'],
    ['skrill', 'method-id_apm_bridgerpay_skrill', 'USD', 'SEK'],
    ['wire', 'method-id-swift-bank-transfer', 'PLN', 'EUR']
  ])(
    'gives %s its ID %s with %s, which the recorded reply lists it with, and nothing with %s',
    (paymentType, methodId, listedFiat, unlistedFiat) => {
      expect(
        getPaybisListedBuyMethodId(
          fakePaybisLiveBuyMethods,
          paymentType,
          listedFiat,
          'BTC'
        )
      ).toBe(methodId)
      expect(
        getPaybisListedBuyMethodId(
          fakePaybisLiveBuyMethods,
          paymentType,
          unlistedFiat,
          'BTC'
        )
      ).toBeUndefined()
      expect(
        getPaybisListedBuyMethodId(
          fakePaybisLiveBuyMethods,
          paymentType,
          listedFiat,
          'ETH'
        )
      ).toBeUndefined()
    }
  )
})

describe('getPaybisListedSellMethodId', () => {
  it.each<[FiatPaymentType, string, string, string]>([
    ['neteller', 'method-id_bridgerpay_sell_neteller', 'EUR', 'PLN'],
    ['sepa', 'method-id-bank-transfer-out', 'EUR', 'USD'],
    ['skrill', 'method-id_bridgerpay_sell_skrill', 'USD', 'CAD'],
    ['wire', 'method-id-swift-bank-transfer-out', 'PLN', 'MXN']
  ])(
    'gives %s its ID %s with %s, which the recorded reply lists it with, and nothing with %s',
    (paymentType, methodId, listedFiat, unlistedFiat) => {
      expect(
        getPaybisListedSellMethodId(
          fakePaybisLiveSellMethods,
          paymentType,
          listedFiat,
          'BTC'
        )
      ).toBe(methodId)
      expect(
        getPaybisListedSellMethodId(
          fakePaybisLiveSellMethods,
          paymentType,
          unlistedFiat,
          'BTC'
        )
      ).toBeUndefined()
      expect(
        getPaybisListedSellMethodId(
          fakePaybisLiveSellMethods,
          paymentType,
          listedFiat,
          'ETH'
        )
      ).toBeUndefined()
    }
  )

  it('needs one pair that lists both the fiat and the crypto', () => {
    const sepaPayout: PaybisSellMethod = {
      name: 'method-id-bank-transfer-out',
      pairs: [
        { fromAssetId: 'BTC', to: ['EUR'] },
        { fromAssetId: 'ETH', to: ['USD'] }
      ]
    }

    expect(
      getPaybisListedSellMethodId([sepaPayout], 'sepa', 'USD', 'ETH')
    ).toBe('method-id-bank-transfer-out')
    expect(
      getPaybisListedSellMethodId([sepaPayout], 'sepa', 'USD', 'BTC')
    ).toBeUndefined()
    expect(
      getPaybisListedSellMethodId([sepaPayout], 'sepa', 'MXN', 'BTC')
    ).toBeUndefined()
  })

  it('gives nothing for a type with no payout of its own, even beside a payout with no ID', () => {
    const methods: PaybisSellMethod[] = [
      { name: undefined, pairs: [{ fromAssetId: 'BTC', to: ['USD', 'MXN'] }] },
      ...fakePaybisLiveSellMethods
    ]

    for (const paymentType of ['credit', 'mexicobank', 'paypal'] as const) {
      expect(
        getPaybisListedSellMethodId(methods, paymentType, 'USD', 'BTC')
      ).toBeUndefined()
      expect(
        getPaybisListedSellMethodId(methods, paymentType, 'MXN', 'BTC')
      ).toBeUndefined()
    }
  })

  it('gives nothing when the reply leaves the payout out', () => {
    const methods = fakePaybisLiveSellMethods.filter(
      method => method.name !== 'method-id-bank-transfer-out'
    )

    expect(
      getPaybisListedSellMethodId(methods, 'sepa', 'EUR', 'BTC')
    ).toBeUndefined()
  })
})

describe('getPaybisSellPaymentType', () => {
  it('gives each recorded payout its payment type', () => {
    expect(
      fakePaybisLiveSellMethods.map(method =>
        getPaybisSellPaymentType(method.name)
      )
    ).toEqual(['sepa', 'credit', 'wire', 'mexicobank', 'neteller', 'skrill'])
  })

  it('gives nothing for an unknown ID, or none', () => {
    expect(getPaybisSellPaymentType('method-id-unknown-out')).toBeUndefined()
    expect(getPaybisSellPaymentType('constructor')).toBeUndefined()
    expect(getPaybisSellPaymentType(undefined)).toBeUndefined()
  })
})
