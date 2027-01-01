// A funding wallet that goes on showing an old view, and how the service has it
// read the chain again.

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { FakeWallet, Fault } from './test/fakeEngine'
import {
  broadcastFailed,
  closingPools,
  codeOf,
  NOON,
  type Pool,
  RUN
} from './test/helpers'
import { closingServices } from './test/service'

const SECONDS = 1000
const MINUTES = 60 * SECONDS
const HOURS = 60 * MINUTES

const openPool = closingPools()
const openService = closingServices()

/** A pool that may resync a funding wallet. */
async function poolOf(plugin = 'litecoin'): Promise<Pool> {
  const pool = await openPool(NOON, [plugin])
  pool.refreshes = true
  return pool
}

const resyncs = (pool: Pool): number => pool.fake.count('resync')

/** The time of each resync, in minutes from the start. */
function timesOf(pool: Pool): number[] {
  const times: number[] = []
  pool.fake.onCall = route => {
    if (route !== 'resync') return
    times.push((pool.clock.now().getTime() - Date.parse(NOON)) / MINUTES)
  }
  return times
}

/** One ask to bring a lone key home, and how it ended. */
async function recover(pool: Pool, wif: string): Promise<string> {
  const [{ outcome, reason }] = await pool.clock.run(
    pool.recoveries.recover({
      folder: 'folder',
      keys: [{ name: 'key', walletType: 'wallet:litecoin', wif }],
      run: RUN
    })
  )
  return reason ?? outcome
}

function addKey(pool: Pool, wif: string): void {
  pool.fake.paperKeys.set(wif, `${wif}Address`)
  pool.fake.chain('litecoin').add(`${wif}Address`, null, BigInt(200000))
}

const shown = async (pool: Pool): Promise<string | undefined> => {
  const balances = await pool.clock.run(pool.engine.balances('litecoinFunding'))
  return balances[0]?.nativeAmount
}

const onChain = (pool: Pool): string =>
  pool.fake.chain('litecoin').balance('litecoinFundingAddress').toString()

const failed = (how: 'refuse' | 'work, then fail'): Fault => ({
  how,
  status: 500,
  code: 'NETWORK_ERROR',
  message: 'It failed'
})

