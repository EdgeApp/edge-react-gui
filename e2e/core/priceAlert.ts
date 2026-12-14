import type { RateHistoryEntry } from './rateHistory'

/**
 * Setting off a price alert on a stack. The push server's price-change
 * daemon compares the price now with the price an hour and a day earlier,
 * read from the rates server for those dates (rounded down to five
 * minutes). A fixed-mode rates server answers a past date with no stored
 * row from the current fixed rate, so a scenario stores the asset's earlier
 * price first, then moves the fixed rate past the alert's threshold.
 */

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

/**
 * The asset's price as stored rows around an hour and a day before `now`
 * (ms). Each window is wide enough for the daemon's lookups across a slow
 * run, and ends well before `now`, so the price now still comes from the
 * fixed rate.
 */
export function priceAlertHistory(
  now: number,
  pluginId: string,
  price: number
): RateHistoryEntry[] {
  const window = (back: number): RateHistoryEntry => ({
    from: new Date(now - back - 2 * HOUR).toISOString(),
    to: new Date(now - back + 30 * MINUTE).toISOString(),
    crypto: { [pluginId]: price }
  })
  return [window(HOUR), window(24 * HOUR)]
}

/**
 * The price that crosses an hourly threshold (percent) from `price`: twice
 * the threshold up, so rounding never keeps it under.
 */
export function priceAlertRate(price: number, hourlyChange: number): number {
  if (!(hourlyChange > 0)) {
    throw new Error(
      `the alert's hourlyChange must be positive, not ${hourlyChange}`
    )
  }
  return Math.round(price * (1 + (2 * hourlyChange) / 100))
}
