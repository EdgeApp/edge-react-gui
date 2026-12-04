import { describe, expect, it } from '@jest/globals'
import type { EdgeCurrencyWallet, EdgeTokenId } from 'edge-core-js'

import type { GuiExchangeRates } from '../../actions/ExchangeRateActions'
import { getSwapSourceAsset } from '../../util/getSwapSourceAsset'

const ETHER = '1000000000000000000'
const USDS = 'usds'
const DAI = 'dai'
const UNKNOWN = 'unknown'

const currencyInfo = {
  pluginId: 'ethereum',
  currencyCode: 'ETH',
  denominations: [{ name: 'ETH', multiplier: ETHER }]
}

/**
 * An ETH wallet holding 1 ETH ($2000), 5000 USDS ($5000), 100 DAI ($100)
 * and a balance of a token the wallet has no metadata for. The core keeps
 * reporting balances for disabled tokens, so every balance stays in the map.
 */
const makeWallet = (enabledTokenIds: string[]): EdgeCurrencyWallet =>
  ({
    id: 'wallet-1',
    currencyInfo,
    currencyConfig: {
      currencyInfo,
      allTokens: {
        [USDS]: {
          currencyCode: 'USDS',
          denominations: [{ name: 'USDS', multiplier: ETHER }]
        },
        [DAI]: {
          currencyCode: 'DAI',
          denominations: [{ name: 'DAI', multiplier: ETHER }]
        }
      }
    },
    enabledTokenIds,
    balanceMap: new Map<string | null, string>([
      [null, ETHER],
      [USDS, `5000${ETHER.slice(1)}`],
      [DAI, `100${ETHER.slice(1)}`],
      [UNKNOWN, `9000000${ETHER.slice(1)}`]
    ])
  } as unknown as EdgeCurrencyWallet)

const exchangeRates = {
  crypto: {
    ethereum: {
      '': { 'iso:USD': { current: 2000 } },
      [USDS]: { 'iso:USD': { current: 1 } },
      [DAI]: { 'iso:USD': { current: 1 } },
      [UNKNOWN]: { 'iso:USD': { current: 1 } }
    }
  },
  fiat: {}
} as unknown as GuiExchangeRates

const pick = (
  enabledTokenIds: string[],
  exclude: { walletId: string; tokenId: EdgeTokenId } = {
    walletId: 'other-wallet',
    tokenId: null
  }
): EdgeTokenId | undefined => {
  const wallet = makeWallet(enabledTokenIds)
  return getSwapSourceAsset({ [wallet.id]: wallet }, exchangeRates, exclude)
    ?.tokenId
}

describe('getSwapSourceAsset', () => {
  it('picks the enabled asset with the highest value', () => {
    expect(pick([USDS, DAI])).toBe(USDS)
  })

  it('skips a disabled token, even with the highest value', () => {
    expect(pick([DAI])).toBe(null)
  })

  it('skips an enabled token with no metadata', () => {
    expect(pick([DAI, UNKNOWN])).toBe(null)
  })

  it('skips the asset being swapped into', () => {
    expect(pick([USDS, DAI], { walletId: 'wallet-1', tokenId: USDS })).toBe(
      null
    )
  })
})
