// A stack's fixed rates: what `stack up` writes into the rates server's
// serverConfig.json and hands the control server as its default. The rules
// are the rates server's own (edge-rates-server src/v3/fixedRates.ts), as the
// GUI's control server checks them (e2e/stack/fixedRates.ts there):
//
// - `default` is the USD price of one unit of every crypto asset;
// - a crypto override `{ rate, pluginId, tokenId }` is USD per unit of that
//   asset;
// - a fiat override `{ rate, fiatCurrency }` is units of that fiat per USD.
//
// Any fiat without an override is 1:1 with USD.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { Blocked } from '../errors'

export interface FixedRates {
  default: number
  overrides: FixedRateOverride[]
}

export type FixedRateOverride =
  | { rate: number; pluginId: string; tokenId: string | null }
  | { rate: number; fiatCurrency: string }

/** The fixed rates of a checkout with no `e2e/fixtures/stack/fixedRates.json`. */
export const DEFAULT_FIXED_RATES: FixedRates = {
  default: 10000,
  overrides: []
}

const FIAT = /^iso:[A-Z]{3}$/

function isRate(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
}

/**
 * Refuses a key the shape does not declare, as the rates server does: a
 * misspelled one would otherwise change what the rates mean without a word.
 */
function refuseUnknownKeys(
  row: Record<string, unknown>,
  known: string[],
  at: string
): void {
  for (const key of Object.keys(row)) {
    if (!known.includes(key)) {
      throw new TypeError(`${at} has an unknown key ${JSON.stringify(key)}`)
    }
  }
}

/**
 * Checks fixed rates by the rates server's rules, and answers them cleaned,
 * or throws a TypeError naming the first field that is wrong.
 */
export function asFixedRates(raw: unknown, name = 'fixedRates'): FixedRates {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw))
    throw new TypeError(`${name} must be an object`)
  const obj = raw as Record<string, unknown>
  refuseUnknownKeys(obj, ['default', 'overrides'], name)
  if (!isRate(obj.default))
    throw new TypeError(`${name}.default must be a finite positive number`)
  const list = obj.overrides ?? []
  if (!Array.isArray(list))
    throw new TypeError(`${name}.overrides must be an array`)

  const seen = new Set<string>()
  const overrides = list.map((item: unknown, i): FixedRateOverride => {
    const at = `${name}.overrides[${i}]`
    if (item == null || typeof item !== 'object' || Array.isArray(item))
      throw new TypeError(`${at} must be an object`)
    const row = item as Record<string, unknown>
    refuseUnknownKeys(row, ['rate', 'pluginId', 'tokenId', 'fiatCurrency'], at)
    if (!isRate(row.rate))
      throw new TypeError(`${at}.rate must be a finite positive number`)
    const hasPlugin = row.pluginId != null
    const hasFiat = row.fiatCurrency != null
    if (hasPlugin === hasFiat)
      throw new TypeError(
        `${at} must have exactly one of pluginId or fiatCurrency`
      )

    if (hasFiat) {
      const { fiatCurrency } = row
      if ('tokenId' in row)
        throw new TypeError(`${at}.tokenId belongs on a crypto override only`)
      if (typeof fiatCurrency !== 'string' || !FIAT.test(fiatCurrency))
        throw new TypeError(
          `${at}.fiatCurrency must be iso: and three capital letters`
        )
      if (fiatCurrency === 'iso:USD')
        throw new TypeError(
          `${at}.fiatCurrency cannot be iso:USD, which is 1 by definition`
        )
      if (seen.has(`fiat ${fiatCurrency}`))
        throw new TypeError(
          `${at}.fiatCurrency ${fiatCurrency} is overridden twice`
        )
      seen.add(`fiat ${fiatCurrency}`)
      return { rate: row.rate, fiatCurrency }
    }

    const { pluginId } = row
    const tokenId = row.tokenId ?? null
    if (typeof pluginId !== 'string' || pluginId === '')
      throw new TypeError(`${at}.pluginId must be a non-empty string`)
    if (tokenId != null && typeof tokenId !== 'string')
      throw new TypeError(`${at}.tokenId must be a string or null`)
    const key = `crypto ${pluginId} ${tokenId ?? ''}`
    if (seen.has(key))
      throw new TypeError(
        `${at} overrides ${pluginId} ${tokenId ?? '(native)'} twice`
      )
    seen.add(key)
    return { rate: row.rate, pluginId, tokenId }
  })
  return { default: obj.default, overrides }
}

/** The checkout's own fixed rates file. */
export const checkoutFixedRatesPath = (checkout: string): string =>
  join(checkout, 'e2e', 'fixtures', 'stack', 'fixedRates.json')

/**
 * A stack's fixed rates: `--fixed-rates <file>`, else the checkout's
 * `e2e/fixtures/stack/fixedRates.json`, else the built-in default (a
 * checkout from before the GUI had the file). A missing named file, bad
 * JSON or a bad shape blocks, naming the file and the field.
 */
export function readFixedRates(
  checkout: string,
  file?: string
): { fixedRates: FixedRates; source: string } {
  let path = file
  if (path == null) {
    const own = checkoutFixedRatesPath(checkout)
    if (!existsSync(own))
      return {
        fixedRates: DEFAULT_FIXED_RATES,
        source: 'the built-in default'
      }
    path = own
  }
  if (!existsSync(path))
    throw new Blocked(`the fixed rates file ${path} is missing`)
  let json: unknown
  try {
    json = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Blocked(`the fixed rates file ${path} is not valid JSON`)
  }
  try {
    return { fixedRates: asFixedRates(json), source: path }
  } catch (error) {
    throw new Blocked(`${path}: ${(error as Error).message}`)
  }
}
