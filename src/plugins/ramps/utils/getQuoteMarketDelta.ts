import { toPercentString } from '../../../locales/intl'

/** Half of the smallest displayed step (0.1%), as a ratio. */
const AT_MARKET_THRESHOLD = 0.0005

export interface QuoteMarketDelta {
  /** Where the provider's quote sits relative to the market price. */
  direction: 'above' | 'below' | 'at'
  /** Absolute difference, formatted as a percent (for example "1.2%"). */
  percentText: string
}

/**
 * Compares a provider's effective quote rate (fiat per crypto) to the
 * independent market rate. Returns undefined when either rate is unknown, so
 * callers hide the comparison rather than show a made-up number.
 */
export const getQuoteMarketDelta = (
  quoteRate: number,
  marketRate: number
): QuoteMarketDelta | undefined => {
  if (!isFinite(quoteRate) || !isFinite(marketRate)) return undefined
  if (quoteRate <= 0 || marketRate <= 0) return undefined

  const ratio = (quoteRate - marketRate) / marketRate

  // Anything that rounds to 0.0% at the displayed precision reads as at market:
  if (Math.abs(ratio) < AT_MARKET_THRESHOLD) {
    return { direction: 'at', percentText: toPercentString(0) }
  }
  return {
    direction: ratio > 0 ? 'above' : 'below',
    percentText: toPercentString(Math.abs(ratio))
  }
}
