import { describe, expect, it } from '@jest/globals'
import type { EdgeAccount, EdgeCurrencyWallet } from 'edge-core-js'

import type { RootState } from '../../reducers/RootReducer'
import { getTotalFiatAmountFromExchangeRates } from '../../util/utils'

const ETHER = '1000000000000000000'
const USDS = 'usds'
const DAI = 'dai'
const UNKNOWN = 'unknown'

/**
 * An ETH wallet holding 1 ETH, 100 USDS and 50 DAI, plus a balance for a
 * token the wallet has no metadata for. The core keeps reporting balances
 * for tokens the user has disabled, so every balance stays in the map.
 */
const makeWallet = (enabledTokenIds: string[]): EdgeCurrencyWallet =>
  ({
    id: 'wallet-1',
    currencyInfo: {
      pluginId: 'ethereum',
      currencyCode: 'ETH',
      denominations: [{ name: 'ETH', multiplier: ETHER }]
    },
    currencyConfig: {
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
      [USDS, `100${ETHER.slice(1)}`],
      [DAI, `50${ETHER.slice(1)}`],
      [UNKNOWN, `7${ETHER.slice(1)}`]
    ])
  } as unknown as EdgeCurrencyWallet)

/**
 * Every asset has a rate, including the disabled ones, as the rates cache
 * keeps pairs for a month after the last request.
 */
const makeState = (enabledTokenIds: string[]): RootState =>
  ({
    core: {
      account: {
        currencyWallets: { 'wallet-1': makeWallet(enabledTokenIds) }
      } as unknown as EdgeAccount
    },
    exchangeRates: {
      crypto: {
        ethereum: {
          '': { 'iso:USD': { current: 2000 } },
          [USDS]: { 'iso:USD': { current: 1 } },
          [DAI]: { 'iso:USD': { current: 1 } },
          [UNKNOWN]: { 'iso:USD': { current: 1 } }
        }
      },
      fiat: {}
    }
  } as unknown as RootState)

const getTotal = (enabledTokenIds: string[]): number =>
  Number(
    getTotalFiatAmountFromExchangeRates(makeState(enabledTokenIds), 'iso:USD')
  )

describe('getTotalFiatAmountFromExchangeRates', () => {
  it('counts the native balance with no tokens enabled', () => {
    expect(getTotal([])).toBe(2000)
  })

  it('counts every enabled token', () => {
    expect(getTotal([USDS, DAI])).toBe(2150)
  })

  it('skips a disabled token that still has a balance and a rate', () => {
    expect(getTotal([DAI])).toBe(2050)
  })

  it('adds nothing for an enabled token with no balance', () => {
    expect(getTotal([USDS, 'empty'])).toBe(2100)
  })

  it('adds nothing for an enabled token with no metadata', () => {
    expect(getTotal([USDS, UNKNOWN])).toBe(2100)
  })
})
