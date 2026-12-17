import type { FixedRates } from '../core/control'

/**
 * The stack's fixed USD prices the wallet list's rows draw on `hello`: one
 * bitcoin is $10,000 (as is every other crypto asset) and one ether $2,500.
 * Every fiat is 1:1 with USD.
 */
export const WALLET_PRICES: FixedRates = {
  default: 10000,
  overrides: [{ rate: 2500, pluginId: 'ethereum', tokenId: null }]
}