describe('a funding wallet with an old view', () => {
  it('says it is synced and never shows a sweep that landed', async () => {
    for (const frozen of ['payments', 'all'] as const) {
      const pool = await poolOf()
      addKey(pool, 'wif')
      pool.funding('litecoin').frozen = frozen
      // With none of the service's jobs, which are what mends it:
      for (let i = 0; i < 30; ++i) {
        assert.equal(await recover(pool, 'wif'), 'sent, not confirmed')
        await pool.clock.pass(2 * MINUTES)
      }
      const [tx] = pool.fake.chain('litecoin').txs
      assert.ok(tx.height > 0)
      assert.equal(pool.funding('litecoin').ratio, 1)
      assert.notEqual(await shown(pool), onChain(pool))
    }
  })

  it('is read again after half an hour, and the key is home', async () => {
    for (const frozen of ['payments', 'all'] as const) {
      const pool = await poolOf()
      const times = timesOf(pool)
      pool.startJobs()
      addKey(pool, 'wif')
      pool.funding('litecoin').frozen = frozen
      assert.equal(await recover(pool, 'wif'), 'sent, not confirmed')
      await pool.clock.pass(38 * MINUTES)
      assert.equal(times.length, 1)
      assert.ok(times[0] >= 30 && times[0] <= 36, String(times))
      assert.equal(await recover(pool, 'wif'), 'recovered')
      assert.equal(await shown(pool), onChain(pool))
      assert.deepEqual(pool.kinds(), ['intent', 'sent', 'saved'])
      const why = frozen === 'all' ? 'no new block since' : 'no block for'
      assert.ok(pool.logs.some(log => log.includes(why)))
    }
  })

  it('is read again with no payment at all when it reads no block', async () => {
    const pool = await poolOf()
    pool.startJobs()
    await pool.clock.pass(HOURS)
    assert.equal(resyncs(pool), 0)
    pool.funding('litecoin').frozen = 'all'
    // Money that somebody else sends:
    pool.fake
      .chain('litecoin')
      .add('litecoinFundingAddress', null, BigInt(70000))
    await pool.clock.pass(40 * MINUTES)
    assert.equal(resyncs(pool), 1)
    assert.equal(await shown(pool), onChain(pool))
  })

  it('has its payment made once, however often it is asked for', async () => {
    const pool = await poolOf()
    pool.startJobs()
    pool.funding('litecoin').frozen = 'all'
    const order = { key: 'fund:same', address: 'payee' }
    const paid = await pool.clock.run(pool.pay('litecoin', order))
    await pool.clock.pass(40 * MINUTES)
    assert.equal(resyncs(pool), 1)
    const again = await pool.clock.run(pool.pay('litecoin', order))
    assert.equal(again.txid, paid.txid)
    assert.equal(pool.sent('litecoin').length, 1)
  })

  it('is waited for longer where blocks are slower', async () => {
    const pool = await poolOf('bitcoin')
    pool.startJobs()
    const times = timesOf(pool)
    pool.funding('bitcoin').frozen = 'all'
    await pool.clock.pass(3 * HOURS)
    assert.equal(times.length, 1)
    assert.ok(times[0] >= 120)
  })

  it('is read again ever more seldom while no block comes', async () => {
    const pool = await poolOf()
    const chain = pool.fake.chain('litecoin')
    pool.startJobs()
    const times = timesOf(pool)
    chain.stalled = true
    await pool.clock.pass(10 * HOURS)
    const waits = (): number[] =>
      times.slice(1).map((time, i) => Math.floor((time - times[i]) / 60))
    assert.deepEqual(waits(), [1, 2, 4])
    // And begins anew once the chain went on:
    chain.stalled = false
    await pool.clock.pass(HOURS)
    chain.stalled = true
    times.length = 0
    await pool.clock.pass(3 * HOURS)
    assert.deepEqual(waits(), [1])
  })

  it('is not taken for old when the engine knows no height', async () => {
    const pool = await poolOf()
    const wallet = pool.funding('litecoin')
    pool.startJobs()
    wallet.held.add('height')
    wallet.height = 0
    await pool.clock.pass(5 * HOURS)
    assert.equal(resyncs(pool), 0)
  })

  it('is never resynced on a chain of another kind', async () => {
    for (const plugin of ['ripple', 'base', 'cardano']) {
      const pool = await poolOf(plugin)
      pool.startJobs()
      await pool.clock.run(pool.pay(plugin))
      pool.fake.chain(plugin).stalled = true
      pool.funding(plugin).frozen = 'all'
      await pool.clock.pass(2 * HOURS)
      assert.equal(resyncs(pool), 0)
    }
  })
})

describe('a funding wallet whose view is good', () => {
  it('is left alone, and asked for no payment twice', async () => {
    const pool = await poolOf()
    pool.startJobs()
    for (let i = 0; i < 6; ++i) {
      addKey(pool, `wif${i}`)
      await recover(pool, `wif${i}`)
      await pool.clock.run(pool.pay('litecoin'))
      await pool.clock.pass(20 * MINUTES)
    }
    await pool.clock.pass(30 * MINUTES)
    assert.equal(resyncs(pool), 0)
    const reads = pool.fake.count('getTransactions')
    await pool.clock.pass(HOURS)
    assert.equal(pool.fake.count('getTransactions'), reads)
  })

  it('is left alone for a payment out that waits for a block', async () => {
    const pool = await poolOf()
    const chain = pool.fake.chain('litecoin')
    pool.startJobs()
    await pool.clock.run(pool.pay('litecoin'))
    const [tx] = chain.txs
    pool.fake.onCall = () => {
      tx.height = 0
    }
    await pool.clock.pass(3 * HOURS)
    assert.equal(resyncs(pool), 0)
  })

  it('is read again once for a payment home that never lands', async () => {
    const pool = await poolOf()
    pool.startJobs()
    addKey(pool, 'wif')
    const no = broadcastFailed('refuse')
    pool.fake.next('broadcastTx', no, no, no)
    assert.equal(await recover(pool, 'wif'), 'unresolved')
    await pool.clock.pass(30 * HOURS)
    assert.equal(resyncs(pool), 1)
  })

  it('is read again once when that answers too late', async () => {
    const pool = await poolOf()
    pool.startJobs()
    addKey(pool, 'wif')
    const chain = pool.fake.chain('litecoin')
    await recover(pool, 'wif')
    chain.drop(chain.txs[0].txid)
    pool.fake.next('resync', { how: 'work, then hang' })
    await pool.clock.pass(10 * HOURS)
    assert.equal(resyncs(pool), 1)
    assert.ok(pool.logs.some(log => log.includes('may read the chain again')))
  })

  it('is not read again at each start of the service', async () => {
    const pool = await poolOf()
    addKey(pool, 'wif')
    await recover(pool, 'wif')
    pool.fake.chain('litecoin').drop(pool.fake.chain('litecoin').txs[0].txid)
    await pool.clock.pass(HOURS)
    for (let i = 0; i < 10; ++i) {
      pool.restartService()
      pool.startJobs()
      await pool.clock.pass(6 * MINUTES)
    }
    assert.equal(resyncs(pool), 0)
  })
})

