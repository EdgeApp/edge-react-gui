// The runner's client against the fund pool's own service, on its fake engine.

import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import { dayCap } from '../fundPool/budget'
import { pinOf } from '../fundPool/server'
import { IMPORT_FORMATS, importedAddress } from '../fundPool/test/fakeEngine'
import { closingPools, NOON, type Pool, RUN } from '../fundPool/test/helpers'
import { closingServices, KEY, TLS } from '../fundPool/test/service'
import {
  type FundAsk,
  openPool,
  type PoolClient,
  type PoolOptions,
  type RecordAsk,
  type RecoverKey
} from './pool'
import { forgetAll } from './redact'

const MINUTES = 60 * 1000

const openService = closingServices()
const openFakeEngine = closingPools()
afterEach(() => {
  forgetAll()
})

interface Bench {
  pool: Pool
  options: Required<PoolOptions>
  client: PoolClient
  /** Has the clock run until a call of the client is over. */
  run: <T>(work: Promise<T>) => Promise<T>
}

/** The service with a spend wallet on each chain, and a client of it. */
async function bench(plugins: string[], start = NOON): Promise<Bench> {
  const pool = await openFakeEngine(start, plugins)
  for (const [pluginId, chain] of pool.chains) {
    const walletId = `${pluginId}-spend-1`
    chain.activation = '500000'
    chain.feeCoinTopUp = '30000'
    chain.spendWallets = [{ walletId, inServiceSince: '2026-12-03' }]
    pool.addWallet(pluginId, walletId, BigInt(1e6))
  }
  pool.fake.pollAll()
  const service = await openService(pool)
  const options = {
    url: `https://127.0.0.1:${service.port}`,
    pin: pinOf(TLS.cert),
    key: KEY,
    ...service.clientTime()
  }
  return {
    pool,
    options,
    client: openPool(options),
    run: async work => await pool.clock.run(work)
  }
}

let counter = 0

const fundAsk = (): FundAsk => ({
  requestId: `client-request-${++counter}`,
  currency: 'litecoin',
  address: `payee${counter}`,
  nativeAmount: '100000',
  ...RUN
})

const recordAsk = (over: Partial<RecordAsk> = {}): RecordAsk => ({
  kind: 'send',
  currency: 'litecoin',
  nativeAmount: '100000',
  txid: `recorded${++counter}`,
  feeNative: '1000',
  ...RUN,
  ...over
})

function wifKey(pool: Pool, name: string, coin = 50000): RecoverKey {
  const wif = `madeUpWif${++counter}`
  pool.fake.paperKeys.set(wif, `${wif}Address`)
  pool.fake.chain('litecoin').add(`${wif}Address`, null, BigInt(coin))
  return { name, walletType: 'wallet:litecoin', wif }
}

function seedKey(pool: Pool, name: string, coin = 50000): RecoverKey {
  const seed = `made up seed words number ${++counter}`
  pool.fake
    .chain('litecoin')
    .add(importedAddress('litecoin', seed), null, BigInt(coin))
  const formats = IMPORT_FORMATS.litecoin
  const field = formats == null ? 'litecoinMnemonic' : 'litecoinKey'
  return {
    name,
    walletType: 'wallet:litecoin',
    privateKeys: { [field]: seed, ...formats }
  }
}

