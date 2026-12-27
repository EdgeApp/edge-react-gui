import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import { RequestRefused, Requests } from './requests'
import type { Fault } from './test/fakeEngine'
import { codeOf, Pool, RUN } from './test/helpers'

const open: Pool[] = []

async function poolOf(...plugins: string[]): Promise<Pool> {
  const pool = await Pool.open(undefined, plugins)
  open.push(pool)
  return pool
}

afterEach(async () => {
  for (const pool of open.splice(0)) await pool.close()
})

const ORDER = { key: 'fund:one', address: 'payee', nativeAmount: '5000' }
const FAILED: Fault = {
  how: 'refuse',
  status: 502,
  code: 'BROADCAST_FAILED',
  message: 'It failed'
}

/** Every way that a body can differ. */
const OTHERS = [
  { address: 'another' },
  { nativeAmount: '5001' },
  { currency: 'sol-usdc' },
  { run: null },
  { run: { ...RUN, runId: 'run-2' } },
  { run: { ...RUN, surface: 'another' } }
]

describe('requests', () => {
  it('joins the same request at once, and refuses another body', async () => {
    const pool = await poolOf('solana')
    const work = [pool.pay('solana', ORDER), pool.pay('solana', ORDER)]
    for (const other of OTHERS) {
      await assert.rejects(
        pool.pay('solana', { ...ORDER, ...other }),
        (error: unknown) =>
          error instanceof RequestRefused &&
          error.code === 'request id reused' &&
          error.intentId === undefined
      )
    }
    const [one, two] = await pool.clock.run(Promise.all(work))
    assert.deepEqual(one, two)
    assert.equal(pool.sent('solana').length, 1)
  })

  it('answers from the ledger after the end, and after a restart', async () => {
    const pool = await poolOf('solana')
    const first = await pool.clock.run(pool.pay('solana', ORDER))
    const calls = pool.fake.calls.length
    for (const restarted of [false, true]) {
      if (restarted) pool.restartService()
      assert.deepEqual(await pool.pay('solana', ORDER), first)
      // The order of a body's fields is no difference:
      const { surface, scenario, lane, runId } = RUN
      assert.deepEqual(
        await pool.pay('solana', {
          ...ORDER,
          run: { surface, scenario, lane, runId }
        }),
        first
      )
      for (const other of OTHERS) {
        assert.equal(
          await codeOf(pool.pay('solana', { ...ORDER, ...other })),
          'request id reused'
        )
      }
    }
    assert.equal(pool.fake.calls.length, calls)
  })

  it('joins a failure too, and then takes the request as a first one', async () => {
    const pool = await poolOf('solana')
    pool.fake.rates.set('solana', 0)
    assert.deepEqual(
      await pool.clock.run(
        Promise.all([
          codeOf(pool.pay('solana', ORDER)),
          codeOf(pool.pay('solana', ORDER))
        ])
      ),
      ['no price', 'no price']
    )
    assert.equal(pool.fake.count('ratesQuery'), 1)
    pool.fake.rates.set('solana', 1)
    // Nothing moved, so the key is free for another body as well:
    await pool.clock.run(pool.pay('solana', { ...ORDER, address: 'another' }))
    assert.deepEqual(
      pool.sent('solana').map(({ to }) => to),
      ['another']
    )
  })

  it('refuses an unresolved one, and makes a voided one again', async () => {
    const pool = await poolOf('solana')
    pool.fake.next('broadcastTx', FAILED, FAILED, FAILED)
    assert.equal(
      await pool.clock.run(codeOf(pool.pay('solana', ORDER))),
      'unresolved'
    )
    const { id } = pool.lines().pop()
    await assert.rejects(
      pool.pay('solana', ORDER),
      (error: unknown) =>
        error instanceof RequestRefused &&
        error.code === 'unresolved' &&
        error.intentId === id
    )
    assert.equal(
      await codeOf(pool.pay('solana', { ...ORDER, address: 'another' })),
      'request id reused'
    )
    pool.ledger.append({ kind: 'void', intent: id, reason: 'settled' })
    await pool.clock.run(pool.pay('solana', ORDER))
    assert.equal(pool.sent('solana').length, 1)
  })

  it('makes a fee-coin top-up once, whichever run asks', async () => {
    const pool = await poolOf('solana')
    const order = { ...ORDER, purpose: 'feeCoinTopUp' } as const
    const first = await pool.clock.run(pool.pay('solana', order))
    const run = { ...RUN, runId: 'run-2' }
    assert.deepEqual(await pool.pay('solana', { ...order, run }), first)
    assert.equal(pool.sent('solana').length, 1)
  })

  it('serves any request with an answer of its own', async () => {
    const requests = new Requests()
    let made = 0
    const once = async (past?: string): Promise<string> =>
      await requests.once(
        'lease:1',
        { chain: 'base' },
        {
          replay: () => past,
          make: async () => `made ${++made}`
        }
      )
    assert.deepEqual(await Promise.all([once(), once()]), ['made 1', 'made 1'])
    assert.equal(await once('from before'), 'from before')
    assert.equal(await once(), 'made 2')
  })
})
