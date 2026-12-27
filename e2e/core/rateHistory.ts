import type { CouchDoc } from '../stack/couch'

/**
 * Stored rate history for a stack's rates server. In fixed-rates mode it
 * answers every rate older than a minute from the `rates_data` rows, one
 * per five minutes, each value falling back to the fixed rates on its own.
 * A test turns entries into rows with `rateHistoryDocs`, writes them with
 * `control.putDocs(RATES_DATA, docs)` and removes them by id afterwards, so
 * yesterday's price (the wallet list's 24-hour change, a transaction's
 * historical value) differs from today's.
 */
export interface RateHistoryEntry {
  /** The first five-minute slot, as an ISO date; floored to its slot. */
  from: string
  /** The last slot, inclusive; leave it out for `from` alone. */
  to?: string
  /** USD per one unit, keyed as the rows key them: `bitcoin`, `ethereum_<tokenId>`. */
  crypto?: Record<string, number>
  /** USD per one unit of the fiat, keyed by bare code: `EUR`. */
  fiat?: Record<string, number>
}

export const RATES_DATA = 'rates_data'
/** One week of five-minute slots. */
export const MAX_HISTORY_SLOTS = 2016

const FIVE_MINUTES = 5 * 60 * 1000

const isPositiveNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

function asDate(raw: unknown, field: string): number {
  const time = typeof raw === 'string' ? Date.parse(raw) : NaN
  if (Number.isNaN(time)) throw new Error(`${field} must be an ISO date`)
  return Math.floor(time / FIVE_MINUTES) * FIVE_MINUTES
}

function asRates(
  raw: unknown,
  field: string,
  key: RegExp
): Record<string, number> {
  if (raw == null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${field} must be an object`)
  }
  const out: Record<string, number> = {}
  for (const [name, value] of Object.entries(raw)) {
    if (!key.test(name)) throw new Error(`${field}.${name} is not a valid key`)
    if (!isPositiveNumber(value)) {
      throw new Error(`${field}.${name} must be a finite positive number`)
    }
    out[name] = value
  }
  return out
}

/**
 * Checks a history and expands it into `rates_data` rows, one per slot,
 * keyed by the slot's ISO date, as the rates server stores them. A later
 * entry's values win in a slot two entries share.
 */
export function rateHistoryDocs(raw: RateHistoryEntry[]): CouchDoc[] {
  if (!Array.isArray(raw)) throw new Error('history must be an array')
  const slots = new Map<
    number,
    { crypto: Record<string, number>; fiat: Record<string, number> }
  >()
  raw.forEach((entry: unknown, i: number) => {
    const field = `history[${i}]`
    if (entry == null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`${field} must be an object`)
    }
    const row = entry as Record<string, unknown>
    const from = asDate(row.from, `${field}.from`)
    const to = row.to == null ? from : asDate(row.to, `${field}.to`)
    if (to < from) throw new Error(`${field}.to is before its from`)
    const crypto = asRates(row.crypto, `${field}.crypto`, /^[a-z0-9]+(_.+)?$/)
    const fiat = asRates(row.fiat, `${field}.fiat`, /^[A-Z]{3}$/)
    if (Object.keys(crypto).length + Object.keys(fiat).length === 0) {
      throw new Error(`${field} names no rate`)
    }
    for (let time = from; time <= to; time += FIVE_MINUTES) {
      const slot = slots.get(time) ?? { crypto: {}, fiat: {} }
      Object.assign(slot.crypto, crypto)
      Object.assign(slot.fiat, fiat)
      slots.set(time, slot)
      if (slots.size > MAX_HISTORY_SLOTS) {
        throw new Error(
          `history spans more than ${MAX_HISTORY_SLOTS} five-minute slots`
        )
      }
    }
  })

  const usd = (rates: Record<string, number>): Record<string, object> =>
    Object.fromEntries(
      Object.entries(rates).map(([name, value]) => [name, { USD: value }])
    )
  return Array.from(slots.entries())
    .sort(([a], [b]) => a - b)
    .map(([time, slot]) => ({
      _id: new Date(time).toISOString(),
      crypto: usd(slot.crypto),
      fiat: usd(slot.fiat)
    }))
}
