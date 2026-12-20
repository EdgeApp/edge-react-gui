import { describe, expect, it, jest } from '@jest/globals'
import type { Disklet } from 'disklet'

import type * as ExchangeRateModule from '../../actions/ExchangeRateActions'
import type * as ConfigModule from '../../config'
import {
  type FakeServerConfig,
  makeStackDisklet,
  setFakeServerConfig
} from '../../util/fake/fakeE2eStack'

// The rates cache and `loadE2eStack()` both use the app's document storage.
// Each case points it at its own disklet:
let mockCaseDisklet: Disklet | undefined
jest.mock('disklet', () => ({
  ...jest.requireActual<object>('disklet'),
  makeReactNativeDisklet: () => mockCaseDisklet
}))

const RATES_FILE = 'exchangeRates.json'
const FAR_FUTURE = Date.now() + 1000 * 60 * 60 * 24 * 365

/** A saved cache holding one unexpired bitcoin price, tagged `stack`. */
function savedCache(stack?: string): object {
  return {
    rates: {
      crypto: {
        bitcoin: {
          '': {
            'iso:USD': {
              current: 50000,
              yesterday: 49000,
              yesterdayTimestamp: 0,
              expiration: FAR_FUTURE
            }
          }
        }
      },
      fiat: {}
    },
    cryptoPairs: [],
    fiatPairs: [],
    stack
  }
}

/** Loads the rates actions in a fresh registry, so the stack cache is empty. */
function freshRates(
  disklet: Disklet,
  flags: FakeServerConfig
): typeof ExchangeRateModule {
  let out: typeof ExchangeRateModule | undefined
  jest.isolateModules(() => {
    mockCaseDisklet = disklet
    const config: typeof ConfigModule = require('../../config')
    setFakeServerConfig(config.CONFIG, flags)
    out = require('../../actions/ExchangeRateActions')
  })
  if (out == null) throw new Error('no modules')
  return out
}

async function cachedBitcoinPrice(
  disklet: Disklet,
  flags: FakeServerConfig
): Promise<number | undefined> {
  const cache = await freshRates(disklet, flags).loadExchangeRateCache()
  return cache.rates.crypto.bitcoin?.['']?.['iso:USD']?.current
}

describe('exchange rate cache on a test stack', () => {
  it('skips a cache from production on a stack launch', async () => {
    const disklet = await makeStackDisklet('{"name":"p07"}')
    await disklet.setText(RATES_FILE, JSON.stringify(savedCache()))
    expect(await cachedBitcoinPrice(disklet, { ENABLE_E2E_STACKS: true })).toBe(
      undefined
    )
  })

  it("skips a cache from another stack, and uses the launch's own", async () => {
    const disklet = await makeStackDisklet('{"name":"p07"}')
    await disklet.setText(RATES_FILE, JSON.stringify(savedCache('p03')))
    expect(await cachedBitcoinPrice(disklet, { ENABLE_E2E_STACKS: true })).toBe(
      undefined
    )

    await disklet.setText(RATES_FILE, JSON.stringify(savedCache('p07')))
    expect(await cachedBitcoinPrice(disklet, { ENABLE_E2E_STACKS: true })).toBe(
      50000
    )
  })

  it('tags what a stack launch saves', async () => {
    const disklet = await makeStackDisklet('{"name":"p07"}')
    await disklet.setText(RATES_FILE, JSON.stringify(savedCache('p07')))
    const rates = freshRates(disklet, { ENABLE_E2E_STACKS: true })
    // The save tags with the loaded stack, which the load reads first, as
    // updateExchangeRates does. The file is then removed, so the tag below
    // can only come from the save:
    const cache = await rates.loadExchangeRateCache()
    await disklet.delete(RATES_FILE)
    await rates.saveExchangeRateCache(cache)
    expect(JSON.parse(await disklet.getText(RATES_FILE))).toMatchObject({
      stack: 'p07'
    })
  })

  it('reads and writes the cache as before in a build without stacks', async () => {
    const disklet = await makeStackDisklet()
    await disklet.setText(RATES_FILE, JSON.stringify(savedCache()))
    expect(await cachedBitcoinPrice(disklet, {})).toBe(50000)

    const rates = freshRates(disklet, {})
    await rates.saveExchangeRateCache(await rates.loadExchangeRateCache())
    expect(JSON.parse(await disklet.getText(RATES_FILE))).not.toHaveProperty(
      'stack'
    )
  })
})
