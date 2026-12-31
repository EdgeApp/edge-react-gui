import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { inspect } from 'node:util'

import { STATUSES } from '../fundPool/server'
import { statusOf } from './errors'
import {
  type FundAsk,
  type GoOn,
  labelOf,
  type LeaseAsk,
  openPool,
  PoolBlocked,
  type PoolClient,
  PoolFault,
  type PoolRoute,
  type RecordAsk,
  type RecoverAsk
} from './pool'
import { forgetAll, hide } from './redact'
import { WRONG_PIN } from './test/fakeMason'
import {
  closingFakePools,
  type FakePool,
  type FakeReply,
  POOL_WORDS,
  refusedWith
} from './test/fakePool'

const openFake = closingFakePools()
afterEach(() => {
  forgetAll()
})

const RUN = {
  runId: 'run-1',
  lane: 'lane-1',
  scenario: 'scenario-1',
  surface: 'ios'
}
const FUND: FundAsk = {
  requestId: 'request-1',
  currency: 'litecoin',
  address: 'body-address-0001',
  nativeAmount: '100000',
  ...RUN
}
const LEASE: LeaseAsk = {
  requestId: 'request-2',
  chain: 'ripple',
  ttlMinutes: 60,
  ...RUN
}
const RECOVER: RecoverAsk = {
  folder: 'folder-1',
  keys: [
    { name: 'key-1', walletType: 'wallet:litecoin', wif: 'a-made-up-wif' }
  ],
  ...RUN
}
const RECORD: RecordAsk = {
  kind: 'send',
  currency: 'litecoin',
  nativeAmount: '1',
  txid: 'txid1',
  feeNative: '1',
  ...RUN
}

/** What the service answers beside that, which the client leaves out. */
const MORE = { nativeAmount: '5', purpose: 'fund', spent: 1, recovered: false }

const PAID = { id: 'intent-1', txid: 'txid1', feeUsd: 0.01 }
const LENT = {
  leaseId: 'lease-1',
  walletType: 'wallet:ripple',
  address: 'spend-wallet',
  importText: 'the seed words of a spend wallet',
  expiresAt: '2026-12-13T17:00:00.000Z',
  topUp: null
}
const RETURNED = [{ txid: 'txid2', feeUsd: 0.02 }]
const RECOVERY = {
  results: [
    {
      name: 'key-1',
      outcome: 'failed',
      reason: 'sent, not confirmed',
      sent: [
        {
          currency: 'ripple',
          nativeAmount: '5',
          txid: 'txid2',
          feeNative: '3',
          feeUsd: 0.02
        }
      ],
      dust: [{ currency: 'ripple', nativeAmount: null }]
    }
  ]
}
const TOTAL = { remaining: 59 }
const BUDGET = {
  day: TOTAL,
  month: TOTAL,
  balances: [{ currency: 'litecoin', belowFloor: null }],
  ranToday: [{ lane: 'lane-1', surface: 'ios' }],
  unresolved: [{ id: 'intent-1', currency: 'litecoin', nativeAmount: '1' }],
  engine: { state: 'ready' }
}
const ENTRY = { feeUsd: 0.01, spreadUsd: 0 }

/** Each route's answer, and a call of it. */
const ROUTES: Record<
  PoolRoute,
  { body: unknown; call: (pool: PoolClient) => Promise<unknown> }
> = {
  fund: { body: PAID, call: async pool => await pool.fund(FUND) },
  lease: { body: LENT, call: async pool => await pool.lease(LEASE) },
  release: {
    body: { returned: RETURNED },
    call: async pool => await pool.release('lease-1')
  },
  recover: { body: RECOVERY, call: async pool => await pool.recover(RECOVER) },
  budget: { body: BUDGET, call: async pool => await pool.budget() },
  record: { body: ENTRY, call: async pool => await pool.record(RECORD) }
}
const NAMES = Object.keys(ROUTES) as PoolRoute[]

const bodiesOf = (fake: FakePool): any[] =>
  fake.asked.map(({ body }) => (body === '' ? undefined : JSON.parse(body)))

