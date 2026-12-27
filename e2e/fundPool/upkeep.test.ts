import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { OwnError } from './errors'
import {
  broadcastFailed,
  closingPools,
  type Pool,
  TestClock
} from './test/helpers'
import { SessionKeeper, Upkeep } from './upkeep'

const MINUTES = 60 * 1000
const NOON = '2026-12-10T12:00:00.000Z'

const openPool = closingPools()

const poolOf = async (...plugins: string[]): Promise<Pool> =>
  await openPool(NOON, plugins)

describe('upkeep', () => {
  it('runs each job at start and then every five minutes, until stopped', async () => {
    const clock = new TestClock(NOON)
    const upkeep = new Upkeep(clock, () => {})
    const at: number[] = []
    upkeep.start('job', async () => {
      at.push((clock.now().getTime() - Date.parse(NOON)) / MINUTES)
    })
    await clock.pass(11 * MINUTES)
    assert.deepEqual(at, [0, 5, 10])
    upkeep.stop()
    upkeep.start('late', async () => {
      at.push(-1)
    })
    await clock.pass(11 * MINUTES)
    assert.deepEqual(at, [0, 5, 10])
  })

  it('never overlaps a job with itself, nor holds another one back', async () => {
    const clock = new TestClock(NOON)
    const upkeep = new Upkeep(clock, () => {})
    let slow = 0
    let most = 0
    let begun = 0
    let quick = 0
    upkeep.start('slow', async () => {
      begun += 1
      slow += 1
      most = Math.max(most, slow)
      await new Promise<void>(resolve => {
        clock.after(12 * MINUTES, resolve)
      })
      slow -= 1
    })
    upkeep.start('quick', async () => {
      quick += 1
    })
    await clock.pass(14 * MINUTES)
    assert.deepEqual([begun, quick], [1, 3])
    // It ended at minute 12, so its next time is minute 15:
    await clock.pass(2 * MINUTES)
    assert.deepEqual([begun, quick, most], [2, 4, 1])
    upkeep.stop()
  })

  it('logs a job that fails, and runs it again', async () => {
    const clock = new TestClock(NOON)
    const logs: string[] = []
    const upkeep = new Upkeep(clock, line => logs.push(line))
    // The words of another's error could quote a value:
    const errors = [new OwnError('no engine'), new Error('a secret')]
    upkeep.start('job', async () => {
      const error = errors.shift()
      if (error != null) throw error
    })
    await clock.pass(6 * MINUTES)
    assert.equal(logs[0], 'job failed: no engine')
    assert.match(
      logs[1],
      /^job failed: An unforeseen Error at upkeep\.test\.ts/
    )
    assert.ok(!logs.join().includes('a secret'))
    await clock.pass(5 * MINUTES)
    assert.equal(logs.length, 2)
    upkeep.stop()
  })

  it('keeps the session, and a failed touch stops nothing', async () => {
    const pool = await poolOf('litecoin')
    const keeper = new SessionKeeper(pool.engine, pool.clock)
    assert.equal(keeper.lastTouch, undefined)
    pool.fake.next('saveTx', { how: 'hang' })
    await pool.clock.run(pool.pay('litecoin'))
    pool.logs.length = 0

    pool.fake.next('touch', { how: 'hang' })
    const start = pool.clock.now().toISOString()
    const upkeep = new Upkeep(pool.clock, line => pool.logs.push(line))
    upkeep.start('touch', async () => {
      await keeper.touch()
    })
    upkeep.start('open payments', async () => {
      await pool.spender.reconcile()
    })
    await pool.clock.pass(MINUTES)
    assert.deepEqual(keeper.lastTouch, { at: start, ok: false })
    assert.match(pool.logs.join(), /^touch failed: .*passed its limit$/)
    assert.equal(pool.kinds().pop(), 'saved')

    await pool.clock.pass(5 * MINUTES)
    assert.match(JSON.stringify(keeper.lastTouch), /"ok":true/)
    assert.equal(pool.fake.count('touch'), 2)
    upkeep.stop()
  })

  it('leaves a payment with no txid for a person, however often it runs', async () => {
    const pool = await poolOf('solana', 'litecoin')
    const failed = broadcastFailed('work, then fail')
    pool.fake.next('broadcastTx', failed, failed, failed)
    await pool.clock.run(pool.pay('solana').catch(() => {}))
    const upkeep = new Upkeep(pool.clock, () => {})
    upkeep.start('open payments', async () => {
      await pool.spender.reconcile()
    })
    await pool.clock.pass(60 * MINUTES)
    assert.equal(pool.fake.count('getTransactions'), 0)
    assert.equal(pool.fake.count('broadcastTx'), 3)
    const [waiting] = pool.ledger.state.open.values()
    assert.equal(waiting.line.chain, 'solana')
    // A person looks at the chain and settles it:
    const [{ txid }] = pool.sent('solana')
    pool.ledger.append({ kind: 'sent', intent: waiting.line.id, txid })
    await pool.clock.pass(5 * MINUTES)
    assert.equal(pool.ledger.state.open.size, 0)
    upkeep.stop()
  })
})
