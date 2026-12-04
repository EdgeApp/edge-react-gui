import type { EdgeCurrencyWallet, EdgeTokenId } from 'edge-core-js'

import type { GuiExchangeRates } from '../actions/ExchangeRateActions'
import { CryptoAmount } from './CryptoAmount'

export interface SwapSourceAsset {
  wallet: EdgeCurrencyWallet
  tokenId: EdgeTokenId
}

/**
 * Picks the enabled asset with the highest USD value across all wallets, to
 * default the swap-from side when swapping into the `exclude` asset.
 */
export const getSwapSourceAsset = (
  currencyWallets: Record<string, EdgeCurrencyWallet>,
  exchangeRates: GuiExchangeRates,
  exclude: { walletId: string; tokenId: EdgeTokenId }
): SwapSourceAsset | undefined => {
  let largestDollarValue: number | undefined
  let source: SwapSourceAsset | undefined
  for (const wallet of Object.values(currencyWallets)) {
    // The core keeps reporting balances for disabled tokens, so only rank
    // the native balance and the tokens the user has enabled:
    for (const tokenId of [null, ...wallet.enabledTokenIds]) {
      if (tokenId === exclude.tokenId && wallet.id === exclude.walletId) {
        continue
      }
      // CryptoAmount needs the token's denomination:
      if (tokenId != null && wallet.currencyConfig.allTokens[tokenId] == null) {
        continue
      }

      const dollarValue = new CryptoAmount({
        currencyConfig: wallet.currencyConfig,
        tokenId,
        nativeAmount: wallet.balanceMap.get(tokenId) ?? '0'
      }).fiatValue(exchangeRates, 'iso:USD')

      if (largestDollarValue == null || dollarValue > largestDollarValue) {
        source = { wallet, tokenId }
        largestDollarValue = dollarValue
      }
    }
  }
  return source
}
