import type { RedisClient } from './redis.ts'

/**
 * A stack's coinrank: the ranked markets the rates server answers
 * `/v2/coinrank`, `/v2/coinrankList` and `/v2/coinrankAsset` from. The
 * rates server reads them from Redis, where its coinrank engine would put
 * them; a stack runs no engines, so the control server writes them instead.
 *
 * Prices are USD, as the engine stores them. The rates server answers any
 * other fiat by converting the USD list with its own exchange rate, which on
 * a stack comes from the fixed rates.
 */
export interface Coinrank {
  markets: CoinrankMarket[]
}

/** One market, as the rates server stores it (its `RankedCoinrankMarket`). */
export interface CoinrankMarket {
  assetId: string
  currencyCode: string
  currencyName: string
  imageUrl: string
  rank: number
  price: number
  marketCap: number
  volume24h: number
  percentChange: {
    hours1: number
    hours24: number
    days7: number
    days30: number
    year1: number
  }
  high24h: number
  low24h: number
  priceChange24h: number
  priceChangePercent24h?: number
  marketCapChange24h: number
  marketCapChangePercent24h?: number
  circulatingSupply: number
  totalSupply: number
  maxSupply: number
  allTimeHigh: number
  allTimeHighDate?: string
  allTimeLow: number
  allTimeLowDate?: string
}

/**
 * A coinrank as a fixture or a test writes it: each market names its asset,
 * rank and USD price, and may leave every other number out (0).
 */
export interface CoinrankInput {
  markets: Array<
    Pick<
      CoinrankMarket,
      'assetId' | 'currencyCode' | 'currencyName' | 'rank' | 'price'
    > &
      Partial<Omit<CoinrankMarket, 'percentChange'>> & {
        percentChange?: Partial<CoinrankMarket['percentChange']>
      }
  >
}

/** The Redis key the rates server reads USD markets from. */
export const COINRANK_KEY = 'coinrank_iso:USD'
/** Every coinrank key, the USD one and the other fiats' cached conversions. */
export const COINRANK_PATTERN = 'coinrank_*'

/** The numbers a market may leave out; each defaults to 0. */
const NUMBERS = [
  'marketCap',
  'volume24h',
  'high24h',
  'low24h',
  'priceChange24h',
  'marketCapChange24h',
  'circulatingSupply',
  'totalSupply',
  'maxSupply',
  'allTimeHigh',
  'allTimeLow'
] as const
const OPTIONAL_NUMBERS = [
  'priceChangePercent24h',
  'marketCapChangePercent24h'
] as const
const OPTIONAL_DATES = ['allTimeHighDate', 'allTimeLowDate'] as const
const PERIODS = ['hours1', 'hours24', 'days7', 'days30', 'year1'] as const

function isNumber(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isFinite(raw)
}

function asText(raw: unknown, at: string, empty = false): string {
  if (typeof raw !== 'string' || (!empty && raw === '')) {
    throw new TypeError(`${at} must be a${empty ? '' : ' non-empty'} string`)
  }
  return raw
}

function asNumber(raw: unknown, at: string): number {
  if (raw == null) return 0
  if (!isNumber(raw)) throw new TypeError(`${at} must be a finite number`)
  return raw
}

/**
 * Checks a coinrank and answers it with every field the rates server
 * converts filled in, or throws a TypeError naming the first field that is
 * wrong. Ranks are whole numbers from 1, each used once; the markets are
 * answered in rank order.
 */
export function asCoinrank(raw: unknown, name = 'coinrank'): Coinrank {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError(`${name} must be an object`)
  }
  const list = (raw as Record<string, unknown>).markets
  if (!Array.isArray(list)) {
    throw new TypeError(`${name}.markets must be an array`)
  }
  const ranks = new Set<number>()
  const markets = list.map((item: unknown, i): CoinrankMarket => {
    const at = `${name}.markets[${i}]`
    if (item == null || typeof item !== 'object' || Array.isArray(item)) {
      throw new TypeError(`${at} must be an object`)
    }
    const row = item as Record<string, unknown>
    const { rank, price } = row
    if (!Number.isInteger(rank) || (rank as number) < 1) {
      throw new TypeError(`${at}.rank must be a whole number from 1`)
    }
    if (ranks.has(rank as number)) {
      throw new TypeError(`${at}.rank ${String(rank)} is used twice`)
    }
    ranks.add(rank as number)
    if (!isNumber(price) || price < 0) {
      throw new TypeError(`${at}.price must be a finite number, 0 or more`)
    }
    const percent = row.percentChange ?? {}
    if (typeof percent !== 'object' || Array.isArray(percent)) {
      throw new TypeError(`${at}.percentChange must be an object`)
    }
    const market: CoinrankMarket = {
      assetId: asText(row.assetId, `${at}.assetId`),
      currencyCode: asText(row.currencyCode, `${at}.currencyCode`),
      currencyName: asText(row.currencyName, `${at}.currencyName`),
      imageUrl:
        row.imageUrl == null
          ? ''
          : asText(row.imageUrl, `${at}.imageUrl`, true),
      rank: rank as number,
      price,
      percentChange: {
        hours1: 0,
        hours24: 0,
        days7: 0,
        days30: 0,
        year1: 0
      },
      marketCap: 0,
      volume24h: 0,
      high24h: 0,
      low24h: 0,
      priceChange24h: 0,
      marketCapChange24h: 0,
      circulatingSupply: 0,
      totalSupply: 0,
      maxSupply: 0,
      allTimeHigh: 0,
      allTimeLow: 0
    }
    for (const period of PERIODS) {
      market.percentChange[period] = asNumber(
        (percent as Record<string, unknown>)[period],
        `${at}.percentChange.${period}`
      )
    }
    for (const key of NUMBERS) market[key] = asNumber(row[key], `${at}.${key}`)
    for (const key of OPTIONAL_NUMBERS) {
      if (row[key] != null) market[key] = asNumber(row[key], `${at}.${key}`)
    }
    for (const key of OPTIONAL_DATES) {
      if (row[key] != null) market[key] = asText(row[key], `${at}.${key}`)
    }
    return market
  })
  markets.sort((a, b) => a.rank - b.rank)
  return { markets }
}

/**
 * Writes a coinrank as the rates server's USD record, stamped `now`, and
 * deletes the other fiats' cached conversions so the next request converts
 * the new list. Answers how many cached conversions were deleted.
 */
export async function writeCoinrank(
  redis: RedisClient,
  coinrank: Coinrank,
  now: Date
): Promise<number> {
  await redis.set(
    COINRANK_KEY,
    JSON.stringify({ lastUpdate: now.toISOString(), markets: coinrank.markets })
  )
  const stale = (await redis.scan(COINRANK_PATTERN)).filter(
    key => key !== COINRANK_KEY
  )
  return await redis.del(stale)
}