/** The error of a call that has to fail, which quotes nothing it may not. */
async function failureOf(
  fake: FakePool,
  work: Promise<unknown>
): Promise<PoolBlocked | PoolFault> {
  const error = await work.then(
    () => assert.fail('It did not fail'),
    (error: unknown) => error
  )
  assert.ok(error instanceof PoolBlocked || error instanceof PoolFault)
  const { url, pin, key } = fake.options
  for (const secret of [
    ...[url, new URL(url).host, '127.0.0.1', pin, key, POOL_WORDS],
    ...[FUND.address, 'a-made-up-wif', LENT.importText]
  ]) {
    assert.ok(!inspect(error).includes(secret), `it holds ${secret}`)
  }
  return error
}

/** Asks a route that answers so, and tells how it failed and how long it took. */
async function failing(
  route: PoolRoute,
  ...replies: FakeReply[]
): Promise<{
  fake: FakePool
  error: PoolBlocked | PoolFault
  minutes: number
}> {
  const fake = await openFake()
  fake.answer(route, ...replies)
  const error = await failureOf(
    fake,
    ROUTES[route].call(openPool(fake.options))
  )
  return { fake, error, minutes: fake.clock.elapsed() / 60_000 }
}

describe('a call of the pool', () => {
  it('answers each route, asked with the key and the whole body', async () => {
    const fake = await openFake()
    const pool = openPool(fake.options)
    for (const route of NAMES) {
      fake.answer(route, {
        body: { ...MORE, ...(ROUTES[route].body as object) }
      })
    }
    assert.deepEqual(await pool.fund(FUND), PAID)
    assert.deepEqual(await pool.lease(LEASE), LENT)
    assert.deepEqual(await pool.release('lease-1'), RETURNED)
    assert.deepEqual(await pool.recover(RECOVER), RECOVERY)
    assert.deepEqual(await pool.budget(), BUDGET)
    assert.deepEqual(await pool.record(RECORD), { state: 'entered', ...ENTRY })
    assert.deepEqual(
      fake.asked.map(({ route }) => route),
      [
        'POST /fund',
        'POST /lease',
        'POST /release',
        'POST /recover',
        'GET /budget',
        'POST /record'
      ]
    )
    assert.deepEqual(bodiesOf(fake), [
      FUND,
      LEASE,
      { leaseId: 'lease-1' },
      RECOVER,
      undefined,
      RECORD
    ])
    for (const { authorization } of fake.asked) {
      assert.equal(authorization, `Bearer ${fake.options.key}`)
    }
    assert.equal(fake.connections(), 6)
  })

  it('waits as long as the README says', async () => {
    const fake = await openFake()
    const pool = openPool(fake.options)
    for (const route of NAMES) {
      fake.answer(route, { body: ROUTES[route].body })
      await ROUTES[route].call(pool)
    }
    await pool.release('lease-1', 3)
    assert.deepEqual(fake.limits, [19, 25, 30, 50, 2, 2, 70])
  })

  it('hides the address, the pin, the key and a lent key', async () => {
    const fake = await openFake()
    fake.answer('lease', { body: { ...LENT, address: 7 } })
    const { url, pin, key } = fake.options
    const pool = openPool(fake.options)
    for (const secret of [url, new URL(url).host, '127.0.0.1', pin, key]) {
      assert.equal(hide(secret), '<hidden>')
    }
    // Also from an answer that does not fit:
    const error = await failureOf(fake, pool.lease(LEASE))
    assert.equal(statusOf(error), 'harness-error')
    assert.equal(hide(LENT.importText), '<hidden>')
  })
})

