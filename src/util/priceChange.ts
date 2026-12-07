import { toPercentString } from '../locales/intl'

export type PriceChangeDirection = 'up' | 'down' | 'flat'

export interface PriceChangeDisplay {
  direction: PriceChangeDirection
  /** Signed percent text, such as "+4.32%", "-0.5%" or "<0.01%" */
  text: string
}

/** Smallest change that still rounds to a visible 0.01% */
const MIN_VISIBLE_RATIO = 0.0001

/**
 * Returns the fractional price change from the first to the last price in a
 * time-ordered series, or undefined when the series cannot produce one.
 */
export const getPriceChangeRatio = (
  prices: ReadonlyArray<{ y: number }>
): number | undefined => {
  if (prices.length < 2) return
  const startPrice = prices[0].y
  const endPrice = prices[prices.length - 1].y
  if (!Number.isFinite(startPrice) || !Number.isFinite(endPrice)) return
  if (startPrice <= 0) return
  return (endPrice - startPrice) / startPrice
}

/**
 * Formats a fractional price change as a signed percent with up to two
 * decimals. A change too small to show at that precision reads "<0.01%".
 */
export const formatPriceChange = (ratio: number): PriceChangeDisplay => {
  const direction: PriceChangeDirection =
    ratio > 0 ? 'up' : ratio < 0 ? 'down' : 'flat'
  const percentOpts = { maxPrecision: 2, intlOpts: { noGrouping: true } }

  if (direction !== 'flat' && Math.abs(ratio) < MIN_VISIBLE_RATIO) {
    return {
      direction,
      text: `<${toPercentString(MIN_VISIBLE_RATIO, percentOpts)}`
    }
  }

  const percentText = toPercentString(ratio, percentOpts)
  return {
    direction,
    text: direction === 'up' ? `+${percentText}` : percentText
  }
}