describe('a resync of a funding wallet that fails', () => {
  it('is made again an hour later', async () => {
    const pool = await poolOf()
    pool.startJobs()
    pool.funding('litecoin').frozen = 'all'
    pool.fake.next('resync', failed('refuse'))
    await pool.clock.pass(50 * MINUTES)
    assert.equal(resyncs(pool), 1)
    assert.ok(pool.logs.some(log => log.includes('was not read again')))
    await pool.clock.pass(45 * MINUTES)
    assert.equal(resyncs(pool), 2)
    assert.equal(pool.funding('litecoin').frozen, 'no')
  })

  it('leaves the payment home to the next one', async () => {
    const pool = await poolOf()
    pool.startJobs()
    addKey(pool, 'wif')
    pool.funding('litecoin').frozen = 'payments'
    await recover(pool, 'wif')
    pool.fake.next('resync', failed('refuse'))
    await pool.clock.pass(HOURS)
    assert.equal(resyncs(pool), 1)
    await pool.clock.pass(HOURS)
    assert.equal(resyncs(pool), 2)
    assert.equal(await recover(pool, 'wif'), 'recovered')
  })

  it('half way is made again too, also by the next service', async () => {
    for (const restarts of [false, true]) {
      const pool = await poolOf()
      const wallet = pool.funding('litecoin')
      pool.startJobs()
      wallet.frozen = 'all'
      // The plugin's engine is stopped, and does not start again:
      pool.fake.next('resync', failed('work, then fail'))
      const stopAt = (count: number): void => {
        if (resyncs(pool) === count) wallet.held.add('balance')
        else wallet.held.clear()
      }
      pool.fake.onCall = route => {
        if (route === 'resync') stopAt(1)
      }
      await pool.clock.pass(40 * MINUTES)
      assert.equal(resyncs(pool), 1)
      assert.equal(wallet.ratio, 0)
      if (restarts) {
        pool.restartService()
        pool.startJobs()
      }
      await pool.clock.pass(70 * MINUTES)
      assert.equal(resyncs(pool), 2)
      assert.equal(wallet.ratio, 1)
      await pool.clock.run(pool.pay('litecoin'))
    }
  })
})

describe('a long history', () => {
  it('is read to its end, however long its last part says nothing', async () => {
    const pool = await poolOf()
    const wallet = pool.funding('litecoin')
    pool.startJobs()
    wallet.frozen = 'all'
    pool.fake.onCall = route => {
      // Ninety minutes, at three polls a minute:
      if (route === 'resync') wallet.slowPolls = 270
    }
    await pool.clock.pass(5 * HOURS)
    assert.equal(wallet.ratio, 1)
    assert.ok(resyncs(pool) <= 3, String(resyncs(pool)))
    await pool.clock.pass(5 * HOURS)
    assert.ok(resyncs(pool) <= 3, String(resyncs(pool)))
  })
})