describe('the pin', () => {
  it('that is wrong blocks, and the server heard no request', async () => {
    const fake = await openFake()
    const pool = openPool({ ...fake.options, pin: WRONG_PIN })
    for (const begin of [false, true]) {
      const error = await failureOf(
        fake,
        begin ? pool.beginRelease('lease-1') : pool.fund(FUND)
      )
      assert.equal(statusOf(error), 'blocked')
      assert.match(error.message, /certificate does not match the pin$/)
      assert.ok(!error.message.includes(WRONG_PIN))
      assert.equal(error.failure.isDown, true)
      assert.equal(error.failure.mayHavePaid, false)
    }
    const other = openPool({ ...fake.options, pin: WRONG_PIN })
    await failureOf(fake, other.beginRelease('lease-1'))
    await failureOf(fake, other.budget())
    // The right one is heard, after the first call of each of those two, whose
    // second call did not even connect:
    fake.answer('budget', { body: BUDGET })
    await openPool(fake.options).budget()
    assert.equal(fake.asked.length, 1)
    assert.equal(fake.connections(), 3)
  })
})

describe('a lost answer', () => {
  it('is asked for again with the same body', async () => {
    const lost: FakeReply[] = [
      'drop',
      'cut',
      { status: 408, text: '' },
      { status: 502, text: '<html>' },
      refusedWith('internal error', 500)
    ]
    const fake = await openFake()
    fake.answer('fund', ...lost, { body: PAID })
    assert.deepEqual(await openPool(fake.options).fund(FUND), PAID)
    assert.deepEqual(
      bodiesOf(fake),
      [...lost, PAID].map(() => FUND)
    )
    assert.equal(fake.clock.elapsed(), lost.length * 10_000)
  })

  it('is asked for no later than 5 minutes after the first one', async () => {
    const { fake, error, minutes } = await failing('fund', 'drop')
    assert.equal(statusOf(error), 'blocked')
    assert.match(error.message, /^the fund pool is down: fund: \w/)
    assert.equal(error.failure.mayHavePaid, true)
    assert.equal(fake.asked.length, 31)
    assert.equal(minutes, 5)
  })

  it('that took the whole limit is asked for once more', async () => {
    const { fake, error } = await failing('fund', 'hang')
    assert.equal(
      error.message,
      'the fund pool is down: fund: no answer in 19 minutes'
    )
    assert.deepEqual(bodiesOf(fake), [FUND, FUND])
  })

  it('begins a new wait once the service has answered in between', async () => {
    const fake = await openFake()
    const busy = Array.from({ length: 7 }, () => refusedWith('busy'))
    fake.answer('fund', 'drop', ...busy, 'drop', { body: PAID })
    const pool = openPool(fake.options)
    assert.deepEqual(await pool.fund(FUND), PAID)
    assert.equal(fake.clock.elapsed(), 7 * 60_000 + 20_000)
    // An answer that is a loss itself does not:
    const { minutes } = await failing(
      ...['fund' as const, refusedWith('internal error', 500)]
    )
    assert.equal(minutes, 5)
  })

  it('of its engine begins a new wait once it was there in between', async () => {
    const away = refusedWith('engine unavailable', 503)
    const busy = refusedWith('busy', 409)
    const fake = await openFake()
    fake.answer('budget', away, ...Array(7).fill(busy), away, { body: BUDGET })
    await openPool(fake.options).budget()
    assert.equal(fake.asked.length, 10)
    // An `internal error` says nothing of the engine:
    const broken = refusedWith('internal error', 500)
    const { error, minutes } = await failing(
      'budget',
      ...Array(40).fill([away, broken]).flat()
    )
    assert.equal(error.failure.isDown, true)
    assert.ok(minutes < 6)
  })

  it("of a service that is not there names Node's code, and paid nothing", async () => {
    const fake = await openFake()
    await fake.stop()
    const error = await failureOf(fake, openPool(fake.options).fund(FUND))
    assert.equal(error.message, 'the fund pool is down: fund: ECONNREFUSED')
    assert.equal(error.failure.mayHavePaid, false)
  })
})

