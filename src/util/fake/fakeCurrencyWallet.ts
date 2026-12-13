import type {
  EdgeCurrencyInfo,
  EdgeCurrencyWallet,
  EdgeTokenMap
} from 'edge-core-js'

import { makeFakeCurrencyConfig } from './fakeCurrencyConfig'

export interface FakeCurrencyWalletOpts {
  id?: string
  name?: string
  currencyInfo?: Partial<EdgeCurrencyInfo>
  tokens?: EdgeTokenMap
}

/**
 * A currency wallet with what a wallet row reads: its id and name, the
 * config's currency info and tokens, an empty balance map and watchers that
 * never fire. Anything else a test needs, it adds to the result.
 */
export function makeFakeCurrencyWallet(
  opts: FakeCurrencyWalletOpts = {}
): EdgeCurrencyWallet {
  const { id = 'wallet-1', name = 'My Wallet', currencyInfo, tokens } = opts
  const currencyConfig = makeFakeCurrencyConfig(currencyInfo ?? {}, tokens)
  const wallet: Partial<EdgeCurrencyWallet> = {
    id,
    name,
    currencyConfig,
    currencyInfo: currencyConfig.currencyInfo,
    balanceMap: new Map(),
    watch: () => () => {}
  }
  return wallet as EdgeCurrencyWallet
}
