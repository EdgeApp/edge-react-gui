// A stack's fixed rates, as `stack up` reads them: it writes them into the
// rates server's serverConfig.json and hands them to the control server as
// its default. Their shape and rules are the control server's own
// (e2e/stack/fixedRates.ts), so `stack up` and `POST /rates/fixed` accept and
// refuse the same rates.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { asFixedRates, type FixedRates } from '../../stack/fixedRates'
import { Blocked } from '../errors'

export type { FixedRates }

/** The fixed rates of a checkout with no `e2e/fixtures/stack/fixedRates.json`. */
export const DEFAULT_FIXED_RATES: FixedRates = {
  default: 10000,
  overrides: []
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