describe('a code', () => {
  /** What becomes of a call that gets a code every time. */
  type End = [status: string, asked: number, minutes: number, isDown: boolean]
  const again: End = ['blocked', 16, 15, false]
  const unavailable: End = ['blocked', 6, 5, true]
  const down: End = ['blocked', 1, 0, true]
  const blocked: End = ['blocked', 1, 0, false]
  const fault: End = ['harness-error', 1, 0, false]
  const ENDS: Record<keyof typeof STATUSES, End> = {
    'bad request': fault,
    'request id reused': fault,
    'bad key': down,
    'no route': fault,
    'unknown lease': fault,
    'already recorded': fault,
    'blocked: no free spend wallet': again,
    'blocked: payment amount': blocked,
    'blocked: pool budget': blocked,
    'blocked: pool funds': blocked,
    'lease over': blocked,
    'wallet on hold': again,
    'too large': fault,
    'refused by the engine': blocked,
    unresolved: blocked,
    busy: again,
    'engine unavailable': unavailable,
    'ledger unavailable': down,
    'no price': again,
    stopping: unavailable,
    'wallets loading': again
  }
  const endOf = async (route: PoolRoute, code: string): Promise<End> => {
    const status = STATUSES[code as keyof typeof STATUSES]
    const { fake, error, minutes } = await failing(
      route,
      refusedWith(code, status, 'intent-9')
    )
    assert.equal(error.failure.code, code)
    assert.equal(error.failure.route, route)
    assert.ok(error.message.includes(code), error.message)
    return [statusOf(error), fake.asked.length, minutes, error.failure.isDown]
  }

  it('is asked again, blocks or is a harness error, as its row says', async () => {
    for (const [code, end] of Object.entries(ENDS)) {
      assert.deepEqual(await endOf('release', code), end, code)
    }
  })

  it('has rows of their own for some routes', async () => {
    assert.deepEqual(await endOf('fund', 'unresolved'), again)
    assert.deepEqual(await endOf('fund', 'request id reused'), fault)
    assert.deepEqual(await endOf('recover', 'request id reused'), again)
    assert.deepEqual(await endOf('recover', 'unresolved'), blocked)
    assert.deepEqual(await endOf('recover', 'bad request'), fault)
    // The one new lease that it asks for ends so, too:
    assert.deepEqual(await endOf('lease', 'lease over'), [
      'blocked',
      2,
      0,
      false
    ])
    assert.deepEqual(
      await endOf('lease', 'blocked: no free spend wallet'),
      again
    )
  })

  it('tells the payment of an unresolved, and whether one may be made', async () => {
    const open = await failing(
      'fund',
      refusedWith('unresolved', 502, 'intent-9')
    )
    assert.equal(open.error.failure.id, 'intent-9')
    assert.equal(open.error.failure.mayHavePaid, true)

    const refused = refusedWith('blocked: pool budget')
    const { error } = await failing('fund', refusedWith('busy', 503), refused)
    assert.equal(error.failure.mayHavePaid, false)
    // One lost answer, and it is not known, whatever comes later:
    const lost = await failing('fund', 'drop', refused)
    assert.equal(lost.error.failure.code, 'blocked: pool budget')
    assert.equal(lost.error.failure.mayHavePaid, true)
  })

  it('is waited out until a wallet is free', async () => {
    const fake = await openFake()
    const none = refusedWith('blocked: no free spend wallet')
    fake.answer('lease', none, none, { body: LENT })
    assert.deepEqual(await openPool(fake.options).lease(LEASE), LENT)
    assert.deepEqual(bodiesOf(fake), [LEASE, LEASE, LEASE])
    assert.equal(fake.clock.elapsed(), 120_000)
  })

  it('is not asked again once nobody waits for the payment', async () => {
    const fake = await openFake()
    fake.answer('fund', refusedWith('busy'))
    const pool = openPool(fake.options)
    let isOver = false
    const goOn = (): void => {
      if (isOver) throw new Error('The scenario has ended')
    }
    fake.onAsked = () => {
      isOver = fake.asked.length === 2
    }
    await assert.rejects(pool.fund(FUND, goOn), /has ended/)
    assert.equal(fake.asked.length, 2)
    // And not a first time:
    await assert.rejects(pool.fund(FUND, goOn), /has ended/)
    assert.equal(fake.asked.length, 2)
  })

  it('ends each call that repeats once its caller wants no more', async () => {
    const calls: Record<string, (pool: PoolClient, goOn: GoOn) => unknown> = {
      lease: async (pool, goOn) => await pool.lease(LEASE, goOn),
      recover: async (pool, goOn) => await pool.recover(RECOVER, goOn),
      budget: async (pool, goOn) => await pool.budget(goOn),
      record: async (pool, goOn) => await pool.record(RECORD, goOn)
    }
    for (const [route, call] of Object.entries(calls)) {
      for (const reply of ['drop', refusedWith('busy')] as FakeReply[]) {
        const fake = await openFake()
        fake.answer(route as PoolRoute, reply)
        const until = fake.clock.elapsed() + 3 * 60_000
        const goOn = (): void => {
          if (fake.clock.elapsed() > until) throw new Error('It is over')
        }
        const pool = openPool(fake.options)
        await assert.rejects(async () => await call(pool, goOn), /It is over/)
        // The first request, and each that began in the 3 minutes:
        assert.equal(fake.asked.length, reply === 'drop' ? 19 : 4, route)
      }
    }
  })

  it('that nobody knows is a harness error, and is not quoted', async () => {
    for (const reply of [
      refusedWith('odd-code-0001', 409),
      refusedWith('constructor', 409),
      { status: 404, text: 'odd-code-0001' }
    ]) {
      const { error } = await failing('fund', reply)
      assert.equal(statusOf(error), 'harness-error')
      assert.match(error.message, /status \d+ with no known code$/)
      assert.equal(error.failure.mayHavePaid, true)
    }
    const { error } = await failing('fund', { status: 200, text: 'not json' })
    assert.equal(
      error.message,
      'the fund pool answered fund: something that does not fit'
    )
  })
})

