import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { Blocked } from '../errors'
import {
  asCoinrank,
  checkoutCoinrankPath,
  DEFAULT_COINRANK,
  readCoinrank,
  STACK_REDIS_URL
} from './coinrank'

const btc = {
  assetId: 'bitcoin',
  currencyCode: 'BTC',
  currencyName: 'Bitcoin',
  rank: 1,
  price: 10000
}

describe('asCoinrank', () => {
  it('accepts markets that name their asset, rank and price, extra numbers kept', () => {
    const coinrank = {
      markets: [btc, { ...btc, assetId: 'ethereum', rank: 2, marketCap: 3 }]
    }
    assert.deepEqual(asCoinrank(coinrank), coinrank)
    assert.deepEqual(asCoinrank({ markets: [] }), { markets: [] })
    assert.equal(STACK_REDIS_URL, 'redis://127.0.0.1:6379/0')
  })

  it('names the first field that is wrong', () => {
    const bad = (raw: unknown, message: string): void => {
      assert.throws(() => asCoinrank(raw), { message })
    }
    bad(null, 'coinrank must be an object')
    bad([], 'coinrank must be an object')
    bad({}, 'coinrank.markets must be an array')
    bad({ markets: ['x'] }, 'coinrank.markets[0] must be an object')
    bad(
      { markets: [{ ...btc, currencyName: '' }] },
      'coinrank.markets[0].currencyName must be a non-empty string'
    )
    bad(
      { markets: [{ ...btc, rank: 0 }] },
      'coinrank.markets[0].rank must be a whole number from 1'
    )
    bad(
      { markets: [{ ...btc, rank: '1' }] },
      'coinrank.markets[0].rank must be a whole number from 1'
    )
    bad({ markets: [btc, btc] }, 'coinrank.markets[1].rank 1 is used twice')
    bad(
      { markets: [{ ...btc, price: NaN }] },
      'coinrank.markets[0].price must be a finite number, 0 or more'
    )
  })
})

describe('readCoinrank', () => {
  const checkout = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-coinrank-'))
    mkdirSync(join(dir, 'e2e', 'fixtures', 'stack'), { recursive: true })
    return dir
  }

  it('takes the checkout fixture, else no markets', () => {
    const gui = checkout()
    assert.deepEqual(readCoinrank(gui), {
      coinrank: DEFAULT_COINRANK,
      source: 'none (no markets)'
    })
    const own = checkoutCoinrankPath(gui)
    assert.equal(own, join(gui, 'e2e', 'fixtures', 'stack', 'coinrank.json'))
    writeFileSync(own, JSON.stringify({ markets: [btc] }))
    assert.deepEqual(readCoinrank(gui), {
      coinrank: { markets: [btc] },
      source: own
    })
  })

  it('blocks bad JSON and a bad shape, naming the file', () => {
    const gui = checkout()
    const own = checkoutCoinrankPath(gui)
    writeFileSync(own, '{')
    assert.throws(
      () => readCoinrank(gui),
      (error: unknown) =>
        error instanceof Blocked &&
        error.message === `the coinrank file ${own} is not valid JSON`
    )
    writeFileSync(own, JSON.stringify({ markets: [{ ...btc, rank: 0 }] }))
    assert.throws(
      () => readCoinrank(gui),
      (error: unknown) =>
        error instanceof Blocked &&
        error.message ===
          `${own}: coinrank.markets[0].rank must be a whole number from 1`
    )
  })
})