describe('a payment beside that resync', () => {
  /** A pool whose funding wallet is due to be read again at the next look. */
  async function duePool(
    plugin = 'litecoin'
  ): Promise<{ pool: Pool; wallet: FakeWallet }> {
    const pool = await poolOf(plugin)
    const wallet = pool.funding(plugin)
    wallet.frozen = 'all'
    await pool.clock.run(pool.spender.refreshFunding())
    await pool.clock.pass(SECONDS)
    await pool.clock.run(pool.pay(plugin))
    await pool.clock.pass(3 * HOURS)
    return { pool, wallet }
  }

  it('waits for the resync, then until the wallet is synced', async () => {
    const { pool, wallet } = await duePool()
    pool.fake.next('resync', { how: 'slow', ms: 30 * SECONDS })
    const order: string[] = []
    pool.fake.onCall = route => {
      if (route === 'resync') wallet.slowPolls = 3
      if (route === 'resync' || route === 'makeSpend') order.push(route)
    }
    const refresh = pool.spender.refreshFunding()
    await pool.clock.pass(SECONDS)
    const start = pool.clock.now().getTime()
    const paid = await pool.clock.run(pool.pay('litecoin'))
    await pool.clock.run(refresh)
    assert.ok(paid.txid !== '')
    assert.ok(pool.clock.now().getTime() - start >= MINUTES)
    assert.deepEqual(order, ['resync', 'makeSpend'])
    assert.equal(pool.sent('litecoin').length, 2)
    assert.equal(pool.ledger.state.open.size, 0)
  })

  it('is refused with nothing sent when the wallet stays unread', async () => {
    const { pool, wallet } = await duePool()
    pool.fake.onCall = route => {
      if (route === 'resync') wallet.slowPolls = 1000
    }
    await pool.clock.run(pool.spender.refreshFunding())
    const kinds = pool.kinds()
    assert.equal(
      await pool.clock.run(codeOf(pool.pay('litecoin'))),
      'wallets loading'
    )
    assert.deepEqual(pool.kinds(), kinds)
    const { day } = pool.budget.totals('2026-12-10')
    assert.equal(day.reserved, 0)
  })

  it('under way holds the resync back, and so does one just sent', async () => {
    const { pool } = await duePool()
    pool.fake.next('saveTx', { how: 'slow', ms: 20 * SECONDS })
    const paying = pool.pay('litecoin')
    await pool.clock.pass(SECONDS)
    const refresh = pool.spender.refreshFunding()
    await pool.clock.run(Promise.all([paying, refresh]))
    assert.equal(resyncs(pool), 0)
    await pool.clock.pass(3 * MINUTES)
    await pool.clock.run(pool.spender.refreshFunding())
    assert.equal(resyncs(pool), 1)
    await pool.clock.pass(MINUTES)
    assert.equal(await shown(pool), onChain(pool))
  })

  it('that is open holds the resync back until it is closed', async () => {
    const { pool } = await duePool()
    const no = broadcastFailed('refuse')
    pool.fake.next('broadcastTx', no, no, no)
    const code = await pool.clock.run(codeOf(pool.pay('litecoin')))
    assert.equal(code, 'unresolved')
    await pool.clock.pass(20 * MINUTES)
    await pool.clock.run(pool.spender.refreshFunding())
    assert.equal(resyncs(pool), 0)
    const [open] = [...pool.ledger.state.open.values()]
    pool.ledger.append({
      kind: 'void',
      intent: open.line.id,
      reason: 'settled'
    })
    await pool.clock.run(pool.spender.refreshFunding())
    assert.equal(resyncs(pool), 1)
  })

  it('never spends the coins of one that the nodes lost for a while', async () => {
    for (const plugin of ['litecoin', 'bitcoin']) {
      for (const restarts of [false, true]) {
        const pool = await poolOf(plugin)
        const chain = pool.fake.chain(plugin)
        pool.funding(plugin).frozen = 'all'
        pool.startJobs()
        const half = { nativeAmount: '300000000000' }
        const { txid } = await pool.clock.run(pool.pay(plugin, half))
        chain.drop(txid)
        await pool.clock.pass(3 * HOURS)
        assert.ok(resyncs(pool) >= 1)
        if (restarts) {
          pool.restartService()
          pool.startJobs()
        }
        // One that needs those coins is refused at once, with nothing left:
        const all = { nativeAmount: '900000000000' }
        const kinds = pool.kinds()
        const refused = codeOf(pool.pay(plugin, all))
        assert.ok((await pool.clock.minutes(refused)) < 1)
        assert.equal(await refused, 'wallets loading')
        assert.deepEqual(pool.kinds(), kinds)
        assert.equal(pool.budget.totals('2026-12-10').day.reserved, 0)
        const [line] = pool.lines().filter(({ kind }) => kind === 'intent')
        assert.ok(
          pool.logs.some(log =>
            log.endsWith(`The chain may have dropped ${line.id}`)
          )
        )
        // A node has the first after all. Then it lands, and the next one goes on:
        chain.sendAgain(txid)
        await pool.clock.pass(MINUTES)
        assert.ok(chain.txs.some(tx => tx.txid === txid && tx.height > 0))
        await pool.clock.run(pool.pay(plugin))
        assert.equal(pool.sent(plugin).length, 2)
      }
    }
  })

  it('may spend such coins once they were on offer for a day', async () => {
    const pool = await poolOf('bitcoin')
    const chain = pool.fake.chain('bitcoin')
    const wallet = pool.funding('bitcoin')
    // It spends every coin:
    const all = { nativeAmount: '900000000000' }
    const { txid } = await pool.clock.run(pool.pay('bitcoin', all))
    // It waits for a block for two days, and only then the nodes lose it:
    const [tx] = chain.txs
    pool.fake.onCall = () => {
      tx.height = 0
    }
    await pool.clock.pass(48 * HOURS)
    chain.drop(txid)
    await pool.clock.run(pool.engine.resync(wallet.id))
    await pool.clock.pass(MINUTES)
    const next = async (): Promise<string | undefined> =>
      await pool.clock.run(codeOf(pool.pay('bitcoin')))
    assert.equal(await next(), 'wallets loading')
    await pool.clock.pass(20 * HOURS)
    assert.equal(await next(), 'wallets loading')
    // A new service cannot know since when:
    pool.restartService()
    await pool.clock.pass(5 * HOURS)
    assert.equal(await next(), 'wallets loading')
    await pool.clock.pass(24 * HOURS)
    await pool.clock.run(pool.pay('bitcoin'))
    assert.equal(pool.sent('bitcoin').length, 1)
  })

  it('waits no longer while the wallet shows the dropped payment', async () => {
    const pool = await poolOf()
    const chain = pool.fake.chain('litecoin')
    const wallet = pool.funding('litecoin')
    pool.startJobs()
    const all = { nativeAmount: '900000000000' }
    const { txid } = await pool.clock.run(pool.pay('litecoin', all))
    // The plugin reads its coins anew, and still shows what it sent:
    chain.drop(txid)
    wallet.usedCoins.clear()
    await pool.clock.pass(MINUTES)
    let refused = 0
    for (let i = 0; i < 30; ++i) {
      const end = await pool.clock.run(codeOf(pool.pay('litecoin')))
      if (end !== 'wallets loading') break
      refused += 1
      await pool.clock.pass(HOURS)
    }
    assert.ok(wallet.savedTxs.some(tx => tx.txid === txid))
    assert.ok(refused >= 23 && refused <= 25, String(refused))
  })

  it('waits no longer for such coins when the wallet is read again', async () => {
    const pool = await poolOf()
    const chain = pool.fake.chain('litecoin')
    const all = { nativeAmount: '900000000000' }
    const { txid } = await pool.clock.run(pool.pay('litecoin', all))
    chain.drop(txid)
    await pool.clock.run(pool.engine.resync('litecoinFunding'))
    pool.startJobs()
    const ends: Array<string | undefined> = []
    for (let i = 0; i < 6; ++i) {
      await pool.clock.pass(MINUTES)
      ends.push(await pool.clock.run(codeOf(pool.pay('litecoin'))))
      // A payment home that waits for its block has the wallet read again:
      addKey(pool, `wif${i}`)
      chain.stalled = true
      await recover(pool, `wif${i}`)
      await pool.clock.pass(HOURS)
      chain.stalled = false
      await pool.clock.pass(5 * HOURS)
    }
    assert.ok(resyncs(pool) >= 4, String(resyncs(pool)))
    const no = 'wallets loading'
    assert.deepEqual(ends.slice(0, 4), [no, no, no, no])
    assert.notEqual(ends[5], no)
  })

  it('waits one day for all the payments that were dropped together', async () => {
    const pool = await poolOf()
    const chain = pool.fake.chain('litecoin')
    const wallet = pool.funding('litecoin')
    // Each spends one of the four coins:
    for (let i = 0; i < 4; ++i) {
      await pool.clock.run(
        pool.pay('litecoin', { nativeAmount: '249000000000' })
      )
    }
    assert.equal(new Set(chain.txs.flatMap(({ coins }) => coins)).size, 4)
    for (const { txid } of [...chain.txs].reverse()) chain.drop(txid)
    await pool.clock.run(pool.engine.resync(wallet.id))
    await pool.clock.pass(MINUTES)
    const ends: Array<string | undefined> = []
    const next = { nativeAmount: '249000000000' }
    for (let i = 0; i < 10; ++i) {
      ends.push(await pool.clock.run(codeOf(pool.pay('litecoin', next))))
      await pool.clock.pass(4 * HOURS)
    }
    assert.deepEqual(ends.slice(0, 6), Array(6).fill('wallets loading'))
    assert.deepEqual(ends.slice(7), ['done', 'done', 'done'])
  })

  it('waits no longer when other payments go on meanwhile', async () => {
    const pool = await poolOf()
    const chain = pool.fake.chain('litecoin')
    const all = { nativeAmount: '900000000000' }
    const { txid } = await pool.clock.run(pool.pay('litecoin', all))
    chain.drop(txid)
    await pool.clock.run(pool.engine.resync('litecoinFunding'))
    // A larger coin comes in, which each small payment takes:
    chain.add('litecoinFundingAddress', null, BigInt(5e11))
    await pool.clock.pass(MINUTES)
    const large = { nativeAmount: '1200000000000' }
    const refused = await pool.clock.run(codeOf(pool.pay('litecoin', large)))
    assert.equal(refused, 'wallets loading')
    for (let i = 0; i < 5; ++i) {
      await pool.clock.run(pool.pay('litecoin'))
      await pool.clock.pass(5 * HOURS)
    }
    await pool.clock.run(pool.pay('litecoin', large))
  })

  it('spends no coin twice, whatever the wallet forgot', async () => {
    const { pool, wallet } = await duePool()
    const start = BigInt(1e12)
    pool.startJobs()
    for (let i = 0; i < 12; ++i) {
      await pool.clock.run(pool.pay('litecoin'))
      await pool.clock.pass(17 * MINUTES)
      if (i % 4 === 0) wallet.frozen = 'all'
    }
    assert.ok(resyncs(pool) >= 2)
    const { txs } = pool.fake.chain('litecoin')
    const spent = txs.flatMap(({ coins }) => coins)
    assert.equal(new Set(spent).size, spent.length)
    assert.equal(pool.sent('litecoin').length, 13)
    assert.equal(pool.ledger.state.open.size, 0)
    const out = txs.reduce((sum, tx) => sum + tx.amount + tx.fee, BigInt(0))
    assert.equal(onChain(pool), String(start - out))
  })

  it('has its balance told as unknown, and never as too low', async () => {
    const pool = await poolOf()
    const wallet = pool.funding('litecoin')
    const service = await openService(pool)
    for (const route of ['GET /budget', 'GET /wallets']) {
      // It begins between the look at the wallet and the one at its balance:
      pool.fake.onCall = call => {
        if (call !== 'balanceMap') return
        wallet.ratio = 0
        wallet.balances = new Map()
      }
      const { body } = await service.run(route)
      const [told] = body.balances ?? body
      assert.equal(told.nativeAmount, null)
      assert.notEqual(told.belowFloor, true)
      assert.notEqual(told.synced, true)
      pool.fake.onCall = () => {}
      pool.fake.pollAll()
    }
  })

  it('is not in the way of a stop', async () => {
    const { pool } = await duePool()
    pool.stopping.begin()
    await pool.clock.run(pool.spender.refreshFunding())
    assert.equal(resyncs(pool), 0)
  })
})