describe('a name for the pool', () => {
  it('has 200 characters at most, each of them whole', () => {
    assert.equal(labelOf('a/b#c'), 'a/b#c')
    const long = `${'x'.repeat(199)}\u{1F468}y`
    assert.equal(labelOf(long), `${'x'.repeat(199)}\u{1F468}`)
  })
})

describe('a lease that is over, or with an unresolved top-up', () => {
  const unresolved = refusedWith('unresolved', 502)
  const over = refusedWith('lease over')

  it('is asked for once more, and then once anew', async () => {
    for (const second of [over, unresolved]) {
      const fake = await openFake()
      fake.answer('lease', unresolved, second, { body: LENT })
      assert.deepEqual(await openPool(fake.options).lease(LEASE), LENT)
      assert.deepEqual(bodiesOf(fake), [
        LEASE,
        LEASE,
        { ...LEASE, requestId: 'request-2-2' }
      ])
      assert.equal(fake.clock.elapsed(), 60_000)
    }
  })

  it('is the same lease when the repeat says so', async () => {
    const fake = await openFake()
    fake.answer('lease', unresolved, { body: LENT })
    assert.deepEqual(await openPool(fake.options).lease(LEASE), LENT)
    assert.equal(fake.asked.length, 2)
  })

  it('is asked for anew at once when it is over already', async () => {
    const fake = await openFake()
    fake.answer('lease', over, { body: LENT })
    assert.deepEqual(await openPool(fake.options).lease(LEASE), LENT)
    assert.deepEqual(bodiesOf(fake), [
      LEASE,
      { ...LEASE, requestId: 'request-2-2' }
    ])
    assert.equal(fake.clock.elapsed(), 0)
  })

  it('is blocked when the new one ends so too', async () => {
    const { fake, error } = await failing('lease', unresolved)
    assert.equal(statusOf(error), 'blocked')
    assert.equal(error.failure.code, 'unresolved')
    assert.equal(fake.asked.length, 3)
  })
})

describe('a record', () => {
  it('tells an entry that is there, refused for good or not made yet', async () => {
    const fake = await openFake()
    const pool = openPool(fake.options)
    fake.answer('record', refusedWith('already recorded'))
    assert.deepEqual(await pool.record(RECORD), { state: 'already recorded' })
    fake.answer('record', refusedWith('bad request', 400))
    assert.deepEqual(await pool.record(RECORD), {
      state: 'refused',
      code: 'bad request'
    })
    fake.answer('record', refusedWith('unresolved', 409, 'intent-9'))
    assert.deepEqual(await pool.record(RECORD), {
      state: 'waiting',
      code: 'unresolved',
      id: 'intent-9'
    })
    assert.equal(fake.asked.length, 3)
  })
})

