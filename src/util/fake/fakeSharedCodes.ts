import type { EdgeAccount, EdgeToken, EdgeTokenMap } from 'edge-core-js'

import type { CurrencyConfigMap } from '../utils'
import { makeFakeCurrencyConfig } from './fakeCurrencyConfig'

/** The plugins whose own coin has each code, in the plugin packages' order. */
export const SHARED_CODES: Record<string, string[]> = {
  ETH: [
    'abstract',
    'arbitrum',
    'base',
    'bobevm',
    'ethereum',
    'holesky',
    'optimism',
    'robinhood',
    'sepolia',
    'zksync'
  ],
  POL: ['amoy', 'polygon'],
  BNB: ['binancesmartchain', 'opbnb', 'binance'],
  BTC: ['botanix', 'bitcoin'],
  FIL: ['filecoinfevm', 'filecoin'],
  RUNE: ['thorchainrune', 'thorchainrunestagenet']
}

export const FAKE_USDC: EdgeToken = {
  currencyCode: 'USDC',
  displayName: 'USD Coin',
  denominations: [{ multiplier: '1000000', name: 'USDC' }],
  networkLocation: {}
}

/** One config per plugin in `codes`, with any `tokens` keyed by plugin id. */
export function makeSharedCodeConfigs(
  codes: Record<string, string[]> = SHARED_CODES,
  tokens: Record<string, EdgeTokenMap> = {}
): CurrencyConfigMap {
  const out: CurrencyConfigMap = {}
  for (const currencyCode of Object.keys(codes)) {
    for (const pluginId of codes[currencyCode]) {
      out[pluginId] = makeFakeCurrencyConfig(
        { pluginId, currencyCode },
        tokens[pluginId]
      )
    }
  }
  return out
}

/** An account with one wallet per config, whose id is its plugin's. */
export function makeFakeWalletAccount(
  currencyConfig: CurrencyConfigMap
): EdgeAccount {
  const currencyWallets: Record<string, unknown> = {}
  for (const pluginId of Object.keys(currencyConfig)) {
    const chain = currencyConfig[pluginId]
    currencyWallets[pluginId] = {
      id: pluginId,
      currencyConfig: chain,
      currencyInfo: chain.currencyInfo,
      getReceiveAddress: async () => ({ publicAddress: `${pluginId}-address` })
    }
  }
  const account: unknown = {
    username: 'tester',
    currencyConfig,
    currencyWallets
  }
  return account as EdgeAccount
}