describe("the client and the pool's service", () => {
  it('tell the budget', async () => {
    const { client, run } = await bench(['litecoin'])
    const { day, balances, ranToday, unresolved, engine } = await run(
      client.budget()
    )
    // In USD, and the service counts in micro-dollars:
    assert.equal(day.remaining, dayCap('2026-12-10') / 1e6)
    assert.deepEqual(balances, [{ currency: 'litecoin', belowFloor: false }])
    assert.deepEqual([ranToday, unresolved], [[], []])
    assert.equal(engine.state, 'ready')
  })

  it('pay once for a request that is sent twice', async () => {
    const { pool, client, run } = await bench(['litecoin'])
    const ask = fundAsk()
    const paid = await run(client.fund(ask))
    assert.deepEqual(await run(client.fund(ask)), paid)
    const sent = pool.sent('litecoin')
    assert.deepEqual(
      sent.map(({ to, txid }) => [to, txid]),
      [[ask.address, paid.txid]]
    )
  })

  it('lend a wallet with a top-up, and take it back', async () => {
    const { pool, client, run } = await bench(['ripple'])
    const lease = await run(
      client.lease({
        requestId: `client-request-${++counter}`,
        chain: 'ripple',
        ttlMinutes: 60,
        currency: 'ripple',
        nativeAmount: '70000',
        ...RUN
      })
    )
    const wallet = pool.fake.wallet('ripple-spend-1')
    assert.equal(lease.address, wallet.address)
    assert.equal(lease.importText, wallet.keys.rippleKey)
    assert.equal(lease.topUp?.txid, pool.sent('ripple')[0].txid)
    // Its token and its coin, in the order in which they were sent:
    const returned = await run(client.release(lease.leaseId, 2))
    const sent = pool.fake
      .chain('ripple')
      .txs.filter(({ from }) => from === wallet.address)
    assert.deepEqual(
      returned.map(({ txid }) => txid),
      sent.map(({ txid }) => txid)
    )
    assert.equal(sent.length, 2)
    assert.deepEqual(await run(client.release(lease.leaseId)), returned)
  })

  it('finish a release whose caller is gone, and tell its costs later', async () => {
    for (const how of ['begun', 'hung up']) {
      const { pool, options, client, run } = await bench(['ripple'])
      const { leaseId } = await run(
        client.lease({
          requestId: `client-request-${++counter}`,
          chain: 'ripple',
          ttlMinutes: 60,
          ...RUN
        })
      )
      if (how === 'begun') {
        await run(client.beginRelease(leaseId))
      } else {
        // Its limit is over as the service begins to work, and it ends there:
        const { after } = options
        const caller = openPool({
          ...options,
          after: (ms, expire) => {
            pool.fake.onCall = expire
            return after(ms, expire)
          },
          sleep: async () => {
            throw new Error('The caller is gone')
          }
        })
        await assert.rejects(run(caller.release(leaseId)), /is gone/)
        pool.fake.onCall = () => {}
      }
      const isBack = (): boolean =>
        pool.ledger.state.leaseOf('ripple-spend-1') == null
      for (let i = 0; !isBack(); ++i) {
        assert.ok(i < 100, 'It never came back')
        await pool.clock.pass(MINUTES)
      }
      const broadcasts = pool.fake.count('broadcastTx')
      const returned = await run(client.release(leaseId))
      assert.equal(returned.length, 2, how)
      assert.ok(returned.every(({ feeUsd }) => feeUsd > 0))
      assert.equal(pool.fake.count('broadcastTx'), broadcasts)
    }
  })

  it('enter a payment once', async () => {
    const { pool, client, run } = await bench(['litecoin'])
    const ask = recordAsk()
    const entry = await run(client.record(ask))
    assert.equal(entry.state, 'entered')
    assert.deepEqual(await run(client.record(ask)), {
      state: 'already recorded'
    })
    assert.deepEqual(pool.kinds(), ['record'])
  })

  it('refuse an entry for good that the ledger cannot take', async () => {
    const { pool, client, run } = await bench(['litecoin'])
    pool.fake.rates.set('litecoin', 80)
    const refused = { state: 'refused', code: 'bad request' }
    assert.deepEqual(
      await run(client.record(recordAsk({ currency: 'bitcoin' }))),
      refused
    )
    // A fee of more than the whole day's cap, which is in micro-dollars:
    const coins = Math.ceil(dayCap('2026-12-10') / 1e6 / 80) + 1
    assert.deepEqual(
      await run(client.record(recordAsk({ feeNative: `${coins}00000000` }))),
      refused
    )
    assert.deepEqual(pool.kinds(), [])
  })

  it('bring home a lone key, asked for twice, and a seed', async () => {
    const { pool, client, run } = await bench(['litecoin'])
    const wif = wifKey(pool, 'key-1')
    const seed = seedKey(pool, 'key-2')
    const recover = async (
      ...keys: RecoverKey[]
    ): Promise<Array<[string, string, string | undefined]>> => {
      const { results } = await run(
        client.recover({ folder: 'folder-1', keys, ...RUN })
      )
      return results.map(({ name, outcome, reason }) => [name, outcome, reason])
    }
    assert.deepEqual(await recover(wif, seed), [
      ['key-1', 'failed', 'sent, not confirmed'],
      ['key-2', 'recovered', undefined]
    ])
    await pool.clock.pass(MINUTES)
    assert.deepEqual(await recover(wif), [['key-1', 'recovered', undefined]])
  })

  it('take the key of a wallet of any name, under a name of its own', async () => {
    const { pool, client, run } = await bench(['litecoin'])
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'
    const walletNames = [family, '', 'x'.repeat(300)]
    const recover = async (keys: RecoverKey[]): Promise<string[]> => {
      const { results } = await run(
        client.recover({ folder: `folder-${++counter}`, keys, ...RUN })
      )
      return results.map(({ name, outcome }) => `${name}: ${outcome}`)
    }
    // The service takes none of these as a key's name:
    for (const name of walletNames) {
      await assert.rejects(recover([seedKey(pool, name)]), {
        name: 'HarnessFault',
        message: 'the fund pool answered recover: bad request'
      })
    }
    assert.deepEqual(
      await recover(walletNames.map((_, i) => seedKey(pool, `key-${i + 1}`))),
      ['key-1: recovered', 'key-2: recovered', 'key-3: recovered']
    )
  })

  it('count a way home as no run of the lane', async () => {
    const { pool, client, run } = await bench(['litecoin'])
    const home = { ...RUN, lane: 'way-home' }
    await run(client.record(recordAsk(home)))
    await run(
      client.recover({
        folder: 'folder-1',
        keys: [seedKey(pool, 'key-1')],
        ...home
      })
    )
    const { ranToday } = await run(client.budget())
    assert.deepEqual(ranToday, [{ lane: 'way-home', surface: RUN.surface }])
  })

  it("count a wallet that comes back after midnight as the new day's run", async () => {
    const { pool, client, run } = await bench(
      ['ripple'],
      '2026-12-10T23:20:00.000Z'
    )
    const { leaseId } = await run(
      client.lease({
        requestId: `client-request-${++counter}`,
        chain: 'ripple',
        ttlMinutes: 60,
        ...RUN
      })
    )
    const until = Date.parse('2026-12-11T00:10:00.000Z')
    await pool.clock.pass(until - pool.clock.now().getTime())
    assert.deepEqual((await run(client.budget())).ranToday, [])
    await run(client.release(leaseId))
    assert.deepEqual((await run(client.budget())).ranToday, [
      { lane: RUN.lane, surface: RUN.surface }
    ])
  })
})
