// A stack's coinrank: the ranked markets the rates server answers
// `/v2/coinrank` from. `stack up` hands them to the control server, which
// writes them into the stack's Redis as it starts (the rates server reads
// them there, where its coinrank engine would put them; a stack runs no
// engines) and puts them back on `POST /rates/coinrank` with null.
//
// Prices are USD; the rates server converts them to any other fiat with the
// stack's fixed rates. The control server fills every number a market leaves
// out with 0 (e2e/stack/coinrank.ts); this checks what would stop it
// starting, so a bad file blocks before any work.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { Blocked } from '../errors'

export interface Coinrank {
  markets: Array<Record<string, unknown>>
}

/** The coinrank of a checkout with no `e2e/fixtures/stack/coinrank.json`. */
export const DEFAULT_COINRANK: Coinrank = { markets: [] }

/** The Redis the stack's rates server reads, on the machine itself. */
export const STACK_REDIS_URL = 'redis://127.0.0.1:6379/0'

/**
 * Checks a coinrank's shape: an object whose `markets` each name an
 * `assetId`, `currencyCode` and `currencyName`, a whole `rank` from 1 used
 * once and a `price` of 0 or more. Throws a TypeError naming the first
 * field that is wrong.
 */
export function asCoinrank(raw: unknown, name = 'coinrank'): Coinrank {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw))
    throw new TypeError(`${name} must be an object`)
  const { markets } = raw as Record<string, unknown>
  if (!Array.isArray(markets))
    throw new TypeError(`${name}.markets must be an array`)
  const ranks = new Set<number>()
  markets.forEach((item: unknown, i) => {
    const at = `${name}.markets[${i}]`
    if (item == null || typeof item !== 'object' || Array.isArray(item))
      throw new TypeError(`${at} must be an object`)
    const row = item as Record<string, unknown>
    for (const key of ['assetId', 'currencyCode', 'currencyName'])
      if (typeof row[key] !== 'string' || row[key] === '')
        throw new TypeError(`${at}.${key} must be a non-empty string`)
    const { rank, price } = row
    if (typeof rank !== 'number' || !Number.isInteger(rank) || rank < 1)
      throw new TypeError(`${at}.rank must be a whole number from 1`)
    if (ranks.has(rank)) throw new TypeError(`${at}.rank ${rank} is used twice`)
    ranks.add(rank)
    if (typeof price !== 'number' || !Number.isFinite(price) || price < 0)
      throw new TypeError(`${at}.price must be a finite number, 0 or more`)
  })
  return { markets: markets as Coinrank['markets'] }
}

/** The checkout's own coinrank file. */
export const checkoutCoinrankPath = (checkout: string): string =>
  join(checkout, 'e2e', 'fixtures', 'stack', 'coinrank.json')

/**
 * A stack's coinrank: the checkout's `e2e/fixtures/stack/coinrank.json`,
 * else none (a checkout from before the GUI had the file). Bad JSON or a
 * bad shape blocks, naming the file and the field.
 */
export function readCoinrank(checkout: string): {
  coinrank: Coinrank
  source: string
} {
  const path = checkoutCoinrankPath(checkout)
  if (!existsSync(path))
    return { coinrank: DEFAULT_COINRANK, source: 'none (no markets)' }
  let json: unknown
  try {
    json = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Blocked(`the coinrank file ${path} is not valid JSON`)
  }
  try {
    return { coinrank: asCoinrank(json), source: path }
  } catch (error) {
    throw new Blocked(`${path}: ${(error as Error).message}`)
  }
}
