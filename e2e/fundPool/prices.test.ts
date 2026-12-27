import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { NoPrice, Prices } from './prices'
import { Pool } from './test/helpers'

describe('prices', () => {
  let pool: Pool
  before(async () => {
    pool = await Pool.open(undefined, ['base', 'litecoin'])
  })
  after(async () => {
    await pool.close()
  })

  it('prices many assets with one call, in their order', async () => {
    pool.fake.rates.set('base', 2500.5)
    pool.fake.rates.set('base base-usdcId', 0.9998)
    pool.fake.rates.set('litecoin', 80)
    const rates = await pool.clock.run(
      pool.prices.rates([
        { pluginId: 'litecoin', tokenId: null },
        { pluginId: 'base', tokenId: 'base-usdcId' },
        { pluginId: 'base', tokenId: null },
        { pluginId: 'base', tokenId: 'unknown' }
      ])
    )
    assert.deepEqual(rates, [80, 0.9998, 2500.5, undefined])
    assert.equal(pool.fake.count('ratesQuery'), 1)
    assert.equal(
      pool.fake.calls[0].body.crypto.every(
        (asset: any) => asset.targetFiat === 'iso:USD'
      ),
      true
    )
    assert.deepEqual(await pool.prices.rates([]), [])
    assert.equal(pool.fake.count('ratesQuery'), 1)
  })

  it('takes nothing but a finite number above zero for a price', async () => {
    const asset = { pluginId: 'base', tokenId: null }
    const refused = async (what: string): Promise<void> => {
      await pool.clock.run(
        assert.rejects(
          pool.prices.rate(asset),
          (error: unknown) =>
            error instanceof NoPrice && error.code === 'no price',
          what
        )
      )
    }
    for (const rate of [0, -0, -2500, null, '2500', true, {}, [2500]]) {
      pool.fake.rates.set('base', rate)
      await refused(JSON.stringify(rate))
    }
    pool.fake.rates.delete('base')
    await refused('missing')

    pool.fake.rates.set('base', 2500)
    assert.equal(await pool.clock.run(pool.prices.rate(asset)), 2500)
    // A placeholder is no price, whatever number stands beside it:
    for (const unavailable of [true, undefined, 'false']) {
      pool.fake.next('ratesQuery', {
        how: 'answer',
        body: { crypto: [{ ...asset, rate: 2500, unavailable }] }
      })
      await refused(`unavailable: ${String(unavailable)}`)
    }
    pool.fake.unavailableRates.add('base')
    await refused('unavailable')
    pool.fake.unavailableRates.clear()
    // Neither is another asset's:
    pool.fake.next('ratesQuery', {
      how: 'answer',
      body: {
        crypto: [
          { pluginId: 'base', tokenId: 'a', rate: 1, unavailable: false },
          { pluginId: 'other', tokenId: null, rate: 1, unavailable: false }
        ]
      }
    })
    await refused('another asset')
  })

  it('has no price that JSON cannot carry', async () => {
    for (const rate of [Infinity, NaN]) {
      const prices = new Prices({
        rates: async () => [
          { pluginId: 'base', tokenId: null, rate, unavailable: false }
        ]
      } as any)
      await assert.rejects(
        prices.rate({ pluginId: 'base', tokenId: null }),
        NoPrice
      )
    }
  })

  it('gives why a call failed, which is not that there is no price', async () => {
    const assets = [{ pluginId: 'base', tokenId: null }]
    pool.fake.next(
      'ratesQuery',
      { how: 'refuse', status: 503, code: 'NETWORK_ERROR', message: 'No' },
      { how: 'answer', body: { crypto: 7 } },
      { how: 'hang' }
    )
    // An answer of its own is no refusal of a payment either:
    for (const words of [/rates\/query answered NETWORK_ERROR/, /./, /./]) {
      await pool.clock.run(
        assert.rejects(pool.prices.rates(assets), (error: any) => {
          assert.equal(error.code, 'engine unavailable')
          assert.match(error.message, words)
          return true
        })
      )
    }
  })
})
