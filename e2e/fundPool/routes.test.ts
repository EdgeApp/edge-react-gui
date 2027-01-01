// Each route over real TLS, with the answers and codes its callers rely on.

import assert from 'node:assert/strict'
import { chmodSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { dayCap, MONTH_CAP } from './budget'
import type { Fault } from './test/fakeEngine'
import {
  broadcastFailed,
  closingPools,
  DAY,
  NOON,
  type Pool,
  RUN
} from './test/helpers'
import { closingServices, type Reply, type Service } from './test/service'

const MINUTES = 60 * 1000

const openService = closingServices()
const openPool = closingPools()

async function serve(plugins: string[], start = NOON): Promise<Service> {
  const pool = await openPool(start, plugins)
  pool.fake.tokens.set('base base-usdcId', { code: 'USDC', decimals: 6 })
  pool.fake.rates.set('base base-usdcId', 1)
  return await openService(pool)
}

/** The service again on the same ledger, as after a crash. */
async function restart(service: Service): Promise<Service> {
  service.pool.restartService()
  return await openService(service.pool)
}

let counter = 0

const fundBody = (over: object = {}): Record<string, unknown> => ({
  requestId: `request-${++counter}`,
  currency: 'litecoin',
  address: `payee${counter}`,
  nativeAmount: '100000',
  ...RUN,
  ...over
})

const recordBody = (over: object = {}): Record<string, unknown> => ({
  kind: 'send',
  currency: 'litecoin',
  txid: `recorded${++counter}`,
  nativeAmount: '100000',
  feeNative: '1000',
  ...RUN,
  ...over
})

const codeOf = ({ status, body }: Reply): [number, string] => [
  status,
  body.code
]

/** The statuses of requests made at once, in either order. */
const statusesOf = (replies: Reply[]): string[] =>
  replies.map(({ status }) => String(status)).sort((a, b) => (a < b ? -1 : 1))

const failed = broadcastFailed()

/** Fees and spreads of the past, in micro-dollars. */
function spend(pool: Pool, micros: number, day = DAY): void {
  pool.ledger.append({
    kind: 'record',
    day,
    what: 'send',
    chain: 'litecoin',
    pluginId: 'litecoin',
    currency: 'litecoin',
    tokenId: null,
    nativeAmount: '1',
    feeNative: '1',
    feeMicros: micros,
    spreadMicros: 0,
    received: null,
    run: null,
    txid: `past${++counter}`
  })
}

/** Nothing was signed or sent, and nothing is still counted. */
function assertNothingSent(pool: Pool, broadcasts = 0): void {
  assert.equal(pool.fake.count('broadcastTx'), broadcasts)
  assert.equal(pool.budget.totals(DAY).day.reserved, 0)
}

describe('POST /fund', () => {
  it('pays, and answers the payment and its fee', async () => {
    const service = await serve(['litecoin', 'base'])
    const { pool } = service
    const asked = fundBody()
    const { status, body } = await service.run('POST /fund', asked)
    assert.equal(status, 200)
    const [tx] = pool.sent('litecoin')
    const [intent] = pool.lines().slice(-3)
    // One fee is 1,000 of the coin's smallest unit, at USD 1 a coin:
    assert.deepEqual(body, {
      id: intent.id,
      txid: tx.txid,
      feeNative: '1000',
      feeUsd: 0.00001
    })
    assert.equal(tx.to, asked.address)
    assert.deepEqual(
      [intent.purpose, intent.key, intent.leaseId, intent.run],
      ['fund', `fund:${String(asked.requestId)}`, null, RUN]
    )

    // A token's fee is in the chain's coin:
    pool.fake.rates.set('base', 2000)
    const usdc = await service.run(
      'POST /fund',
      fundBody({ currency: 'base-usdc', nativeAmount: '2500000' })
    )
    assert.equal(usdc.status, 200)
    assert.equal(usdc.body.feeNative, '1000')
    assert.equal(usdc.body.feeUsd, 0.000001)
    assert.equal(pool.fake.chain('base').txs[0].tokenId, 'base-usdcId')
  })

  it('refuses each field that does not fit, by its name', async () => {
    const service = await serve(['litecoin'])
    const long = 'x'.repeat(201)
    const bad: Record<string, unknown[]> = {
      requestId: [undefined, '', 7, long, 'a\nb'],
      currency: [undefined, null, 'Litecoin', 'bitcoin', 'constructor'],
      address: [
        undefined,
        '',
        'payee?amount=1',
        'litecoin:payee',
        'pay ee',
        'payee\n',
        'pay&ee',
        'páyee',
        long
      ],
      nativeAmount: [undefined, '0', '-1', '1.5', '01', '1e3', '', ' 1', 1000],
      runId: [undefined, '', long],
      lane: [undefined, null],
      scenario: [undefined, {}],
      surface: [undefined, '\u0000']
    }
    for (const [field, values] of Object.entries(bad)) {
      for (const value of values) {
        const reply = await service.call('POST /fund', {
          body: fundBody({ [field]: value })
        })
        const what = `${field} ${JSON.stringify(value)}`
        assert.deepEqual(codeOf(reply), [400, 'bad request'], what)
        assert.match(reply.body.error, new RegExp(`at \\.${field}$`), what)
      }
    }
    const more = await service.call('POST /fund', {
      body: fundBody({ memo: 'a' })
    })
    assert.match(more.body.error, /"memo"/)
    assert.equal(service.pool.fake.calls.length, 0)
  })

  it('takes the chain’s least, and not one unit less', async () => {
    for (const [pluginId, least] of [
      ['bitcoin', 546],
      ['litecoin', 5460],
      ['dogecoin', 1000000],
      ['cardano', 1000000],
      // What opens an account:
      ['solana', 1238880]
    ] as const) {
      const service = await serve([pluginId])
      const asset = service.pool.chains.get(pluginId)?.assets.get(pluginId)
      assert.ok(asset != null)
      asset.maxFund = String(least)
      const ask = async (amount: number): Promise<Reply> =>
        await service.run(
          'POST /fund',
          fundBody({
            requestId: String(amount),
            currency: pluginId,
            nativeAmount: String(amount)
          })
        )
      const under = await ask(least - 1)
      assert.deepEqual(codeOf(under), [400, 'bad request'])
      assert.match(under.body.error, new RegExp(`${least} at least at `))
      assertNothingSent(service.pool)
      assert.equal((await ask(least)).status, 200)
    }
  })

  it('tells an engine that gave no answer from one with no price', async () => {
    const service = await serve(['litecoin'])
    const { fake } = service.pool
    fake.next('ratesQuery', { how: 'hang' })
    const hung = await service.run('POST /fund', fundBody())
    assert.deepEqual(codeOf(hung), [503, 'engine unavailable'])
    fake.rates.delete('litecoin')
    const none = await service.run('POST /fund', fundBody())
    assert.deepEqual(codeOf(none), [503, 'no price'])
    assertNothingSent(service.pool)
  })

  it('sends up to the currency’s most, and not one unit more', async () => {
    const service = await serve(['litecoin'])
    const { pool } = service
    const asset = pool.chains.get('litecoin')?.assets.get('litecoin')
    assert.ok(asset != null)
    asset.maxFund = '100000'
    const over = fundBody({ nativeAmount: '100001' })
    const reply = await service.run('POST /fund', over)
    assert.deepEqual(codeOf(reply), [400, 'bad request'])
    assert.match(reply.body.error, /100000 at most at \.nativeAmount$/)
    assertNothingSent(pool)
    const most = fundBody({ nativeAmount: '100000' })
    assert.equal((await service.run('POST /fund', most)).status, 200)
  })

  it('answers a repeat with the first payment, at once, later and after a restart', async () => {
    const service = await serve(['litecoin'])
    const { pool } = service
    const body = fundBody()
    const [first, second] = await pool.clock.run(
      Promise.all([
        service.call('POST /fund', { body }),
        service.call('POST /fund', { body })
      ])
    )
    assert.equal(first.status, 200)
    assert.deepEqual(second.body, first.body)
    assert.deepEqual((await service.run('POST /fund', body)).body, first.body)

    const next = await restart(service)
    // It needs no engine, only the ledger:
    renameSync(
      join(pool.dir, 'engine', 'session.json'),
      join(pool.dir, 'engine', 'gone')
    )
    const later = await next.run('POST /fund', body)
    assert.deepEqual([later.status, later.body], [200, first.body])
    assert.equal(pool.sent('litecoin').length, 1)

    for (const over of [
      { nativeAmount: '100001' },
      { address: 'another' },
      { lane: 'another' }
    ]) {
      const reply = await next.run('POST /fund', { ...body, ...over })
      assert.deepEqual(codeOf(reply), [400, 'request id reused'])
    }
    assert.equal(pool.fake.count('broadcastTx'), 1)
  })

  it('is blocked past the day’s cap and the month’s, and not at them', async () => {
    for (const { cap, day } of [
      { cap: dayCap(DAY), day: DAY },
      { cap: MONTH_CAP, day: '2026-12-01' }
    ]) {
      const service = await serve(['litecoin'])
      const { pool } = service
      // One fee is 10 micro-dollars, and there is room for one of them:
      spend(pool, cap - 10, day)
      assert.equal((await service.run('POST /fund', fundBody())).status, 200)
      const reply = await service.run('POST /fund', fundBody())
      assert.deepEqual(codeOf(reply), [409, 'blocked: pool budget'])
      assertNothingSent(pool, 1)
      const { body } = await service.run('GET /budget')
      const total = day === DAY ? body.day : body.month
      assert.equal(total.remaining, 0)
      assert.equal(total.spent, total.cap)
    }
  })

  it('makes one of two at once with one left of a day’s payments', async () => {
    const service = await serve(['litecoin'])
    const { pool } = service
    const asset = pool.chains.get('litecoin')?.assets.get('litecoin')
    assert.ok(asset != null)
    asset.dailyFunds = 2
    assert.equal((await service.run('POST /fund', fundBody())).status, 200)
    const replies = await pool.clock.run(
      Promise.all([
        service.call('POST /fund', { body: fundBody() }),
        service.call('POST /fund', { body: fundBody() })
      ])
    )
    assert.deepEqual(statusesOf(replies), ['200', '409'])
    const blocked = replies.find(({ status }) => status === 409)
    assert.equal(blocked?.body.code, 'blocked: pool budget')
    assert.equal(pool.sent('litecoin').length, 2)
    // The next UTC day has its own:
    await pool.clock.pass(12 * 60 * MINUTES)
    assert.equal((await service.run('POST /fund', fundBody())).status, 200)
  })

  it('makes one of two at once on two wallets with room for one fee', async () => {
    const service = await serve(['litecoin', 'dogecoin'])
    const { pool } = service
    spend(pool, dayCap(DAY) - 10)
    const replies = await pool.clock.run(
      Promise.all(
        ['litecoin', 'dogecoin'].map(
          async currency =>
            await service.call('POST /fund', {
              body: fundBody({ currency, nativeAmount: '1000000' })
            })
        )
      )
    )
    assert.deepEqual(statusesOf(replies), ['200', '409'])
    assert.equal(pool.fake.count('broadcastTx'), 1)
  })

  it('says when the funding wallet holds too little', async () => {
    const service = await serve(['litecoin', 'base'])
    const { pool } = service
    const coin = fundBody({ nativeAmount: '1000000000000' })
    const token = fundBody({
      currency: 'base-usdc',
      nativeAmount: '1000000001'
    })
    for (const body of [coin, token]) {
      const reply = await service.run('POST /fund', body)
      assert.deepEqual(codeOf(reply), [409, 'blocked: pool funds'])
    }
    assertNothingSent(pool)
    // Nothing moved, so the same request may be made again:
    pool.fake
      .chain('litecoin')
      .add('litecoinFundingAddress', null, BigInt(1e12))
    pool.fake.pollAll()
    assert.equal((await service.run('POST /fund', coin)).status, 200)
  })

  it('says when the engine refuses it, and shows none of its words', async () => {
    const service = await serve(['litecoin'])
    const { pool } = service
    const invalid = await service.run(
      'POST /fund',
      fundBody({ address: 'invalidAddress' })
    )
    assert.deepEqual(codeOf(invalid), [502, 'refused by the engine'])
    pool.fake.next('signTx', { ...failed, code: 'NETWORK_ERROR' })
    const unsigned = await service.run('POST /fund', fundBody())
    assert.deepEqual(codeOf(unsigned), [502, 'refused by the engine'])
    for (const { body } of [invalid, unsigned]) {
      assert.deepEqual(Object.keys(body), ['error', 'code'])
      const text = String(body.error)
      assert.ok(!/It failed|Invalid address/.test(text))
      assert.ok(!text.includes(pool.fake.sessionId))
    }
    assertNothingSent(pool)
  })

  it('has a payment of unknown end block its own repeat and its wallet', async () => {
    const service = await serve(['litecoin'])
    const { pool } = service
    pool.fake.next('broadcastTx', failed, failed, failed)
    const body = fundBody()
    const lost = await service.run('POST /fund', body)
    const [{ id }] = pool.lines().filter(line => line.kind === 'intent')
    assert.deepEqual(codeOf(lost), [502, 'unresolved'])
    assert.equal(lost.body.id, id)

    for (const asked of [service, await restart(service)]) {
      const repeat = await asked.run('POST /fund', body)
      assert.deepEqual(codeOf(repeat), [409, 'unresolved'])
      assert.equal(repeat.body.id, id)
      const other = await asked.run('POST /fund', {
        ...body,
        requestId: 'another'
      })
      assert.deepEqual(codeOf(other), [409, 'wallet on hold'])
      assert.equal(other.body.id, undefined)
    }
    assert.equal(pool.fake.count('broadcastTx'), 3)
  })

  it('waits for nothing that is not there', async () => {
    const service = await serve(['litecoin'])
    const { pool } = service
    const { fake } = pool
    const refusal = async (): Promise<[number, string]> =>
      codeOf(await service.run('POST /fund', fundBody()))

    for (const rate of [0, -1, 'none', undefined]) {
      fake.rates.set('litecoin', rate)
      assert.deepEqual(await refusal(), [503, 'no price'])
    }
    fake.rates.set('litecoin', 1)

    pool.funding('litecoin').loaded = false
    assert.deepEqual(await refusal(), [503, 'wallets loading'])
    pool.funding('litecoin').loaded = true
    pool.funding('litecoin').held.add('balance')
    pool.funding('litecoin').ratio = 0.99
    assert.deepEqual(await refusal(), [503, 'wallets loading'])
    pool.funding('litecoin').held.clear()
    fake.pollAll()

    const session = join(pool.dir, 'engine', 'session.json')
    chmodSync(session, 0o644)
    assert.deepEqual(await refusal(), [503, 'engine unavailable'])
    chmodSync(session, 0o600)
    assertNothingSent(pool)
    assert.deepEqual(pool.kinds(), [])

    pool.ledger.close()
    assert.deepEqual(await refusal(), [503, 'ledger unavailable'])
    assertNothingSent(pool)
  })

  it('is let go after five minutes behind another payment', async () => {
    const service = await serve(['litecoin'])
    const { pool } = service
    pool.fake.next('wallet', { how: 'slow', ms: 29000 })
    pool.fake.next('makeSpend', { how: 'slow', ms: 59000 })
    pool.fake.next('signTx', { how: 'slow', ms: 29000 })
    pool.fake.next(
      'broadcastTx',
      ...Array.from({ length: 3 }, (): Fault => ({ how: 'hang' }))
    )
    const first = service.call('POST /fund', { body: fundBody() })
    const second = service.call('POST /fund', { body: fundBody() })
    assert.deepEqual(codeOf(await pool.clock.run(second)), [503, 'busy'])
    assert.equal(pool.clock.now().getTime() - Date.parse(NOON), 5 * MINUTES)
    await pool.clock.run(first)
    assert.equal(pool.kinds().filter(kind => kind === 'intent').length, 1)
  })
})

describe('GET /budget', () => {
  it('has the caps, the balances, the day’s lanes and the open payments', async () => {
    const service = await serve(['litecoin', 'base', 'solana'])
    const { pool } = service
    const { fake } = pool
    const litecoin = pool.chains.get('litecoin')?.assets.get('litecoin')
    const usdc = pool.chains.get('base')?.assets.get('base-usdc')
    assert.ok(litecoin != null && usdc != null)
    litecoin.floor = '1000000000001'
    usdc.floor = '1000000000'
    fake.rates.set('litecoin', 80.5)
    fake.unavailableRates.add('solana')
    spend(pool, 1_500_000, '2026-12-01')
    spend(pool, 2_500_000)
    await pool.clock.run(pool.keeper.touch())
    const lost = { how: 'work, then fail', status: 502, code: 'X' } as const
    const fault = { ...lost, message: 'timeout' }
    fake.next('broadcastTx', fault, fault, fault)
    const open = fundBody({
      currency: 'solana',
      lane: 'lane-2',
      nativeAmount: '2000000'
    })
    await service.run('POST /fund', open)
    // Solana has no price, so it was never sent:
    fake.unavailableRates.delete('solana')
    const { body: unresolved } = await service.run('POST /fund', open)
    fake.unavailableRates.add('solana')

    fake.calls.length = 0
    const { status, body } = await service.run('GET /budget')
    assert.equal(status, 200)
    const fee = 0.000001
    assert.deepEqual(body.day, {
      spent: 2.500001,
      reserved: 0,
      cap: 64.516129,
      remaining: 62.016128
    })
    assert.deepEqual(body.month, {
      spent: 4 + fee,
      reserved: 0,
      cap: 2000,
      remaining: 1995.999999
    })
    assert.deepEqual(body.balances, [
      {
        currency: 'litecoin',
        nativeAmount: '1000000000000',
        usd: 805000,
        floor: '1000000000001',
        belowFloor: true
      },
      {
        currency: 'base',
        nativeAmount: '1000000000000',
        usd: 0.000001,
        floor: '0',
        belowFloor: false
      },
      {
        currency: 'base-usdc',
        nativeAmount: '1000000000',
        usd: 1000,
        floor: '1000000000',
        belowFloor: false
      },
      {
        currency: 'solana',
        nativeAmount: '999997999000',
        usd: null,
        floor: '0',
        belowFloor: false
      },
      {
        currency: 'sol-usdc',
        nativeAmount: '1000000000',
        usd: null,
        floor: '0',
        belowFloor: false
      }
    ])
    assert.deepEqual(body.spendWallets, [])
    assert.deepEqual(body.ranToday, [{ lane: 'lane-2', surface: RUN.surface }])
    assert.deepEqual(body.unresolved, [
      {
        id: unresolved.id,
        purpose: 'fund',
        currency: 'solana',
        nativeAmount: '2000000',
        day: DAY,
        txid: null
      }
    ])
    assert.deepEqual(body.engine, {
      state: 'ready',
      lastTouch: { at: NOON, ok: true }
    })
    assert.equal(fake.count('ratesQuery'), 1)
    assert.equal(fake.count('balanceMap'), 3)
  })

  it('counts a payment that is not signed yet as reserved', async () => {
    const service = await serve(['litecoin'])
    const { pool } = service
    pool.fake.next('signTx', { how: 'slow', ms: 10000 })
    const paid = service.call('POST /fund', { body: fundBody() })
    await pool.clock.pass(1000)
    const { body } = await service.run('GET /budget')
    assert.deepEqual([body.day.spent, body.day.reserved], [0, 0.00001])
    await pool.clock.run(paid)
  })

  it('answers with no engine, or one that is loading, and has nulls', async () => {
    const service = await serve(['litecoin', 'base'])
    const { pool } = service
    const { fake } = pool
    await service.run('POST /fund', fundBody())
    const read = async (): Promise<any> => {
      const { status, body } = await service.run('GET /budget')
      assert.equal(status, 200)
      assert.equal(body.day.spent, 0.00001)
      assert.equal(body.ranToday.length, 1)
      const known = body.balances
        .filter((balance: any) => balance.nativeAmount != null)
        .map((balance: any) => balance.currency)
      for (const { nativeAmount, usd, belowFloor } of body.balances) {
        if (nativeAmount == null) {
          assert.deepEqual([usd, belowFloor], [null, null])
        }
      }
      return [body.engine.state, known]
    }
    assert.deepEqual(await read(), ['ready', ['litecoin', 'base', 'base-usdc']])

    pool.funding('base').ratio = 0.9999
    assert.deepEqual(await read(), ['loading', ['litecoin']])
    pool.funding('base').ratio = 1
    pool.funding('litecoin').loaded = false
    assert.deepEqual(await read(), ['loading', ['base', 'base-usdc']])
    pool.funding('litecoin').loaded = true

    // A token that is not enabled has no balance, which is not a zero one:
    pool.funding('base').enabledTokenIds = []
    assert.deepEqual(await read(), ['ready', ['litecoin', 'base']])

    fake.next('balanceMap', { how: 'hang' }, { how: 'hang' })
    assert.deepEqual(await read(), ['unavailable', []])
    fake.next('walletTokens', failed)
    assert.deepEqual(await read(), ['ready', ['litecoin']])
    fake.next('currencyWallets', failed)
    assert.deepEqual(await read(), ['unavailable', []])
    assert.match(pool.logs.join(), /The budget has no wallets: .* answered/)
    renameSync(
      join(pool.dir, 'engine', 'engine.json'),
      join(pool.dir, 'engine', 'gone')
    )
    assert.deepEqual(await read(), ['unavailable', []])
  })

  it('logs why it has no balance or no price', async () => {
    const service = await serve(['litecoin'])
    const { pool } = service
    pool.fake.next('balanceMap', failed)
    pool.fake.next('ratesQuery', failed)
    const { status, body } = await service.run('GET /budget')
    assert.equal(status, 200)
    assert.deepEqual(
      [body.balances[0].nativeAmount, body.balances[0].usd],
      [null, null]
    )
    const text = pool.logs.join()
    assert.match(text, /The budget has no litecoin: .* answered/)
    assert.match(text, /The budget has no prices: .* answered/)
  })

  it('has a null value for a price or an amount it cannot count with', async () => {
    const service = await serve(['litecoin'])
    const { pool } = service
    pool.fake.rates.set('litecoin', 1e30)
    const { body } = await service.run('GET /budget')
    assert.equal(body.balances[0].usd, null)
    assert.equal(body.balances[0].nativeAmount, '1000000000000')
  })

  it('needs a format and a coin type that are what they say', async () => {
    const service = await serve(['litecoin'])
    for (const [field, value] of [
      ['format', 44],
      ['coinType', '0']
    ]) {
      const privateKeys = { litecoinKey: 'a seed', [String(field)]: value }
      const reply = await service.run('POST /recover', {
        folder: 'a',
        keys: [{ name: 'a', walletType: 'wallet:litecoin', privateKeys }],
        ...RUN
      })
      assert.deepEqual(codeOf(reply), [400, 'bad request'])
      assert.ok(
        reply.body.error.endsWith(`.keys[0].privateKeys.${field}`) === true
      )
    }
    assert.equal(service.pool.fake.calls.length, 0)
  })

  it('takes no body', async () => {
    const service = await serve(['litecoin'])
    for (const name of ['GET /budget', 'GET /wallets']) {
      const reply = await service.call(name, {
        body: '{}',
        headers: { 'content-length': '2' }
      })
      assert.deepEqual(codeOf(reply), [400, 'bad request'])
    }
  })
})

describe('GET /wallets', () => {
  it('has each currency’s address and what it holds', async () => {
    const service = await serve(['litecoin', 'base'])
    const { pool } = service
    const [litecoin, base] = ['litecoin', 'base'].map(id => pool.funding(id))
    const { status, body } = await service.run('GET /wallets')
    assert.equal(status, 200)
    const all = [
      {
        currency: 'litecoin',
        address: 'litecoinFundingAddress',
        nativeAmount: '1000000000000',
        displayAmount: '10000',
        synced: true
      },
      {
        currency: 'base',
        address: 'baseFundingAddress',
        nativeAmount: '1000000000000',
        displayAmount: '0.000001',
        synced: true
      },
      {
        currency: 'base-usdc',
        address: 'baseFundingAddress',
        nativeAmount: '1000000000',
        displayAmount: '1000',
        synced: true
      }
    ]
    assert.deepEqual(body, all)

    base.ratio = 0.9999
    const unread = { nativeAmount: null, displayAmount: null, synced: false }
    assert.deepEqual((await service.run('GET /wallets')).body, [
      all[0],
      { ...all[1], ...unread },
      { ...all[2], ...unread }
    ])
    base.ratio = 1
    litecoin.loaded = false
    assert.deepEqual((await service.run('GET /wallets')).body, [
      { ...all[0], ...unread, address: null },
      all[1],
      all[2]
    ])
  })

  it('needs the engine', async () => {
    const service = await serve(['litecoin'])
    const { fake } = service.pool
    fake.next('currencyWallets', { how: 'hang' })
    const unavailable = [503, 'engine unavailable']
    assert.deepEqual(codeOf(await service.run('GET /wallets')), unavailable)
    fake.next('balanceMap', { how: 'hang' })
    assert.deepEqual(codeOf(await service.run('GET /wallets')), unavailable)
  })
})

describe('POST /record', () => {
  it('prices the fee from the engine’s rates, and enters it', async () => {
    const service = await serve(['litecoin', 'base'])
    const { pool } = service
    pool.fake.rates.set('litecoin', 80)
    pool.fake.rates.set('base', 2500)
    for (const kind of ['send', 'return', 'topUp']) {
      const asked = recordBody({ kind })
      const { status, body } = await service.run('POST /record', asked)
      const line = pool.lines().pop()
      assert.equal(status, 200)
      assert.deepEqual(body, { id: line.id, feeUsd: 0.0008, spreadUsd: 0 })
      assert.deepEqual(
        [line.kind, line.what, line.day, line.txid, line.pluginId],
        ['record', kind, DAY, asked.txid, 'litecoin']
      )
      assert.deepEqual(
        [line.nativeAmount, line.feeNative, line.feeMicros, line.run],
        ['100000', '1000', 800, RUN]
      )
      assert.equal(line.received, null)
    }
    assert.equal(pool.fake.count('ratesQuery'), 3)

    // A token's fee is in the coin: 0.00001 ETH at USD 2,500.
    const { body } = await service.run(
      'POST /record',
      recordBody({
        currency: 'base-usdc',
        nativeAmount: '2000000',
        feeNative: '10000000000000'
      })
    )
    assert.equal(body.feeUsd, 0.025)
    assert.equal(pool.lines().pop().tokenId, 'base-usdcId')
    const { body: budget } = await service.run('GET /budget')
    assert.equal(budget.day.spent, 0.0274)
    assert.deepEqual(budget.ranToday, [
      { lane: RUN.lane, surface: RUN.surface }
    ])
  })

  it('counts what a swap lost, with one call for its prices', async () => {
    const service = await serve(['litecoin', 'base'])
    const { pool } = service
    pool.fake.rates.set('litecoin', 80)
    const swap = {
      kind: 'swap',
      nativeAmount: '10000000',
      received: { currency: 'base-usdc', nativeAmount: '7900000' }
    }
    const { status, body } = await service.run('POST /record', recordBody(swap))
    assert.equal(status, 200)
    // 0.1 LTC is USD 8, and 7.90 came back:
    assert.deepEqual([body.feeUsd, body.spreadUsd], [0.0008, 0.1])
    assert.equal(pool.fake.count('ratesQuery'), 1)
    const line = pool.lines().pop()
    assert.deepEqual(
      [line.what, line.spreadMicros, line.received],
      ['swap', 100000, swap.received]
    )
    assert.equal(pool.budget.totals(DAY).day.spent, 100800)

    // More came back than went out, which gives the caps nothing:
    const gain = await service.run(
      'POST /record',
      recordBody({
        ...swap,
        received: { currency: 'base-usdc', nativeAmount: '8100000' }
      })
    )
    assert.equal(gain.body.spreadUsd, 0)
  })

  it('is never refused for the budget, which it can pass', async () => {
    const service = await serve(['litecoin'])
    const { pool } = service
    spend(pool, dayCap(DAY))
    assert.equal((await service.run('POST /record', recordBody())).status, 200)
    const { body } = await service.run('GET /budget')
    assert.equal(body.day.spent, 64.516139)
    assert.equal(body.day.remaining, 0)
    const reply = await service.run('POST /fund', fundBody())
    assert.deepEqual(codeOf(reply), [409, 'blocked: pool budget'])
  })

  it('refuses a cost of more than a whole day’s cap, and enters nothing', async () => {
    const service = await serve(['litecoin', 'base'])
    const { pool } = service
    // At USD 1 a coin, a hundred of its units are a micro-dollar:
    const most = dayCap(DAY)
    const lost = (micros: number): object => ({
      kind: 'swap',
      nativeAmount: BigInt(100 * (micros + 1)).toString(),
      received: { currency: 'base-usdc', nativeAmount: '1' }
    })
    for (const [over, place] of [
      [{ feeNative: String(100 * most + 1) }, '.feeNative'],
      [{ feeNative: '9'.repeat(60) }, '.feeNative'],
      [lost(most + 1), '.nativeAmount or .received'],
      [lost(1e60), '.nativeAmount']
    ] as const) {
      const reply = await service.run('POST /record', recordBody(over))
      assert.deepEqual(codeOf(reply), [400, 'bad request'])
      assert.ok(String(reply.body.error).includes(` at ${place}`))
    }
    assert.deepEqual(pool.kinds(), [])

    const fee = recordBody({ feeNative: String(100 * most) })
    const { status, body } = await service.run('POST /record', fee)
    assert.deepEqual([status, body.feeUsd], [200, most / 1e6])
    const swap = await service.run('POST /record', recordBody(lost(most)))
    assert.deepEqual([swap.status, swap.body.spreadUsd], [200, most / 1e6])
  })

  it('refuses each field that does not fit, by its name', async () => {
    const service = await serve(['litecoin'])
    const received = { currency: 'litecoin', nativeAmount: '1' }
    const cases: Array<[object, string]> = [
      [{ kind: 'gift' }, '.kind'],
      [{ kind: undefined }, '.kind'],
      [{ currency: 'bitcoin' }, '.currency'],
      [{ txid: '' }, '.txid'],
      [{ txid: 'a b' }, '.txid'],
      [{ nativeAmount: '-1' }, '.nativeAmount'],
      [{ feeNative: '1.5' }, '.feeNative'],
      [{ feeNative: undefined }, '.feeNative'],
      [{ lane: '' }, '.lane'],
      [{ kind: 'swap' }, '.received'],
      [{ kind: 'send', received }, '.received'],
      [
        { kind: 'swap', received: { ...received, currency: 'x' } },
        '.received.currency'
      ],
      [
        { kind: 'swap', received: { currency: 'litecoin' } },
        '.received.nativeAmount'
      ]
    ]
    for (const [over, place] of cases) {
      const reply = await service.call('POST /record', {
        body: recordBody(over)
      })
      assert.deepEqual(codeOf(reply), [400, 'bad request'])
      const text = String(reply.body.error)
      assert.ok(text.endsWith(` at ${place}`), text)
    }
    assert.equal(service.pool.fake.calls.length, 0)
    assert.deepEqual(service.pool.kinds(), [])
  })

  it('refuses a transaction the ledger has, however it is written', async () => {
    const service = await serve(
      ['litecoin', 'base'],
      '2026-11-30T23:00:00.000Z'
    )
    const { pool } = service
    const known = [409, 'already recorded']
    const paid = await service.run('POST /fund', fundBody())
    const { txid } = paid.body
    const again = async (over: object): Promise<[number, string]> =>
      codeOf(await service.run('POST /record', recordBody(over)))
    assert.deepEqual(await again({ txid }), known)
    // Which needs nothing of the engine:
    pool.fake.calls.length = 0
    assert.deepEqual(await again({ txid }), known)
    assert.equal(pool.fake.calls.length, 0)

    // And in the next month, after a restart:
    await pool.clock.pass(120 * MINUTES)
    const next = await restart(service)
    for (const same of [txid, txid.toUpperCase(), `0x${txid}`]) {
      const reply = await next.run('POST /record', recordBody({ txid: same }))
      assert.deepEqual(codeOf(reply), known)
    }
    // The other chain has its own transactions:
    const other = await next.run(
      'POST /record',
      recordBody({ txid, currency: 'base' })
    )
    assert.equal(other.status, 200)
    assert.deepEqual(pool.kinds('2026-12'), ['record'])
  })

  it('takes no txid that may be an open payment’s, until that is settled', async () => {
    const service = await serve(['solana', 'litecoin'])
    const { pool } = service
    const lost = broadcastFailed('work, then fail')
    pool.fake.next('broadcastTx', lost, lost, lost)
    const asked = fundBody({ currency: 'solana', nativeAmount: '2000000' })
    const { body } = await service.run('POST /fund', asked)
    assert.equal(body.code, 'unresolved')
    const [{ txid }] = pool.sent('solana')
    const enter = async (over: object = {}): Promise<Reply> =>
      await service.run(
        'POST /record',
        recordBody({
          currency: 'solana',
          nativeAmount: '2000000',
          txid,
          ...over
        })
      )
    // With the fee too, as a wallet shows it:
    for (const nativeAmount of ['2000000', '2001000']) {
      const reply = await enter({ nativeAmount })
      assert.deepEqual(codeOf(reply), [409, 'unresolved'])
      assert.equal(reply.body.id, body.id)
      assert.match(reply.body.error, /pool settle/)
    }
    // Another amount, currency or chain is another payment:
    for (const over of [
      { nativeAmount: '2000001', txid: 'other1' },
      { currency: 'sol-usdc', txid: 'other2' },
      { currency: 'litecoin', txid: 'other3' }
    ]) {
      assert.equal((await enter(over)).status, 200)
    }
    // As `settle --sent` does, which still can:
    pool.ledger.append({ kind: 'sent', intent: body.id, txid })
    assert.deepEqual(codeOf(await enter()), [409, 'already recorded'])
    assert.equal((await enter({ txid: 'other4' })).status, 200)
  })

  it('is entered beside an open payment whose txid is known', async () => {
    const service = await serve(['litecoin'])
    const { pool } = service
    pool.fake.next('broadcastTx', failed, failed, failed)
    const { body } = await service.run('POST /fund', fundBody())
    assert.equal(body.code, 'unresolved')
    assert.equal(pool.ledger.state.open.size, 1)
    const reply = await service.run('POST /record', recordBody())
    assert.equal(reply.status, 200)
  })

  it('waits for a payment of the pool that is on its way', async () => {
    const service = await serve(['solana'])
    const { pool } = service
    const same = { currency: 'solana', nativeAmount: '2000000' }
    const enter = async (): Promise<[number, string]> =>
      codeOf(await service.run('POST /record', recordBody(same)))
    pool.fake.next('broadcastTx', { how: 'slow', ms: 40 * 1000 })
    const paid = service.call('POST /fund', { body: fundBody(same) })
    await pool.clock.pass(1000)
    assert.deepEqual(pool.kinds(), ['intent'])
    assert.deepEqual(await enter(), [503, 'busy'])
    assert.equal((await pool.clock.run(paid)).status, 200)
    assert.equal((await enter())[0], 200)
    // One that is left open is not on its way, whatever else is:
    const lost = broadcastFailed('work, then fail')
    pool.fake.next('broadcastTx', lost, lost, lost)
    const left = await service.run('POST /fund', fundBody(same))
    assert.equal(left.body.code, 'unresolved')
    assert.deepEqual(await enter(), [409, 'unresolved'])
  })

  it('enters one of two at once', async () => {
    const service = await serve(['litecoin'])
    const { pool } = service
    const body = recordBody()
    const replies = await pool.clock.run(
      Promise.all([
        service.call('POST /record', { body }),
        service.call('POST /record', { body })
      ])
    )
    assert.deepEqual(statusesOf(replies), ['200', '409'])
    assert.deepEqual(pool.kinds(), ['record'])
  })

  it('enters nothing without every price', async () => {
    const service = await serve(['litecoin', 'base'])
    const { pool } = service
    const { fake } = pool
    const swap = recordBody({
      kind: 'swap',
      received: { currency: 'base-usdc', nativeAmount: '1' }
    })
    const refusal = async (body: object): Promise<[number, string]> =>
      codeOf(await service.run('POST /record', body))
    const none = [503, 'no price']
    for (const asset of ['litecoin', 'base base-usdcId']) {
      fake.rates.set(asset, 0)
      assert.deepEqual(await refusal(swap), none)
      fake.rates.set(asset, 1)
    }
    // Nor for a token that the engine does not know:
    fake.tokens.clear()
    assert.deepEqual(await refusal(swap), none)
    pool.funding('litecoin').loaded = false
    assert.deepEqual(await refusal(swap), [503, 'wallets loading'])
    pool.funding('litecoin').loaded = true
    fake.next('wallet', { how: 'hang' })
    assert.deepEqual(await refusal(recordBody()), [503, 'engine unavailable'])
    assert.deepEqual(pool.kinds(), [])
    pool.ledger.close()
    assert.deepEqual(await refusal(recordBody()), [503, 'ledger unavailable'])
  })

  it('enters nothing once the service stops', async () => {
    const service = await serve(['litecoin'])
    const { pool } = service
    pool.fake.onCall = route => {
      if (route === 'ratesQuery') pool.stopping.begin()
    }
    const reply = await service.run('POST /record', recordBody())
    assert.deepEqual(codeOf(reply), [503, 'stopping'])
    await pool.clock.pass(MINUTES)
    assert.deepEqual(pool.kinds(), [])
  })
})
