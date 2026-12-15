import type { PaybisBuyMethod } from '../../plugins/ramps/paybis/paybisRampTypes'

/**
 * A buy method of Paybis's buy-pairs reply
 * (`v2/public/currency/pairs/buy-crypto`), with the method ID (`name`) and
 * the display name that every method here carries.
 */
export interface FakePaybisBuyMethod extends PaybisBuyMethod {
  name: string
  displayName: string
}

/**
 * The eleven entries of Paybis's live buy-pairs reply for Edge's key, as
 * recorded on 2026-12-10 and again on 2026-12-14, with their method IDs and
 * display names. Each is trimmed to its Bitcoin pairs for those of EUR, PLN,
 * SEK and USD that it lists, or for SPEI to MXN, its one fiat. The card,
 * Apple Pay, Google Pay, PayPal and Revolut Pay entries list all four, and
 * SWIFT all but EUR.
 */
export const fakePaybisLiveBuyMethods: FakePaybisBuyMethod[] = [
  {
    name: 'method-id-apple-pay-credit-card',
    displayName: 'Apple Pay',
    pairs: btcPairs('EUR', 'PLN', 'SEK', 'USD')
  },
  {
    name: 'method-id-credit-card',
    displayName: 'Credit/Debit Card',
    pairs: btcPairs('EUR', 'PLN', 'SEK', 'USD')
  },
  {
    name: 'method-id-google-pay-credit-card',
    displayName: 'Google Pay',
    pairs: btcPairs('EUR', 'PLN', 'SEK', 'USD')
  },
  {
    name: 'method-id-manual-bank-transfer',
    displayName: 'SEPA Bank Transfer',
    pairs: btcPairs('EUR')
  },
  {
    name: 'method-id-trustly',
    displayName: 'Online Banking',
    pairs: btcPairs('USD')
  },
  {
    name: 'method-id_bridgerpay_paypal',
    displayName: 'PayPal',
    pairs: btcPairs('EUR', 'PLN', 'SEK', 'USD')
  },
  {
    name: 'method-id_bridgerpay_revolutpay',
    displayName: 'Revolut Pay',
    pairs: btcPairs('EUR', 'PLN', 'SEK', 'USD')
  },
  {
    name: 'method-id_bridgerpay_directa24_spei',
    displayName: 'SPEI Bank Transfer',
    pairs: btcPairs('MXN')
  },
  {
    name: 'method-id_apm_bridgerpay_skrill',
    displayName: 'Skrill',
    pairs: btcPairs('EUR', 'USD')
  },
  {
    name: 'method-id_bridgerpay_neteller',
    displayName: 'Neteller',
    pairs: btcPairs('EUR', 'USD')
  },
  {
    name: 'method-id-swift-bank-transfer',
    displayName: 'SWIFT Bank Transfer',
    pairs: btcPairs('PLN', 'SEK', 'USD')
  }
]

/**
 * One entry per Paybis method that Edge maps by display name, with a test
 * method ID and the display name and fiat Paybis documents for it. Klarna
 * is two methods, one per fiat.
 */
export const fakePaybisDisplayNameBuyMethods: FakePaybisBuyMethod[] = [
  { name: 'test-id-blik', displayName: 'BLIK', pairs: btcPairs('PLN') },
  {
    name: 'test-id-klarna-eur',
    displayName: 'Klarna (EUR)',
    pairs: btcPairs('EUR')
  },
  {
    name: 'test-id-klarna-sek',
    displayName: 'Klarna (SEK)',
    pairs: btcPairs('SEK')
  },
  { name: 'test-id-ideal', displayName: 'iDEAL', pairs: btcPairs('EUR') },
  { name: 'test-id-eps', displayName: 'EPS', pairs: btcPairs('EUR') },
  {
    name: 'test-id-multibanco',
    displayName: 'Multibanco',
    pairs: btcPairs('EUR')
  },
  { name: 'test-id-mbway', displayName: 'MB Way', pairs: btcPairs('EUR') },
  { name: 'test-id-swish', displayName: 'Swish', pairs: btcPairs('SEK') },
  { name: 'test-id-belfius', displayName: 'Belfius', pairs: btcPairs('EUR') },
  {
    name: 'test-id-bancontact',
    displayName: 'Bancontact',
    pairs: btcPairs('EUR')
  },
  {
    name: 'test-id-bancomatpay',
    displayName: 'Bancomat Pay',
    pairs: btcPairs('EUR')
  }
]

/** Pairs that buy Bitcoin with each of the fiats. */
function btcPairs(...fiats: string[]): FakePaybisBuyMethod['pairs'] {
  return fiats.map(from => ({
    from,
    to: [{ currencyCode: 'BTC' }]
  }))
}
