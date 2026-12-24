/**
 * @jest-environment node
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from '@jest/globals'

import {
  asCoinrank,
  COINRANK_KEY,
  COINRANK_PATTERN,
  writeCoinrank
} from './coinrank'
import type { RedisClient } from './redis'

const btc = {
  assetId: 'bitcoin',
  currencyCode: 'BTC',
  currencyName: 'Bitcoin',
  rank: 1,
  price: 10000
}

/** A Redis of plain keys, with SCAN's glob reduced to a prefix. */
function fakeRedis(keys: Record<string, string> = {}): RedisClient & {
  keys: Record<string, string>
} {
  return {
    keys,
    set: async (key, value) => {
      keys[key] = value
    },
    del: async list => {
      let count = 0
      for (const key of list) {
        if (key in keys) count++
        Reflect.deleteProperty(keys, key)
      }
      return count
    },
    scan: async pattern =>
      Object.keys(keys)
        .filter(key => key.startsWith(pattern.replace(/\*$/, '')))
        .sort()
  }
}

describe('asCoinrank', () => {
  it('fills every number the rates server converts, and sorts by rank', () => {
    const { markets } = asCoinrank({
      markets: [
        {
          assetId: 'ethereum',
          currencyCode: 'ETH',
          currencyName: 'Ethereum',
          rank: 2,
          price: 2500,
          marketCap: 300,
          percentChange: { hours24: 1.5 },
          priceChangePercent24h: -2,
          allTimeHighDate: '2026-01-01T00:00:00Z'
        },
        btc
      ]
    })
    expect(markets.map(m => m.rank)).toEqual([1, 2])
    expect(markets[0]).toEqual({
      ...btc,
      imageUrl: '',
      percentChange: { hours1: 0, hours24: 0, days7: 0, days30: 0, year1: 0 },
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
    })
    expect(markets[1]).toMatchObject({
      marketCap: 300,
      percentChange: { hours1: 0, hours24: 1.5 },
      priceChangePercent24h: -2,
      allTimeHighDate: '2026-01-01T00:00:00Z'
    })
    expect(asCoinrank({ markets: [] })).toEqual({ markets: [] })
  })

  it('names the first field that is wrong', () => {
    const bad = (raw: unknown): string => {
      try {
        asCoinrank(raw)
        return 'passed'
      } catch (error: unknown) {
        return (error as Error).message
      }
    }
    expect(bad(null)).toBe('coinrank must be an object')
    expect(bad([])).toBe('coinrank must be an object')
    expect(bad({})).toBe('coinrank.markets must be an array')
    expect(bad({ markets: [7] })).toBe('coinrank.markets[0] must be an object')
    expect(bad({ markets: [{ ...btc, rank: 0 }] })).toBe(
      'coinrank.markets[0].rank must be a whole number from 1'
    )
    expect(bad({ markets: [{ ...btc, rank: 1.5 }] })).toBe(
      'coinrank.markets[0].rank must be a whole number from 1'
    )
    expect(bad({ markets: [btc, btc] })).toBe(
      'coinrank.markets[1].rank 1 is used twice'
    )
    expect(bad({ markets: [{ ...btc, price: -1 }] })).toBe(
      'coinrank.markets[0].price must be a finite number, 0 or more'
    )
    expect(bad({ markets: [{ ...btc, assetId: '' }] })).toBe(
      'coinrank.markets[0].assetId must be a non-empty string'
    )
    expect(bad({ markets: [{ ...btc, imageUrl: 3 }] })).toBe(
      'coinrank.markets[0].imageUrl must be a string'
    )
    expect(bad({ markets: [{ ...btc, percentChange: [] }] })).toBe(
      'coinrank.markets[0].percentChange must be an object'
    )
    expect(bad({ markets: [{ ...btc, percentChange: { days7: 'x' } }] })).toBe(
      'coinrank.markets[0].percentChange.days7 must be a finite number'
    )
    expect(bad({ markets: [{ ...btc, volume24h: Infinity }] })).toBe(
      'coinrank.markets[0].volume24h must be a finite number'
    )
    expect(bad({ markets: [{ ...btc, allTimeLowDate: 5 }] })).toBe(
      'coinrank.markets[0].allTimeLowDate must be a non-empty string'
    )
  })
})

describe('writeCoinrank', () => {
  it("writes the USD record stamped now, and deletes the other fiats' conversions", async () => {
    const redis = fakeRedis({
      [COINRANK_KEY]: 'old',
      'coinrank_iso:EUR': 'old',
      'coinrank_iso:JPY': 'old',
      'other:key': 'kept'
    })
    const now = new Date('2026-12-11T10:00:00Z')
    const cleared = await writeCoinrank(
      redis,
      asCoinrank({ markets: [btc] }),
      now
    )
    expect(cleared).toBe(2)
    expect(Object.keys(redis.keys).sort()).toEqual([COINRANK_KEY, 'other:key'])
    const record = JSON.parse(redis.keys[COINRANK_KEY])
    expect(record.lastUpdate).toBe('2026-12-11T10:00:00.000Z')
    expect(record.markets[0]).toMatchObject(btc)
    expect(COINRANK_PATTERN).toBe('coinrank_*')
  })
})

describe("the checkout's coinrank fixture", () => {
  const read = (name: string): any =>
    JSON.parse(
      readFileSync(join(__dirname, '..', 'fixtures', 'stack', name), 'utf8')
    )

  it('is valid, ranked by market cap, and priced at the fixed rates', () => {
    const { markets } = asCoinrank(read('coinrank.json'))
    const fixed = read('fixedRates.json')
    expect(markets.length).toBeGreaterThan(0)
    for (const market of markets) {
      const override = fixed.overrides.find(
        (row: any) => row.pluginId === market.assetId && row.tokenId == null
      )
      expect(market.price).toBe(override?.rate ?? fixed.default)
      expect(market.marketCap).toBe(market.price * market.circulatingSupply)
    }
    const caps = markets.map(m => m.marketCap)
    expect([...caps].sort((a, b) => b - a)).toEqual(caps)
  })
})
