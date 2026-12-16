import type { PaybisSellMethod } from '../../plugins/ramps/paybis/paybisRampTypes'

/**
 * A payout method of Paybis's sell-pairs reply
 * (`v2/public/currency/pairs/sell-crypto`), with the method ID (`name`) and
 * the display name that every method here carries.
 */
export interface FakePaybisSellMethod extends PaybisSellMethod {
  name: string
  displayName: string
}

/**
 * The six entries of Paybis's live sell-pairs reply for Edge's key, as
 * recorded on 2026-12-14, with their method IDs and display names. Each is
 * trimmed to its Bitcoin pair, and SWIFT to CAD, EUR, PLN and USD of the
 * sixteen fiats it lists. Every recorded entry sells the same fifteen
 * cryptos.
 */
export const fakePaybisLiveSellMethods: FakePaybisSellMethod[] = [
  {
    name: 'method-id-bank-transfer-out',
    displayName: 'SEPA Bank Transfer',
    pairs: btcPayouts('EUR')
  },
  {
    name: 'method-id-mass-pay-credit-card-out',
    displayName: 'Credit/Debit Card',
    pairs: btcPayouts('USD')
  },
  {
    name: 'method-id-swift-bank-transfer-out',
    displayName: 'SWIFT Bank Transfer',
    pairs: btcPayouts('CAD', 'EUR', 'PLN', 'USD')
  },
  {
    name: 'method-id_bridgerpay_directa24_mexico_payout',
    displayName: 'SPEI Bank Transfer',
    pairs: btcPayouts('MXN')
  },
  {
    name: 'method-id_bridgerpay_sell_neteller',
    displayName: 'Neteller',
    pairs: btcPayouts('EUR', 'USD')
  },
  {
    name: 'method-id_bridgerpay_sell_skrill',
    displayName: 'Skrill',
    pairs: btcPayouts('EUR', 'USD')
  }
]

/** A pair that sells Bitcoin for each of the fiats. */
function btcPayouts(...fiats: string[]): FakePaybisSellMethod['pairs'] {
  return [{ fromAssetId: 'BTC', to: fiats }]
}
