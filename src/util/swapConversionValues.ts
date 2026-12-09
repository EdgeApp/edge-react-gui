import type { EdgeSwapQuote } from 'edge-core-js'

import { CryptoAmount } from './CryptoAmount'
import { getSwapErrorCategory } from './swapErrorCategory'
import type { SwapConversionValues, SwapMode, TrackingValues } from './tracking'

/** What a redacted recipient reads as in a logged error message. */
const REDACTED_RECIPIENT = '[recipient]'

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

/**
 * Builds the values `Exchange_Shift_Start` logs, and the attempt fields
 * `Exchange_Shift_Failed` repeats, for the quote the user is approving.
 */
export const makeSwapAttemptValues = (
  quote: EdgeSwapQuote,
  swapMode: SwapMode
): TrackingValues => {
  const { pluginId, request } = quote
  const { fromWallet, fromTokenId, toWallet, toTokenId } = request
  return {
    swapProviderId: pluginId,
    sourcePluginId: fromWallet.currencyInfo.pluginId,
    sourceTokenId: fromTokenId,
    destPluginId: toWallet.currencyInfo.pluginId,
    destTokenId: toTokenId,
    swapMode
  }
}

/**
 * Builds the values `Exchange_Shift_Failed` logs when approving a quote
 * throws. Every recipient string (an address, FIO handle, alias or resolved
 * name) is cut from the error message, since a provider can echo the payout
 * address back in its error.
 */
export const makeSwapFailedValues = (
  quote: EdgeSwapQuote,
  swapMode: SwapMode,
  error: unknown,
  recipients: string[] = []
): TrackingValues => ({
  ...makeSwapAttemptValues(quote, swapMode),
  error: redactRecipients(String(error), recipients),
  errorCategory: getSwapErrorCategory(error, isQuoteExpired(quote))
})

/** Whether the quote's expiration date has passed. */
export const isQuoteExpired = (quote: EdgeSwapQuote): boolean =>
  quote.expirationDate != null && quote.expirationDate.valueOf() <= Date.now()

/**
 * Replaces each recipient string in the text, ignoring case, since EVM
 * addresses and FIO handles can come back in a different case. Longer strings
 * go first, so a name that contains an address is cut whole.
 */
const redactRecipients = (text: string, recipients: string[]): string =>
  recipients
    .filter(recipient => recipient !== '')
    .sort((a, b) => b.length - a.length)
    .reduce(
      (redacted, recipient) =>
        redacted.replace(
          new RegExp(recipient.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'),
          REDACTED_RECIPIENT
        ),
      text
    )
