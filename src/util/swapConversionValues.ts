import type { EdgeSwapQuote } from 'edge-core-js'

import { CryptoAmount } from './CryptoAmount'
import type { SwapConversionValues, SwapMode } from './tracking'

/**
 * The mode of an order placed from the Send scene. A private order that pays
 * out the asset it spends is a Stealth Send, the same split the transaction
 * list makes between Stealth Send and Stealth Swap & Send.
 */
export const getSendSwapMode = (
  request: EdgeSwapQuote['request']
): SwapMode => {
  if (request.privacy !== 'required') return 'swapSend'
  const sameAsset =
    request.fromWallet.currencyInfo.pluginId ===
      request.toWallet.currencyInfo.pluginId &&
    request.fromTokenId === request.toTokenId
  return sameAsset ? 'stealthSend' : 'stealthSwapSend'
}

/**
 * Builds the conversion values a successful swap logs, from the quote the
 * user approved, the order id the provider returned, and the flow that
 * placed the order.
 */
export const makeSwapConversionValues = (
  quote: EdgeSwapQuote,
  orderId: string | undefined,
  swapMode: SwapMode
): SwapConversionValues => {
  const { fromNativeAmount, toNativeAmount, pluginId, request } = quote
  const { fromWallet, fromTokenId, toWallet, toTokenId } = request
  return {
    conversionType: 'swap',
    destAmount: new CryptoAmount({
      nativeAmount: toNativeAmount,
      tokenId: toTokenId,
      currencyConfig: toWallet.currencyConfig
    }),
    sourceAmount: new CryptoAmount({
      nativeAmount: fromNativeAmount,
      tokenId: fromTokenId,
      currencyConfig: fromWallet.currencyConfig
    }),
    isBuiltInAsset:
      (toTokenId == null ||
        toWallet.currencyConfig.builtinTokens[toTokenId] != null) &&
      (fromTokenId == null ||
        fromWallet.currencyConfig.builtinTokens[fromTokenId] != null),
    orderId,
    swapProviderId: pluginId,
    swapMode
  }
}

/** Why a swap's dollar values are not logged. */
export type SwapDollarValueProblem = 'token' | 'ratio'

/** The most one side of a swap can be worth, in dollars, over the other. */
const MAX_SWAP_DOLLAR_RATIO = 10

/**
 * Whether a swap's dollar values are too doubtful to log. A user-added token
 * can carry a wrong rate or wrong decimals, and two sides more than 10x apart
 * mean one side's rate is wrong. A side worth $0 has no rate, so it is not a
 * mismatch on its own.
 */
export const getSwapDollarValueProblem = (
  sourceDollarValue: number,
  destDollarValue: number,
  isBuiltInAsset: boolean
): SwapDollarValueProblem | undefined => {
  if (!isBuiltInAsset) return 'token'
  if (sourceDollarValue <= 0 || destDollarValue <= 0) return undefined
  const ratio =
    Math.max(sourceDollarValue, destDollarValue) /
    Math.min(sourceDollarValue, destDollarValue)
  return ratio > MAX_SWAP_DOLLAR_RATIO ? 'ratio' : undefined
}