describe('a service that is down', () => {
  it('is asked no more, by any caller of the client', async () => {
    const fake = await openFake()
    const pool = openPool(fake.options)
    fake.answer('budget', refusedWith('ledger unavailable', 503))
    const first = await failureOf(fake, pool.budget())
    assert.equal(
      first.message,
      'the fund pool is down: budget: ledger unavailable'
    )
    for (const route of NAMES) {
      const error = await failureOf(fake, ROUTES[route].call(pool))
      assert.equal(error.message, first.message)
      assert.deepEqual(error.failure, {
        route,
        code: 'ledger unavailable',
        mayHavePaid: false,
        isDown: true
      })
    }
    await failureOf(fake, pool.beginRelease('lease-1'))
    assert.equal(fake.asked.length, 1)
  })

  it('is asked no more by a call that waits meanwhile', async () => {
    const fake = await openFake()
    fake.answer('fund', refusedWith('busy', 503))
    fake.answer('lease', refusedWith('bad key', 401))
    // Another scenario's call, while this one pauses:
    const pool = openPool({
      ...fake.options,
      sleep: async () => {
        await failureOf(fake, pool.lease(LEASE))
      }
    })
    const error = await failureOf(fake, pool.fund(FUND))
    assert.equal(error.message, 'the fund pool is down: lease: bad key')
    assert.deepEqual(
      fake.asked.map(({ route }) => route),
      ['POST /fund', 'POST /lease']
    )
  })
})

describe('a release that is begun', () => {
  it('tells when it is written, and waits for no answer', async () => {
    const fake = await openFake()
    const pool = openPool(fake.options)
    const heard = new Promise<void>(resolve => {
      fake.onAsked = () => {
        resolve()
      }
    })
    // Its limit is no more, so nothing ends it:
    fake.answer('release', 'hang')
    await pool.beginRelease('lease-1')
    await heard
    assert.equal(pool.openReturns(), 1)
    assert.deepEqual(bodiesOf(fake), [{ leaseId: 'lease-1' }])
    fake.answer('budget', { body: BUDGET })
    await pool.budget()
  })

  it('ends nothing when it fails later', async () => {
    const fake = await openFake()
    const pool = openPool(fake.options)
    for (const reply of [
      'drop',
      refusedWith('ledger unavailable', 503)
    ] as FakeReply[]) {
      fake.answer('release', reply)
      await pool.beginRelease('lease-1')
      await new Promise(resolve => setTimeout(resolve, 50))
      assert.equal(pool.openReturns(), 0)
      fake.answer('budget', { body: BUDGET })
      await pool.budget()
    }
    assert.equal(fake.asked.length, 4)
  })

  it('is blocked when it cannot be written, and tried once', async () => {
    const fake = await openFake()
    await fake.stop()
    const pool = openPool(fake.options)
    const error = await failureOf(fake, pool.beginRelease('lease-1'))
    assert.equal(statusOf(error), 'blocked')
    assert.equal(
      error.message,
      'the fund pool did not take release: ECONNREFUSED'
    )
    assert.equal(error.failure.isDown, false)
    assert.equal(fake.clock.elapsed(), 0)
  })

  it('does not go out with a key that no header carries', async () => {
    const fake = await openFake()
    const pool = openPool({ ...fake.options, key: 'a-key-with\na-line' })
    const error = await failureOf(fake, pool.beginRelease('lease-1'))
    assert.match(error.message, /ERR_INVALID_CHAR$/)
    assert.equal(error.failure.mayHavePaid, false)
    assert.deepEqual(fake.asked, [])
  })
})

it('uses real time unless told otherwise', async () => {
  const fake = await openFake()
  const { url, pin, key } = fake.options
  fake.answer('budget', { body: BUDGET })
  assert.deepEqual(await openPool({ url, pin, key }).budget(), BUDGET)
})
