import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { dayCap, MONTH_CAP } from './budget'
import { EngineRefused } from './engineClient'
import { PLUGIN_IDS } from './plugins'
import type { HomeOrder, SpendRefused } from './spend'
import type { Fault, PollKind } from './test/fakeEngine'
import {
  broadcastFailed,
  closingPools,
  codeOf,
  DAY,
  NOON,
  type Pool,
  RUN,
  TOKENS
} from './test/helpers'

const SECONDS = 1000
const MINUTES = 60 * SECONDS

const openPool = closingPools()

const poolOf = async (plugins: string[], start = NOON): Promise<Pool> =>
  await openPool(start, plugins)

const failed = (code?: string): Fault => broadcastFailed('refuse', code)

/** Nothing of a refused payment is left, in the budget or in the ledger. */
function assertUntouched(pool: Pool, pluginId: string, intents = 0): void {
  const { day } = pool.budget.totals(
    pool.clock.now().toISOString().slice(0, 10)
  )
  assert.equal(day.reserved, 0)
  assert.equal(pool.kinds().filter(kind => kind === 'intent').length, intents)
  assert.equal(pool.ledger.state.holdOn(`${pluginId}Funding`), undefined)
}

/** Sends with the engine's routes alone and none of the service's rules. */
async function driveRaw(
  pool: Pool,
  walletId: string,
  opts: {
    to?: string
    amount?: string
    tokenId?: string | null
    between?: () => void
  } = {}
): Promise<string> {
  const { to = 'payee', amount = '1000000', tokenId = null, between } = opts
  const { engine } = pool
  const send = async (): Promise<string> => {
    const { objectId } = await engine.makeSpend(walletId, {
      tokenId,
      spendTargets: [{ publicAddress: to, nativeAmount: amount }]
    })
    await engine.sign(objectId)
    between?.()
    const { transaction } = await engine.broadcast(objectId, MINUTES)
    await engine.save(objectId)
    return transaction.txid
  }
  return await pool.clock.run(
    send().catch((error: unknown) =>
      error instanceof EngineRefused ? error.engineCode : String(error)
    )
  )
}

describe('the fake engine with none of the rules', () => {
  it('refuses a second XRP send with the first one’s sequence', async () => {
    const pool = await poolOf(['ripple'])
    assert.match(await driveRaw(pool, 'rippleFunding'), /^[0-9a-f]{64}$/)
    assert.equal(await driveRaw(pool, 'rippleFunding'), 'BROADCAST_FAILED')
  })

  it('refuses a coin’s max-spend straight after its token’s', async () => {
    for (const pluginId of ['ripple', 'solana', 'algorand']) {
      const pool = await poolOf([pluginId])
      const walletId = `${pluginId}Funding`
      const tokenId = `${TOKENS[pluginId]}Id`
      const max = await pool.clock.run(
        pool.engine.maxSpendable(walletId, {
          tokenId: null,
          spendTargets: [{ publicAddress: 'payee' }]
        })
      )
      await driveRaw(pool, walletId, { tokenId })
      assert.equal(
        await driveRaw(pool, walletId, { amount: max }),
        'BROADCAST_FAILED',
        pluginId
      )
    }
  })

  it('makes two equal payments in one poll one transaction', async () => {
    for (const pluginId of ['algorand', 'tron']) {
      const pool = await poolOf([pluginId])
      const walletId = `${pluginId}Funding`
      const first = await driveRaw(pool, walletId)
      assert.equal(await driveRaw(pool, walletId), 'BROADCAST_FAILED')
      pool.fake.chain(pluginId).answersRepeats = true
      assert.equal(await driveRaw(pool, walletId), first)
      assert.equal(pool.sent(pluginId).length, 1)
    }
  })

  it('refuses a payment signed before its height or slot is read', async () => {
    const pool = await poolOf(['ripple', 'cardano', 'tron'])
    const xrp = pool.addWallet('ripple', 'spend', BigInt(1e9))
    pool.fake.poll(xrp)
    await pool.clock.run(pool.engine.resync(xrp.id))
    pool.fake.poll(xrp, ['balance'])
    assert.equal(xrp.ratio, 1)
    assert.ok(xrp.height > 0)
    assert.equal(await driveRaw(pool, xrp.id), 'BROADCAST_FAILED')

    pool.fake.restart()
    assert.equal(await driveRaw(pool, 'cardanoFunding'), 'INTERNAL_ERROR')
    for (const pluginId of ['cardano', 'tron']) {
      const wallet = pool.funding(pluginId)
      pool.fake.poll(wallet, ['balance', 'number'])
      assert.equal(await driveRaw(pool, wallet.id), 'BROADCAST_FAILED')
      pool.fake.poll(wallet, ['height'])
      assert.match(await driveRaw(pool, wallet.id), /^[0-9a-f]{64}$/)
    }
  })

  it('refuses a second send whose number is late', async () => {
    const pool = await poolOf(['base', 'stellar', 'thorchainrune'])

    const base = pool.funding('base')
    base.held.add('number')
    await driveRaw(pool, base.id)
    assert.equal(await driveRaw(pool, base.id), 'PENDING_FUNDS')
    pool.fake.chain('base').mine()
    pool.fake.poll(base)
    assert.equal(await driveRaw(pool, base.id), 'BROADCAST_FAILED')

    const stellar = pool.funding('stellar')
    const late = pool.fake.beginPoll(stellar)
    await driveRaw(pool, stellar.id)
    late()
    assert.equal(await driveRaw(pool, stellar.id), 'BROADCAST_FAILED')

    const rune = pool.funding('thorchainrune')
    await driveRaw(pool, rune.id)
    pool.fake.poll(rune)
    assert.equal(await driveRaw(pool, rune.id), 'BROADCAST_FAILED')
  })

  it('refuses a send whose number is one too high', async () => {
    const pool = await poolOf(['stellar', 'thorchainrune', 'cosmoshub'])
    for (const pluginId of ['stellar', 'thorchainrune']) {
      const wallet = pool.funding(pluginId)
      wallet.pollsInBroadcast = true
      await driveRaw(pool, wallet.id)
      assert.equal(await driveRaw(pool, wallet.id), 'BROADCAST_FAILED')
    }
    // On ATOM the node refuses it earlier, but not to an address paid before:
    const atom = pool.funding('cosmoshub')
    atom.pollsInBroadcast = true
    await driveRaw(pool, atom.id)
    assert.equal(
      await driveRaw(pool, atom.id, { to: 'another' }),
      'INTERNAL_ERROR'
    )
    assert.equal(await driveRaw(pool, atom.id), 'BROADCAST_FAILED')
  })
})

describe('a payment', () => {
  it('is made on every chain, and entered line by line', async () => {
    const pool = await poolOf(PLUGIN_IDS)
    for (const pluginId of PLUGIN_IDS) {
      const paid = await pool.clock.run(pool.pay(pluginId))
      assert.deepEqual(
        pool.sent(pluginId).map(({ txid }) => txid),
        [paid.txid]
      )
      const [intent, sent, saved] = pool.lines().slice(-3)
      assert.equal(intent.kind, 'intent')
      assert.equal(intent.id, paid.id)
      assert.equal(intent.chain, pluginId)
      assert.deepEqual(intent.run, RUN)
      assert.equal(intent.nativeAmount, '2000000')
      assert.equal(intent.feeNative, '1000')
      assert.equal(intent.feeMicros, paid.feeMicros)
      assert.deepEqual([sent.kind, sent.txid], ['sent', paid.txid])
      assert.deepEqual([saved.kind, saved.intent], ['saved', paid.id])
      // The txid is in the intent where the chain knows it by then:
      const early = ['base', 'bitcoin', 'dogecoin', 'litecoin', 'ripple']
      assert.equal(
        intent.txid,
        early.includes(pluginId) ? paid.txid : null,
        pluginId
      )
      const { number } = pool.sent(pluginId)[0]
      assert.equal(intent.signedWith, number == null ? null : String(number))
    }
  })

  it('has its intent on the disk before the engine is told to broadcast', async () => {
    const pool = await poolOf(['litecoin'])
    const seen: string[][] = []
    pool.fake.onCall = route => {
      if (route === 'broadcastTx') seen.push(pool.kinds())
    }
    await pool.clock.run(pool.pay('litecoin'))
    assert.deepEqual(seen, [['intent']])
  })

  it('prices a token’s fee in the fee coin', async () => {
    const pool = await poolOf(['base'])
    pool.fake.rates.set('base', 2)
    pool.fake.chain('base').fee = BigInt(3) * BigInt(1e12)
    pool.fake.chain('base').add('baseFundingAddress', null, BigInt(1e18))
    pool.fake.pollAll()
    const paid = await pool.clock.run(
      pool.pay('base', { currency: 'base-usdc' })
    )
    assert.equal(paid.feeNative, '3000000000000')
    assert.equal(paid.feeMicros, 6)
  })

  it('waits its turn, and then uses other coins', async () => {
    const pool = await poolOf(['litecoin'])
    const events: string[] = []
    pool.fake.onCall = route => {
      if (route === 'makeSpend' || route === 'saveTx') events.push(route)
    }
    await pool.clock.run(
      Promise.all([pool.pay('litecoin'), pool.pay('litecoin')])
    )
    assert.deepEqual(events, ['makeSpend', 'saveTx', 'makeSpend', 'saveTx'])
    const [first, second] = pool.fake.chain('litecoin').txs
    assert.equal(first.coins.length, 1)
    assert.ok(!second.coins.includes(first.coins[0]))
  })

  for (const [period, cap, day] of [
    ['day', dayCap(DAY), DAY],
    ['month', MONTH_CAP, '2026-12-02']
  ] as const) {
    it(`takes the last of the ${period}’s cap once when two wallets ask at once`, async () => {
      const pool = await poolOf(['litecoin', 'dogecoin'])
      // One fee is 10 micro-dollars, and there is room for one of them:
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
        feeMicros: cap - 10,
        spreadMicros: 0,
        received: null,
        run: null,
        txid: 'recorded'
      })
      const codes = await pool.clock.run(
        Promise.all([
          codeOf(pool.pay('litecoin')),
          codeOf(pool.pay('dogecoin'))
        ])
      )
      assert.deepEqual(codes.sort(), ['blocked: pool budget', 'done'])
      assert.equal(
        pool.sent('litecoin').length + pool.sent('dogecoin').length,
        1
      )
      assert.equal(pool.budget.totals(DAY)[period].remaining, 0)
    })
  }

  it('gives change that the nodes do not take to the fee', async () => {
    for (const [pluginId, most] of [
      ['bitcoin', 539],
      ['litecoin', 5399],
      ['dogecoin', 999999]
    ] as const) {
      for (const change of [200, most, most + 1]) {
        const pool = await poolOf([pluginId])
        const funding = pool.funding(pluginId)
        const [first] = funding.coins.values()
        const amount = String(first - BigInt(1000 + change))
        const { feeNative } = await pool.clock.run(
          pool.pay(pluginId, { nativeAmount: amount })
        )
        const isGiven = change <= most
        const fee = 1000 + (isGiven ? change : 0)
        assert.equal(feeNative, String(fee), `${pluginId} ${change}`)
        // It is priced, counted and entered as it is really paid:
        const [{ feeMicros }] = pool.lines().filter(l => l.kind === 'intent')
        assert.equal(pool.budget.totals(DAY).day.spent, feeMicros)
        assert.equal(feeMicros, Math.ceil(fee / 100))
        assert.equal(pool.fake.count('signTx'), isGiven ? 2 : 1)
        const [tx] = pool.fake.chain(pluginId).txs
        assert.equal(tx.fee, BigInt(fee))
        assert.equal(tx.coins.length, 1)
      }
    }
  })

  it('is refused at the caps with the fee that it really has', async () => {
    const pool = await poolOf(['bitcoin'])
    // Room for the first fee, and not for that with the change:
    pool.ledger.append({
      kind: 'record',
      what: 'send',
      chain: 'bitcoin',
      pluginId: 'bitcoin',
      currency: 'bitcoin',
      tokenId: null,
      nativeAmount: '1',
      feeNative: '1',
      feeMicros: dayCap(DAY) - 10,
      spreadMicros: 0,
      received: null,
      run: null,
      txid: 'recorded'
    })
    const [first] = pool.funding('bitcoin').coins.values()
    const nativeAmount = String(first - BigInt(1500))
    assert.equal(
      await pool.clock.run(codeOf(pool.pay('bitcoin', { nativeAmount }))),
      'blocked: pool budget'
    )
    assertUntouched(pool, 'bitcoin')
  })

  it('is not sent when its change stays too small, and can be asked for again', async () => {
    const pool = await poolOf(['bitcoin'])
    const [first] = pool.funding('bitcoin').coins.values()
    const order = {
      key: 'fund:again',
      address: 'payee',
      nativeAmount: String(first - BigInt(1500))
    }
    pool.fake.ignoresFeeRate = true
    const refused = pool.pay('bitcoin', order)
    assert.equal(
      await pool.clock.run(codeOf(refused)),
      'blocked: payment amount'
    )
    assertUntouched(pool, 'bitcoin')
    assert.equal(pool.fake.count('broadcastTx'), 0)
    pool.fake.ignoresFeeRate = false
    const paid = await pool.clock.run(pool.pay('bitcoin', order))
    assert.equal(paid.feeNative, '1500')
  })

  it('is not sent on Bitcoin’s chains when its bytes cannot be read', async () => {
    const pool = await poolOf(['litecoin'])
    pool.funding('litecoin').garbled = true
    const work = codeOf(pool.pay('litecoin'))
    assert.equal(await pool.clock.run(work), 'engine unavailable')
    assertUntouched(pool, 'litecoin')
  })

  it('moves nothing without a price, and gives a reservation back', async () => {
    const pool = await poolOf(['litecoin'])
    pool.fake.rates.set('litecoin', 0)
    assert.equal(await pool.clock.run(codeOf(pool.pay('litecoin'))), 'no price')
    assert.equal(pool.fake.count('signTx'), 0)
    assertUntouched(pool, 'litecoin')

    pool.fake.rates.set('litecoin', 1)
    pool.fake.next('signTx', failed('INTERNAL_ERROR'))
    assert.equal(
      await pool.clock.run(codeOf(pool.pay('litecoin'))),
      'refused by the engine'
    )
    assertUntouched(pool, 'litecoin')
    await pool.clock.run(pool.pay('litecoin'))
  })

  it('is not priced with a denomination or a fee that is not clear', async () => {
    const pool = await poolOf(['base'])
    const [{ transaction }] = await pool.clock.run(
      Promise.all([
        pool.engine.makeSpend('baseFunding', {
          tokenId: 'base-usdcId',
          spendTargets: [{ publicAddress: 'payee', nativeAmount: '5' }]
        })
      ])
    )
    const answerWith = (over: object): Fault => ({
      how: 'answer',
      body: {
        objectId: 'tx',
        transaction: { ...transaction, ...over }
      }
    })
    for (const over of [
      { networkFee: '0', parentNetworkFee: undefined },
      { networkFee: undefined, parentNetworkFee: undefined },
      { networkFee: '5', parentNetworkFee: '7' },
      { networkFee: '0', parentNetworkFee: '-7' },
      { networkFees: [{ tokenId: 'base-usdcId', nativeAmount: '7' }] }
    ]) {
      pool.fake.next('makeSpend', answerWith(over))
      assert.equal(
        await pool.clock.run(
          codeOf(pool.pay('base', { currency: 'base-usdc' }))
        ),
        'engine unavailable',
        JSON.stringify(over)
      )
    }
    const wallet = await pool.clock.run(pool.engine.wallet('baseFunding'))
    for (const denominations of [
      [{ name: 'other', multiplier: '1' }],
      [{ name: wallet.currencyCode, multiplier: '0' }]
    ]) {
      pool.fake.next('wallet', {
        how: 'answer',
        body: { ...wallet, denominations }
      })
      assert.equal(await pool.clock.run(codeOf(pool.pay('base'))), 'no price')
    }
    assertUntouched(pool, 'base')
  })

  it('needs a chain and a currency of the pool’s', async () => {
    const pool = await poolOf(['litecoin'])
    assert.match(await codeOf(pool.pay('monero')), /no such chain/)
    assert.match(
      await codeOf(pool.pay('litecoin', { currency: 'gold' })),
      /no such currency/
    )
  })

  it('answers the engine’s own refusal, with nothing sent', async () => {
    const pool = await poolOf(['cosmoshub', 'litecoin'])
    assert.equal(
      await pool.clock.minutes(
        assert.rejects(
          pool.pay('cosmoshub', { address: 'invalid' }),
          (error: unknown) =>
            error instanceof EngineRefused &&
            error.engineCode === 'INTERNAL_ERROR' &&
            error.code === 'refused by the engine'
        )
      ),
      0
    )
    // Words that mean a wait on one chain mean nothing on another:
    pool.fake.next('makeSpend', {
      how: 'refuse',
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'account sequence mismatch'
    })
    assert.equal(
      await pool.clock.run(codeOf(pool.pay('litecoin'))),
      'refused by the engine'
    )
    assertUntouched(pool, 'cosmoshub')
  })
})

describe('the queue', () => {
  it('lets a request go after five minutes, with nothing sent', async () => {
    const pool = await poolOf(['ripple'])
    pool.funding('ripple').held.add('height')
    pool.fake.next('broadcastTx', ...Array<Fault>(9).fill({ how: 'hang' }))
    const first = codeOf(pool.pay('ripple'))
    const start = pool.clock.now().getTime()
    let waited = 0
    const second = codeOf(pool.pay('ripple')).then(code => {
      waited = pool.clock.now().getTime() - start
      return code
    })
    await pool.clock.pass(150 * SECONDS)
    pool.funding('ripple').held.clear()
    assert.equal(await pool.clock.run(second), 'busy')
    assert.equal(waited, 5 * MINUTES)
    assert.equal(await pool.clock.run(first), 'unresolved')
    assert.equal(pool.kinds().length, 1)
    // The one that left is not waited for:
    assert.equal(
      await pool.clock.run(codeOf(pool.pay('ripple'))),
      'wallet on hold'
    )
  })

  it('does not hold one wallet back for another', async () => {
    const pool = await poolOf(['ripple', 'litecoin'])
    pool.funding('ripple').held.add('height')
    const slow = codeOf(pool.pay('ripple'))
    assert.equal(await pool.clock.minutes(pool.pay('litecoin')), 0)
    assert.equal(pool.sent('litecoin').length, 1)
    assert.equal(await pool.clock.run(slow), 'wallets loading')
  })
})

describe('the broadcast', () => {
  it('sends once when its answer is lost', async () => {
    const pool = await poolOf(['litecoin'])
    pool.fake.next('broadcastTx', { how: 'work, then hang' })
    const paid = await pool.clock.run(pool.pay('litecoin'))
    assert.equal(pool.fake.count('broadcastTx'), 2)
    assert.equal(pool.fake.count('makeSpend'), 1)
    assert.deepEqual(
      pool.sent('litecoin').map(({ txid }) => txid),
      [paid.txid]
    )
    assert.deepEqual(pool.kinds(), ['intent', 'sent', 'saved'])
  })

  it('sends once when it is slower than its limit, with another behind it', async () => {
    const pool = await poolOf(['litecoin'])
    pool.fake.next('broadcastTx', { how: 'slow', ms: 200 * SECONDS })
    const both = Promise.all([pool.pay('litecoin'), pool.pay('litecoin')])
    const [first, second] = await pool.clock.run(both)
    // One try, then the handle is in use until the engine is done:
    assert.ok(pool.fake.count('broadcastTx') > 10)
    assert.deepEqual(
      pool.sent('litecoin').map(({ txid }) => txid),
      [first.txid, second.txid]
    )
    assert.equal(pool.kinds().filter(kind => kind === 'saved').length, 2)
  })

  it('leaves a payment unresolved after three failures, and on hold', async () => {
    const pool = await poolOf(['litecoin'])
    pool.fake.next('broadcastTx', failed(), failed(), failed())
    const order = { key: 'fund:a', address: 'payeeA' }
    const minutes = await pool.clock.minutes(
      assert.rejects(pool.pay('litecoin', order), (error: any) => {
        assert.equal(error.code, 'unresolved')
        assert.equal(error.intentId, pool.lines().pop().id)
        return true
      })
    )
    assert.equal(minutes, 20 / 60)
    assert.equal(pool.fake.count('broadcastTx'), 3)
    assert.deepEqual(pool.kinds(), ['intent'])
    assert.equal(pool.budget.totals(DAY).day.spent, 10)

    // Its own repeat is unresolved. Any other payment finds the hold:
    for (const restarted of [false, true]) {
      if (restarted) pool.restartService()
      assert.equal(
        await pool.clock.run(codeOf(pool.pay('litecoin', order))),
        'unresolved'
      )
      assert.equal(
        await pool.clock.run(
          codeOf(pool.pay('litecoin', { address: 'payeeA' }))
        ),
        'wallet on hold'
      )
      assert.equal(pool.fake.count('makeSpend'), 1)
      assert.equal(pool.budget.totals(DAY).day.spent, 10)
    }
    assert.equal(pool.sent('litecoin').length, 0)
  })

  it('finds a payment that the chain took and the engine calls failed', async () => {
    const pool = await poolOf(['litecoin'])
    pool.fake.next('broadcastTx', broadcastFailed('work, then fail'))
    pool.fake.onCall = route => {
      if (route === 'getTransactions') pool.fake.pollAll()
    }
    const paid = await pool.clock.run(pool.pay('litecoin'))
    assert.equal(pool.fake.count('broadcastTx'), 3)
    assert.equal(pool.fake.count('getTransactions'), 1)
    assert.equal(pool.fake.count('saveTx'), 0)
    assert.equal(pool.sent('litecoin')[0].txid, paid.txid)
    assert.deepEqual(pool.kinds(), ['intent', 'sent', 'saved'])
  })

  it('is over at once when the handle or the session is gone', async () => {
    for (const code of [
      'OBJECT_EXPIRED',
      'OBJECT_NOT_FOUND',
      'OBJECT_SESSION_MISMATCH',
      'INVALID_SESSION',
      'SESSION_EXPIRED'
    ]) {
      const pool = await poolOf(['solana'])
      pool.fake.next('broadcastTx', failed(code))
      const work = codeOf(pool.pay('solana'))
      assert.equal(await pool.clock.minutes(work), 0, code)
      assert.equal(await work, 'unresolved')
      // The chain gave no txid, so there is nothing to look for:
      assert.equal(pool.fake.count('getTransactions'), 0)
      await pool.clock.run(pool.spender.reconcile())
      assert.equal(pool.fake.count('getTransactions'), 0)
      assert.equal(pool.ledger.state.open.size, 1)
    }
  })

  it('is over four minutes after its first try', async () => {
    const pool = await poolOf(['solana'])
    pool.fake.next('broadcastTx', { how: 'slow', ms: 10 * MINUTES })
    const work = codeOf(pool.pay('solana'))
    const minutes = await pool.clock.minutes(work)
    assert.equal(await work, 'unresolved')
    assert.ok(minutes > 3.5 && minutes <= 4, String(minutes))

    // A try that begins late in them is cut short:
    pool.restartService()
    pool.ledger.append({
      kind: 'void',
      intent: pool.lines().pop().id,
      reason: 'settled'
    })
    pool.fake.next(
      'broadcastTx',
      { how: 'hang' },
      ...Array<Fault>(15).fill(failed('OBJECT_IN_USE')),
      { how: 'hang' }
    )
    assert.equal(await pool.clock.minutes(codeOf(pool.pay('solana'))), 4)
  })

  it('takes no txid from a signature that the broadcast will change', async () => {
    const pool = await poolOf(['solana'])
    const answer = (txid: string): Fault => ({
      how: 'answer',
      body: {
        objectId: 'tx',
        saved: true,
        transaction: { txid, signedTx: '', nativeAmount: '-101000' }
      }
    })
    pool.fake.next('signTx', answer('provisional'))
    pool.fake.next('broadcastTx', answer('final'))
    pool.fake.next('saveTx', answer('final'))
    await pool.clock.run(pool.pay('solana'))
    const [, intent, sent] = pool.lines()
    assert.deepEqual([intent.txid, sent.txid], [null, 'final'])
  })

  it('has a payment that was not saved keep its wallet until it shows', async () => {
    const pool = await poolOf(['litecoin'])
    for (const fault of [
      {
        how: 'answer',
        body: { ok: true, saved: false, saveError: 'full', objectId: 'tx' }
      },
      { how: 'hang' }
    ] as const) {
      pool.funding('litecoin').held.add('balance')
      pool.fake.next('saveTx', fault)
      const paid = await pool.clock.run(
        pool.pay('litecoin', { key: `fund:${fault.how}`, address: 'payee' })
      )
      const sent = pool.sent('litecoin')
      assert.equal(sent[sent.length - 1].txid, paid.txid)
      assert.equal(pool.kinds().pop(), 'sent')
      assert.match(pool.logs.pop() ?? '', /was sent and not saved/)
      // Its repeat has its answer, and nothing else leaves the wallet:
      assert.deepEqual(
        await pool.pay('litecoin', {
          key: `fund:${fault.how}`,
          address: 'payee'
        }),
        paid
      )
      await pool.clock.run(pool.spender.reconcile())
      assert.equal(
        await pool.clock.run(codeOf(pool.pay('litecoin'))),
        'wallet on hold'
      )
      pool.funding('litecoin').held.clear()
      await pool.clock.pass(20 * SECONDS)
      await pool.clock.run(pool.spender.reconcile())
      assert.equal(pool.kinds().pop(), 'saved')
      assert.equal(pool.fake.count('saveTx'), fault.how === 'answer' ? 1 : 3)
      await pool.clock.run(pool.pay('litecoin'))
    }
  })

  it('is unresolved when the ledger cannot take what came after it', async () => {
    const pool = await poolOf(['litecoin'])
    pool.fake.onCall = route => {
      if (route === 'broadcastTx') pool.ledger.close()
    }
    const order = { key: 'fund:a', address: 'payeeA' }
    assert.equal(
      await pool.clock.run(codeOf(pool.pay('litecoin', order))),
      'unresolved'
    )
    pool.fake.onCall = () => {}
    pool.startService()
    assert.equal(await codeOf(pool.pay('litecoin', order)), 'unresolved')
    assert.equal(pool.sent('litecoin').length, 1)
    // The wallet's own poll shows it, and that closes it:
    await pool.clock.pass(20 * SECONDS)
    await pool.clock.run(pool.spender.reconcile())
    const paid = await pool.pay('litecoin', order)
    assert.equal(paid.txid, pool.sent('litecoin')[0].txid)
  })

  it('has its txid in the log when the ledger cannot take it', async () => {
    // Its intent has no txid, so it would be nowhere:
    const pool = await poolOf(['solana'])
    pool.fake.onCall = route => {
      if (route === 'broadcastTx') pool.ledger.close()
    }
    const work = pool.clock.run(pool.pay('solana'))
    await assert.rejects(work, (error: SpendRefused) => {
      const [{ txid }] = pool.sent('solana')
      const { id, txid: known } = pool.lines().slice(-1)[0]
      assert.equal(known, null)
      assert.deepEqual([error.code, error.intentId], ['unresolved', id])
      assert.ok(error.message.includes(`was sent as ${txid}`))
      assert.ok(pool.logs.join().includes(`${id} was sent as ${txid}`))
      return true
    })
  })

  it('is in the ledger once when a crash comes at its broadcast or save', async () => {
    for (const pluginId of PLUGIN_IDS) {
      for (const route of ['broadcastTx', 'saveTx'] as const) {
        const name = `${pluginId} ${route}`
        const pool = await poolOf([pluginId])
        pool.fake.onCall = called => {
          if (called === route) pool.ledger.close()
        }
        const order = { key: 'fund:a', address: 'payeeA' }
        await pool.clock.run(codeOf(pool.pay(pluginId, order)))
        pool.fake.onCall = () => {}
        pool.restartService()

        // Whatever is asked, no second one is made:
        const isKnown = route === 'saveTx'
        const again = codeOf(pool.pay(pluginId, order))
        assert.equal(await again, isKnown ? 'done' : 'unresolved', name)
        const other = await pool.clock.run(codeOf(pool.pay(pluginId)))
        assert.equal(other, 'wallet on hold', name)
        assert.equal(pool.sent(pluginId).length, 1, name)
        assert.ok(pool.budget.totals(DAY).day.spent > 0, name)

        // The wallet shows it, but one with no txid needs a person:
        const [{ id, txid }] = pool.lines().filter(l => l.kind === 'intent')
        await pool.clock.pass(MINUTES)
        await pool.clock.run(pool.spender.reconcile())
        if (txid === null && !isKnown) {
          assert.equal(pool.ledger.state.open.size, 1, name)
          const [paid] = pool.sent(pluginId)
          pool.ledger.append({ kind: 'sent', intent: id, txid: paid.txid })
          await pool.clock.run(pool.spender.reconcile())
        }
        assert.equal(pool.ledger.state.open.size, 0, name)
        assert.deepEqual(pool.kinds(), ['intent', 'sent', 'saved'], name)
        await pool.clock.run(pool.pay(pluginId))
      }
    }
  })

  it('logs what the engine said when no try worked', async () => {
    const pool = await poolOf(['litecoin'])
    const gone = failed('OBJECT_NOT_FOUND')
    pool.fake.next('broadcastTx', failed(), gone)
    const work = codeOf(pool.pay('litecoin'))
    assert.equal(await pool.clock.run(work), 'unresolved')
    assert.match(pool.logs.join(), /unresolved: .* answered BROADCAST_FAILED/)
  })

  it('logs the first refusal also when the engine stops after it', async () => {
    for (const later of [
      [failed('ENGINE_SHUTTING_DOWN'), failed('ENGINE_SHUTTING_DOWN')],
      [{ how: 'hang' }, { how: 'hang' }]
    ] as Fault[][]) {
      const pool = await poolOf(['litecoin'])
      pool.fake.next('broadcastTx', failed(), ...later)
      const work = codeOf(pool.pay('litecoin'))
      assert.equal(await pool.clock.run(work), 'unresolved')
      assert.match(pool.logs.join(), /unresolved: .* answered BROADCAST_FAILED/)
    }
    // Before a refusal of the chain, the last error says the most:
    const pool = await poolOf(['litecoin'])
    pool.fake.next('broadcastTx', failed('NETWORK_ERROR'), failed(), failed())
    const work = codeOf(pool.pay('litecoin'))
    assert.equal(await pool.clock.run(work), 'unresolved')
    assert.match(pool.logs.join(), /unresolved: .* answered BROADCAST_FAILED/)
  })

  it('logs it also when the wallet cannot be read after that', async () => {
    const pool = await poolOf(['litecoin'])
    const gone = failed('INVALID_SESSION')
    pool.fake.next('broadcastTx', failed(), gone)
    pool.fake.next('getTransactions', failed('NETWORK_ERROR'))
    const work = codeOf(pool.pay('litecoin'))
    assert.equal(await pool.clock.run(work), 'unresolved')
    assert.match(
      pool.logs.join(),
      /unresolved: .* answered BROADCAST_FAILED, and then .* NETWORK_ERROR/
    )
  })

  it('is told as sent when the wallet shows it and the ledger is gone', async () => {
    const pool = await poolOf(['litecoin'])
    pool.fake.next('broadcastTx', broadcastFailed('work, then fail'))
    pool.fake.onCall = route => {
      if (route !== 'getTransactions') return
      pool.fake.pollAll()
      pool.ledger.close()
    }
    const work = pool.clock.run(pool.pay('litecoin'))
    await assert.rejects(work, (error: SpendRefused) => {
      const [{ txid }] = pool.sent('litecoin')
      assert.equal(error.code, 'unresolved')
      assert.equal(error.sent?.txid, txid)
      assert.ok(pool.logs.join().includes(`was sent as ${txid}`))
      return true
    })
  })

  it('counts on the day it was reserved, however late it is sent', async () => {
    const pool = await poolOf(['litecoin'], '2026-12-31T23:59:50.000Z')
    pool.fake.next('broadcastTx', { how: 'slow', ms: 30 * SECONDS })
    await pool.clock.run(pool.pay('litecoin'))
    assert.equal(pool.clock.now().getUTCFullYear(), 2027)
    for (const restarted of [false, true]) {
      if (restarted) pool.restartService()
      assert.deepEqual(pool.kinds('2026-12'), ['intent', 'sent', 'saved'])
      assert.equal(pool.budget.totals('2026-12-31').day.spent, 10)
      assert.equal(pool.budget.totals('2026-12-31').month.spent, 10)
      assert.equal(pool.budget.totals('2027-01-01').month.spent, 0)
    }
  })
})

/** Holds a wallet's next number back, by the poll that brings it. */
const NUMBER_POLL: Record<string, PollKind> = {
  base: 'number',
  cosmoshub: 'number',
  osmosis: 'number',
  ripple: 'balance',
  stellar: 'balance',
  thorchainrune: 'number'
}

describe('the number a payment is signed with', () => {
  it('is waited for when it is late, on every chain that counts', async () => {
    for (const [pluginId, poll] of Object.entries(NUMBER_POLL)) {
      // To a new address the ATOM and Osmosis nodes refuse the old number, and
      // to one paid before nothing does until the service reads it:
      for (const address of ['payeeA', 'payeeB']) {
        const pool = await poolOf([pluginId])
        const wallet = pool.funding(pluginId)
        const chain = pool.fake.chain(pluginId)
        const late = pool.fake.beginPoll(wallet)
        await pool.clock.run(pool.pay(pluginId, { address: 'payeeA' }))
        if (pluginId !== 'base') late()
        wallet.held.add(poll)
        chain.mine()
        if (poll === 'number') pool.fake.poll(wallet)

        const signed = pool.fake.count('signTx')
        const second = pool.pay(pluginId, { address })
        await pool.clock.pass(60 * SECONDS)
        assert.equal(pool.sent(pluginId).length, 1, pluginId)
        const simulates = pluginId === 'cosmoshub' || pluginId === 'osmosis'
        assert.equal(
          pool.fake.count('signTx') > signed,
          !(simulates && address === 'payeeB'),
          `${pluginId} to ${address}`
        )
        wallet.held.clear()
        await pool.clock.run(second)
        const [first, next] = pool.sent(pluginId)
        assert.equal(next.number, (first.number ?? BigInt(0)) + BigInt(1))
        assert.equal(pool.fake.count('broadcastTx'), 2)
        assert.equal(pool.ledger.state.open.size, 0)
      }
    }
  })

  it('is waited for when it is one too high', async () => {
    const chains = ['stellar', 'cosmoshub', 'osmosis', 'thorchainrune']
    for (const pluginId of chains) {
      for (const address of ['payeeA', 'payeeB']) {
        const pool = await poolOf([pluginId])
        pool.funding(pluginId).pollsInBroadcast = true
        await pool.clock.run(pool.pay(pluginId, { address: 'payeeA' }))
        const second = pool.pay(pluginId, { address })
        await pool.clock.pass(10 * SECONDS)
        assert.equal(pool.sent(pluginId).length, 1, pluginId)
        await pool.clock.run(second)
        const [first, next] = pool.sent(pluginId)
        assert.equal(next.number, (first.number ?? BigInt(0)) + BigInt(1))
        assert.equal(pool.fake.count('broadcastTx'), 2)
        assert.equal(pool.ledger.state.open.size, 0)
      }
    }
  })

  it('waits on Base while the last payment is unconfirmed', async () => {
    for (const currency of ['base', 'base-usdc']) {
      const pool = await poolOf(['base'])
      await pool.clock.run(pool.pay('base', { currency }))
      // Asked for before the first confirms:
      await pool.clock.run(pool.pay('base'))
      assert.deepEqual(
        pool.sent('base').map(({ number }) => number),
        [BigInt(0), BigInt(1)]
      )
      assert.ok(pool.fake.count('makeSpend') > 2)
      assert.equal(pool.ledger.state.open.size, 0)
    }
  })

  it('is believed past the next one after a minute, and not before', async () => {
    const pool = await poolOf(['base'])
    const { address } = pool.funding('base')
    const chain = pool.fake.chain('base')
    await pool.clock.run(pool.pay('base'))
    for (let i = 0; i < 3; ++i) {
      chain.pay({ from: address, to: 'lane', amount: BigInt(1) })
    }
    chain.mine()
    pool.fake.pollAll()
    const work = pool.pay('base')
    await pool.clock.pass(59 * SECONDS)
    assert.equal(pool.fake.count('broadcastTx'), 1)
    assert.ok((await pool.clock.minutes(work)) < 0.1)
    assert.equal(pool.lines()[pool.lines().length - 3].signedWith, '4')
  })

  it('must be the same all that minute', async () => {
    const pool = await poolOf(['base'])
    const { address } = pool.funding('base')
    const chain = pool.fake.chain('base')
    await pool.clock.run(pool.pay('base'))
    const lane = (): void => {
      chain.pay({ from: address, to: 'lane', amount: BigInt(1) })
      chain.mine()
      pool.fake.pollAll()
    }
    lane()
    const work = pool.pay('base')
    await pool.clock.pass(41 * SECONDS)
    lane()
    await pool.clock.pass(41 * SECONDS)
    assert.equal(pool.fake.count('broadcastTx'), 1)
    // One look that shows no number begins the minute again:
    pool.funding('base').garbled = true
    await pool.clock.pass(5 * SECONDS)
    pool.funding('base').garbled = false
    await pool.clock.pass(41 * SECONDS)
    assert.equal(pool.fake.count('broadcastTx'), 1)
    await pool.clock.run(work)
    assert.equal(pool.fake.count('broadcastTx'), 2)
  })

  it('is not held to a payment that no block has', async () => {
    const pool = await poolOf(['thorchainrune'])
    pool.fake.next('getTransactions', {
      how: 'answer',
      body: {
        transactions: [{ txid: 'dropped', isSend: true, blockHeight: 0 }],
        total: 1
      }
    })
    assert.equal(await pool.clock.minutes(pool.pay('thorchainrune')), 0)
    assert.equal(pool.sent('thorchainrune')[0].number, BigInt(0))
  })

  it('is not below a wallet’s own confirmed sends, with none in the ledger', async () => {
    const pool = await poolOf(['base'])
    const wallet = pool.funding('base')
    const chain = pool.fake.chain('base')
    wallet.held.add('number')
    for (let i = 0; i < 2; ++i) {
      chain.pay({ from: wallet.address, to: 'lane', amount: BigInt(1) })
    }
    chain.add('payee', null, BigInt(1e6))
    chain.pay({ from: 'payee', to: wallet.address, amount: BigInt(1) })
    chain.mine()
    pool.fake.pollAll()
    const work = pool.pay('base')
    await pool.clock.pass(60 * SECONDS)
    assert.equal(pool.sent('base').length, 2)
    // The history is read once a turn:
    assert.equal(pool.fake.count('getTransactions'), 1)
    wallet.held.clear()
    await pool.clock.run(work)
    assert.equal(pool.sent('base')[2].number, BigInt(2))
  })

  it('is remembered by a new month’s service', async () => {
    const pool = await poolOf(['ripple'], '2026-12-31T23:50:00.000Z')
    const wallet = pool.funding('ripple')
    await pool.clock.run(pool.pay('ripple'))
    wallet.held.add('balance')
    await pool.clock.pass(20 * MINUTES)
    await pool.clock.run(pool.pay('ripple').catch(() => {}))
    pool.restartService()
    const work = pool.pay('ripple')
    await pool.clock.pass(90 * SECONDS)
    assert.equal(pool.fake.count('broadcastTx'), 1)
    wallet.held.clear()
    await pool.clock.run(work)
    assert.equal(pool.lines('2027-01')[1].signedWith, '7000002')
  })
})

describe('a payment that the chain dropped', () => {
  const drop = (pool: Pool, pluginId: string, ...txids: string[]): void => {
    for (const txid of txids) pool.fake.chain(pluginId).drop(txid)
    pool.fake.pollAll()
  }
  const settle = (pool: Pool, intent: string): void => {
    pool.ledger.append({ kind: 'void', intent, reason: 'settled' })
  }

  it('stops an XRP wallet until each one is voided, and is named', async () => {
    const pool = await poolOf(['ripple'])
    await pool.clock.run(pool.pay('ripple'))
    const one = await pool.clock.run(pool.pay('ripple'))
    const two = await pool.clock.run(pool.pay('ripple'))
    drop(pool, 'ripple', two.txid, one.txid)

    const refused = async (): Promise<string> => {
      assert.equal(
        await pool.clock.run(codeOf(pool.pay('ripple'))),
        'wallets loading'
      )
      return pool.logs.pop() ?? ''
    }
    assert.match(await refused(), new RegExp(`dropped ${one.id}, ${two.id}$`))
    settle(pool, one.id)
    const log = await refused()
    assert.ok(log.includes(two.id) && !log.includes(one.id), log)
    settle(pool, two.id)
    await pool.clock.run(pool.pay('ripple'))
    assert.deepEqual(
      pool.sent('ripple').map(({ number }) => number),
      [BigInt(7000001), BigInt(7000002)]
    )
  })

  it('stops a Base wallet until its number is used by hand', async () => {
    const pool = await poolOf(['base'])
    const wallet = pool.funding('base')
    const chain = pool.fake.chain('base')
    await pool.clock.run(pool.pay('base'))
    const order = { key: 'fund:dropped', address: 'payeeA' }
    const dropped = await pool.clock.run(pool.pay('base', order))
    drop(pool, 'base', dropped.txid)

    // First the wallet still waits for it, then its number is the old one:
    for (const resynced of [false, true]) {
      if (resynced) await pool.clock.run(pool.engine.resync(wallet.id))
      pool.fake.pollAll()
      assert.equal(
        await pool.clock.run(codeOf(pool.pay('base'))),
        'wallets loading'
      )
      const log = pool.logs.pop() ?? ''
      assert.match(log, resynced ? /its number/ : /not confirmed/)
      assert.match(log, new RegExp(`${dropped.id}$`))
      assertUntouched(pool, 'base', 2)
    }
    pool.fake.calls.length = 0

    chain.pay({ from: wallet.address, to: 'by hand', amount: BigInt(1) })
    chain.mine()
    pool.fake.pollAll()
    settle(pool, dropped.id)
    assert.throws(() => chain.sendAgain(dropped.txid), /not the next/)
    const again = await pool.clock.run(pool.pay('base', order))
    assert.notEqual(again.id, dropped.id)
    assert.deepEqual(
      pool
        .sent('base')
        .filter(({ to }) => to === 'payeeA')
        .map(({ number }) => number),
      [BigInt(2)]
    )
  })
})

/** The polls a chain's payment needs after an engine restart, but balances. */
const RESTART_POLL: Record<string, PollKind | undefined> = {
  algorand: 'number',
  base: 'number',
  bitcoin: undefined,
  cardano: 'height',
  cosmoshub: 'number',
  dogecoin: undefined,
  litecoin: undefined,
  osmosis: 'number',
  ripple: 'height',
  solana: undefined,
  stellar: undefined,
  thorchainrune: 'number',
  tron: 'height'
}

describe('what the engine has not read', () => {
  it('is waited for after a restart, on every chain', async () => {
    assert.deepEqual(Object.keys(RESTART_POLL), PLUGIN_IDS)
    for (const [pluginId, poll] of Object.entries(RESTART_POLL)) {
      const pool = await poolOf([pluginId])
      const wallet = pool.funding(pluginId)
      if (poll != null) wallet.held.add(poll)
      else wallet.held.add('balance')
      if (poll !== 'height') {
        await pool.clock.run(pool.pay(pluginId))
        pool.fake.chain(pluginId).mine()
      }
      pool.fake.restart()
      const before = pool.fake.count('broadcastTx')
      const work = pool.pay(pluginId)
      await pool.clock.pass(100 * SECONDS)
      assert.equal(pool.fake.count('broadcastTx'), before, pluginId)
      wallet.held.clear()
      await pool.clock.run(work)
      assert.equal(pool.fake.count('broadcastTx'), before + 1, pluginId)
      assert.equal(pool.ledger.state.open.size, 0)
    }
  })

  it('ends as `wallets loading` after three minutes, with nothing left', async () => {
    const cases: Array<
      [string, (pool: Pool) => Promise<void> | void, number?]
    > = [
      // Not synced:
      [
        'litecoin',
        pool => {
          pool.fake.restart()
          pool.funding('litecoin').held.add('balance')
        }
      ],
      // No new block:
      [
        'ripple',
        pool => {
          pool.funding('ripple').held.add('height')
        }
      ],
      [
        'tron',
        pool => {
          pool.funding('tron').held.add('height')
        }
      ],
      [
        'cardano',
        pool => {
          pool.funding('cardano').held.add('height')
        }
      ],
      // The plugin says so:
      [
        'algorand',
        pool => {
          pool.funding('algorand').held.add('number')
          pool.fake.restart()
        }
      ],
      [
        'cardano',
        pool => {
          pool.funding('cardano').held.add('number')
          pool.fake.restart()
        }
      ],
      [
        'cosmoshub',
        async pool => {
          await pool.clock.run(pool.pay('cosmoshub'))
          pool.funding('cosmoshub').held.add('number')
          pool.fake.restart()
        },
        1
      ],
      [
        'base',
        async pool => {
          pool.fake.chain('base').stalled = true
          await pool.clock.run(pool.pay('base'))
        },
        1
      ],
      // The number is old, or in bytes that nobody can read:
      [
        'thorchainrune',
        async pool => {
          await pool.clock.run(pool.pay('thorchainrune'))
          pool.funding('thorchainrune').held.add('number')
          pool.fake.restart()
        },
        1
      ],
      ...['base', 'cosmoshub', 'ripple', 'stellar'].map(
        (pluginId): [string, (pool: Pool) => void] => [
          pluginId,
          pool => {
            pool.funding(pluginId).garbled = true
          }
        ]
      )
    ]
    for (const [pluginId, prepare, intents = 0] of cases) {
      const pool = await poolOf([pluginId])
      await prepare(pool)
      const key = 'fund:waits'
      const address = 'payeeW'
      const work = codeOf(pool.pay(pluginId, { key, address }))
      const minutes = await pool.clock.minutes(work)
      assert.equal(await work, 'wallets loading', pluginId)
      assert.equal(minutes, 3, pluginId)
      assertUntouched(pool, pluginId, intents)
      assert.match(pool.logs.pop() ?? '', /was not signed: /)
      // Its key is free, so the same request is a first one:
      const wallet = pool.funding(pluginId)
      wallet.held.clear()
      wallet.garbled = false
      pool.fake.chain(pluginId).stalled = false
      await pool.clock.run(pool.pay(pluginId, { key, address }))
      assert.equal(pool.sent(pluginId).length, intents + 1)
    }
  })

  it('is a new block on XRP, Tron and Cardano, however long none came', async () => {
    for (const pluginId of ['ripple', 'tron', 'cardano']) {
      const pool = await poolOf([pluginId])
      const wallet = pool.funding(pluginId)
      wallet.held.add('height')
      await pool.clock.pass(60 * MINUTES)
      assert.ok(wallet.height > 0)
      const work = pool.pay(pluginId)
      await pool.clock.pass(2 * MINUTES)
      assert.equal(pool.fake.count('makeSpend'), 0, pluginId)
      wallet.held.clear()
      await pool.clock.run(work)
      assert.equal(pool.sent(pluginId).length, 1)
      assert.equal(pool.ledger.state.open.size, 0)
    }
  })
})

describe('one transaction for one payment', () => {
  const equal = { address: 'payeeA', nativeAmount: '1500000' }

  it('makes two equal payments two transactions', async () => {
    for (const pluginId of ['algorand', 'tron']) {
      const pool = await poolOf([pluginId])
      pool.fake.chain(pluginId).answersRepeats = true
      const [one, two] = await pool.clock.run(
        Promise.all([pool.pay(pluginId, equal), pool.pay(pluginId, equal)])
      )
      assert.notEqual(one.txid, two.txid)
      assert.equal(
        pool.fake.chain(pluginId).balance('payeeA'),
        BigInt(3000000),
        pluginId
      )
    }
  })

  it('gives Algorand’s max-spend the memo too', async () => {
    const pool = await poolOf(['algorand'])
    pool.addWallet('algorand', 'spend', BigInt(1e6), BigInt(0))
    pool.fake.pollAll()
    await pool.clock.run(pool.spender.sendHome(home('algorand', null)))
    const memos = pool.fake.calls
      .filter(({ route }) => /MaxSpendable|makeSpend/.test(route))
      .map(({ body }) => body.spendInfo.memos)
    const { id } = pool.lines().find(line => line.kind === 'intent')
    assert.deepEqual(memos, Array(2).fill([{ type: 'text', value: id }]))
  })

  it('voids a payment that the broadcast answers with another one’s txid', async () => {
    const pool = await poolOf(['solana'])
    const asset = pool.chains.get('solana')?.assets.get('solana')
    assert.ok(asset != null)
    asset.dailyFunds = 2
    const { txid } = await pool.clock.run(pool.pay('solana', equal))
    pool.fake.next('broadcastTx', {
      how: 'answer',
      body: {
        objectId: 'tx',
        transaction: {
          txid,
          signedTx: '',
          nativeAmount: '-7000',
          networkFee: '1000'
        }
      }
    })
    const order = { ...equal, key: 'fund:second' }
    assert.equal(
      await pool.clock.run(codeOf(pool.pay('solana', order))),
      'busy'
    )
    assert.deepEqual(pool.kinds(), [
      'intent',
      'sent',
      'saved',
      'intent',
      'void'
    ])
    assert.equal(pool.budget.totals(DAY).day.spent, 1)
    assert.equal(pool.ledger.state.fundsOn(DAY, 'solana'), 1)
    assert.equal(pool.ledger.state.open.size, 0)

    const again = await pool.clock.run(pool.pay('solana', order))
    assert.notEqual(again.txid, txid)
    assert.equal(pool.sent('solana').length, 2)
    // That was the last of the day's two:
    assert.equal(
      await pool.clock.run(codeOf(pool.pay('solana'))),
      'blocked: pool budget'
    )
  })

  it('stops before the intent when the txid is known by then', async () => {
    const pool = await poolOf(['litecoin'])
    const { txid } = await pool.clock.run(pool.pay('litecoin', equal))
    pool.fake.next('signTx', {
      how: 'answer',
      body: {
        objectId: 'tx',
        transaction: { txid, signedTx: '', nativeAmount: '-7000' }
      }
    })
    const order = { ...equal, key: 'fund:second' }
    assert.equal(
      await pool.clock.run(codeOf(pool.pay('litecoin', order))),
      'blocked: payment amount'
    )
    assertUntouched(pool, 'litecoin', 1)
    assert.equal(pool.fake.count('broadcastTx'), 1)
    await pool.clock.run(pool.pay('litecoin', order))
    assert.equal(pool.sent('litecoin').length, 2)
  })

  it('has a repeat go through on a chain without coins', async () => {
    const pool = await poolOf(['base'])
    const { txid } = await pool.clock.run(pool.pay('base', equal))
    const sign = pool.engine.sign.bind(pool.engine)
    pool.engine.sign = async objectId => {
      const staged = await sign(objectId)
      return { ...staged, transaction: { ...staged.transaction, txid } }
    }
    const order = { ...equal, key: 'fund:second' }
    assert.equal(await pool.clock.run(codeOf(pool.pay('base', order))), 'busy')
    assertUntouched(pool, 'base', 1)
    pool.engine.sign = sign
    await pool.clock.run(pool.pay('base', order))
    assert.equal(pool.sent('base').length, 2)
  })

  it('sends a voided payment again with its own old txid', async () => {
    const pool = await poolOf(['litecoin'])
    pool.fake.next('broadcastTx', failed(), failed(), failed())
    const order = { ...equal, key: 'fund:a' }
    await pool.clock.run(codeOf(pool.pay('litecoin', order)))
    const [intent] = pool.lines().slice(-1)
    pool.ledger.append({ kind: 'void', intent: intent.id, reason: 'settled' })
    const again = await pool.clock.run(pool.pay('litecoin', order))
    assert.equal(again.txid, intent.txid)
    assert.equal(pool.sent('litecoin').length, 1)
  })
})

/** The spend wallet's whole balance of one asset, home. */
const home = (pluginId: string, token: string | null): HomeOrder => ({
  purpose: 'return',
  leaseId: null,
  chain: pluginId,
  currency: token ?? pluginId,
  tokenId: token == null ? null : `${token}Id`,
  walletId: 'spend',
  run: null
})

describe('a wallet’s whole balance', () => {
  async function withSpendWallet(
    pluginId: string,
    coin = BigInt(1e6)
  ): Promise<Pool> {
    const pool = await poolOf([pluginId])
    pool.addWallet(pluginId, 'spend', coin)
    pool.fake.pollAll()
    return pool
  }

  it('goes home as the token and then the coin, on each spend chain', async () => {
    for (const pluginId of ['ripple', 'solana', 'algorand', 'base']) {
      const pool = await withSpendWallet(pluginId)
      const chain = pool.fake.chain(pluginId)
      const token = await pool.clock.run(
        pool.spender.sendHome(home(pluginId, TOKENS[pluginId]))
      )
      const coin = await pool.clock.run(
        pool.spender.sendHome(home(pluginId, null))
      )
      assert.equal(token.nativeAmount, '1000000000')
      // All but its own fee and the token's:
      const fee = pluginId === 'base' ? 1400 : 1000
      assert.equal(coin.nativeAmount, String(999000 - fee), pluginId)
      assert.equal(coin.feeNative, String(fee))
      assert.equal(chain.balance('spendAddress'), BigInt(0))
      assert.equal(pool.fake.count('broadcastTx'), 2)
      assert.equal(pool.ledger.state.open.size, 0)
      const [intent] = pool.lines().filter(line => line.kind === 'intent')
      assert.equal(intent.source, 'spend')
      assert.equal(intent.address, `${pluginId}FundingAddress`)
      assert.equal(intent.key, null)
    }
  })

  it('is no zero that comes of a node that did not answer', async () => {
    const pool = await withSpendWallet('stellar')
    const most = (nativeAmount: string): Fault => ({
      how: 'answer',
      body: { nativeAmount }
    })
    pool.fake.next('getMaxSpendable', most('0'))
    pool.fake.next('makeSpend', failed('NETWORK_ERROR'))
    const send = async (): Promise<any> =>
      await pool.clock.run(pool.spender.sendHome(home('stellar', null)))
    assert.equal(await codeOf(send()), 'refused by the engine')
    assertUntouched(pool, 'stellar')
    // Nor is one that is only too low the whole balance:
    pool.fake.next('getMaxSpendable', most('0'), most('400000'))
    assert.equal((await send()).nativeAmount, '999000')
  })

  it('is no zero for a THORChain fee that nobody can read', async () => {
    const pool = await withSpendWallet('thorchainrune')
    const chain = pool.fake.chain('thorchainrune')
    pool.fake.onCall = route => {
      if (route === 'getMaxSpendable') chain.down = true
    }
    const work = codeOf(pool.spender.sendHome(home('thorchainrune', null)))
    assert.equal(await pool.clock.run(work), 'refused by the engine')
    pool.fake.onCall = () => {}
    chain.down = false
    const paid = await pool.clock.run(
      pool.spender.sendHome(home('thorchainrune', null))
    )
    assert.equal(paid.nativeAmount, '999000')
  })

  it('goes home from Base also when it is less than its dearer maximum', async () => {
    // A payment costs 1,000, and the maximum leaves 1,400 for it:
    for (const coin of [1001, 1200, 1400, 1401]) {
      const pool = await withSpendWallet('base', BigInt(coin))
      const send = async (): Promise<any> =>
        await pool.clock.run(pool.spender.sendHome(home('base', null)))
      const paid = await send()
      assert.ok(Number(paid.nativeAmount) >= 1, String(coin))
      assert.equal(await codeOf(send()), 'nothing to send', String(coin))
    }
    const pool = await withSpendWallet('base', BigInt(1000))
    const work = codeOf(pool.spender.sendHome(home('base', null)))
    assert.equal(await pool.clock.run(work), 'nothing to send')
  })

  it('is all of a token also when its maximum was too low once', async () => {
    const pool = await withSpendWallet('base')
    pool.fake.next('getMaxSpendable', {
      how: 'answer',
      body: { nativeAmount: '0' }
    })
    const work = pool.spender.sendHome(home('base', TOKENS.base))
    assert.equal((await pool.clock.run(work)).nativeAmount, '1000000000')
  })

  it('goes home from Cardano down to its smallest payment', async () => {
    // Core's own search begins at half of it, which is less than that:
    for (const coin of [1200000, 1500000, 2500000]) {
      const pool = await withSpendWallet('cardano', BigInt(coin))
      const work = pool.spender.sendHome(home('cardano', null))
      const { nativeAmount } = await pool.clock.run(work)
      const left = coin - 1000 - Number(nativeAmount)
      assert.ok(left >= 0 && left <= 1000, `${coin} left ${left}`)
    }
    const pool = await withSpendWallet('cardano', BigInt(500000))
    const work = codeOf(pool.spender.sendHome(home('cardano', null)))
    assert.equal(await pool.clock.run(work), 'nothing to send')
    pool.fake.pollAll()
    pool.fake.next('makeSpend', failed('NETWORK_ERROR'))
    const unread = codeOf(pool.spender.sendHome(home('cardano', null)))
    assert.equal(await pool.clock.run(unread), 'refused by the engine')
  })

  it('leaves nothing that Cardano takes for a fee uncounted', async () => {
    const pool = await poolOf(['cardano'])
    // It leaves less than an output can have, which goes to the fee:
    const rest = 500000
    pool.addWallet('cardano', 'small', BigInt(4e6))
    const chain = pool.chains.get('cardano')
    assert.ok(chain != null)
    chain.fundingWalletId = 'small'
    pool.fake.pollAll()
    const nativeAmount = String(4e6 - 1000 - rest)
    const paid = await pool.clock.run(pool.pay('cardano', { nativeAmount }))
    assert.equal(paid.feeNative, String(1000 + rest))
    const [intent] = pool.lines().filter(line => line.kind === 'intent')
    assert.equal(intent.feeNative, paid.feeNative)
    assert.equal(pool.budget.totals(DAY).day.spent, paid.feeMicros)

    // One that the day has no room for is not sent:
    pool.addWallet('cardano', 'next', BigInt(4e6))
    chain.fundingWalletId = 'next'
    pool.fake.pollAll()
    pool.fake.rates.set('cardano', 1e3)
    assert.equal(
      await pool.clock.run(codeOf(pool.pay('cardano', { nativeAmount }))),
      'blocked: pool budget'
    )
    assert.equal(pool.fake.count('broadcastTx'), 1)
  })

  it('is not begun with a payment that its receiver cannot have', async () => {
    // These plugins refuse it as they sign it:
    for (const pluginId of ['algorand', 'ripple', 'stellar']) {
      const pool = await poolOf([pluginId])
      pool.fake.chain(pluginId).reserve = BigInt(1e7)
      assert.equal(
        await pool.clock.run(codeOf(pool.pay(pluginId))),
        'refused by the engine',
        pluginId
      )
      assertUntouched(pool, pluginId)
      assert.equal(pool.fake.count('broadcastTx'), 0)
    }
  })

  it('is never refused for the budget', async () => {
    const pool = await withSpendWallet('solana')
    pool.fake.rates.set('solana', 1e9)
    assert.equal(
      await pool.clock.run(codeOf(pool.pay('solana'))),
      'blocked: pool budget'
    )
    await pool.clock.run(pool.spender.sendHome(home('solana', null)))
    assert.equal(pool.budget.totals(DAY).day.remaining, 0)
  })

  it('is refused when there is nothing, and when the wallet is on hold', async () => {
    const pool = await withSpendWallet('solana', BigInt(1000))
    assert.equal(
      await pool.clock.run(codeOf(pool.spender.sendHome(home('solana', null)))),
      'nothing to send'
    )
    pool.fake.chain('solana').add('spendAddress', null, BigInt(1e6))
    pool.fake.next('broadcastTx', failed(), failed(), failed())
    pool.fake.pollAll()
    const work = codeOf(pool.spender.sendHome(home('solana', null)))
    assert.equal(await pool.clock.run(work), 'unresolved')
    assert.equal(
      await pool.clock.minutes(
        assert.rejects(pool.spender.sendHome(home('solana', null)), {
          code: 'wallet on hold'
        })
      ),
      0
    )
  })

  it('is not sent from an old view while the nodes are down', async () => {
    const pool = await withSpendWallet('solana')
    const chain = pool.fake.chain('solana')
    const wallet = pool.fake.wallet('spend')
    // The lane spent, and the wallet does not know:
    chain.pay({ from: 'spendAddress', to: 'lane', amount: BigInt(5e5) })
    chain.down = true
    assert.equal(wallet.ratio, 1)
    // The second one joins the reading that the first one began:
    for (let i = 0; i < 2; ++i) {
      const work = codeOf(pool.spender.sendHome(home('solana', null)))
      assert.equal(await pool.clock.minutes(work), 3)
      assert.equal(await work, 'wallets loading')
      assert.equal(pool.fake.count('resync'), 1)
      assert.equal(pool.fake.count('signTx'), 0)
      assertUntouched(pool, 'solana')
    }
    chain.down = false
    const paid = await pool.clock.run(
      pool.spender.sendHome(home('solana', null))
    )
    assert.equal(paid.nativeAmount, String(5e5 - 2000))
  })

  it('waits for its last payment to confirm, whatever comes in meanwhile', async () => {
    const pool = await withSpendWallet('solana')
    const chain = pool.fake.chain('solana')
    chain.stalled = true
    await pool.clock.run(pool.spender.sendHome(home('solana', 'sol-usdc')))
    const work = pool.spender.sendHome(home('solana', null))
    chain.add('spendAddress', null, BigInt(7e5))
    await pool.clock.pass(60 * SECONDS)
    assert.equal(pool.fake.count('resync'), 1)
    assert.equal(pool.fake.count('broadcastTx'), 1)
    chain.stalled = false
    const paid = await pool.clock.run(work)
    assert.equal(pool.fake.count('resync'), 2)
    assert.equal(paid.nativeAmount, String(17e5 - 2000))
  })

  it('waits for a payment to it that is queued, open or unconfirmed', async () => {
    const pool = await withSpendWallet('solana')
    const chain = pool.fake.chain('solana')
    const topUp = { address: 'spendAddress', nativeAmount: '1500000' }

    // Queued behind a slow one, and then with no answer:
    pool.fake.next(
      'broadcastTx',
      { how: 'slow', ms: 40 * SECONDS },
      { how: 'work, then hang' }
    )
    const slow = pool.pay('solana')
    const queued = pool.pay('solana', topUp)
    await pool.clock.pass(SECONDS)
    const work = pool.spender.sendHome(home('solana', null))
    await pool.clock.pass(30 * SECONDS)
    assert.equal(pool.fake.count('resync'), 0)
    chain.stalled = true
    await pool.clock.run(Promise.all([slow, queued]))
    // Sent, and not in a block:
    await pool.clock.pass(20 * SECONDS)
    assert.equal(pool.fake.count('resync'), 0)
    chain.stalled = false
    const paid = await pool.clock.run(work)
    assert.equal(paid.nativeAmount, String(25e5 - 1000))
  })

  it('reads again when a payment comes in while it reads', async () => {
    const pool = await withSpendWallet('solana')
    const wallet = pool.fake.wallet('spend')
    wallet.held.add('balance')
    const work = pool.spender.makeCurrent('spend')
    await pool.clock.pass(5 * SECONDS)
    assert.equal(pool.fake.count('resync'), 1)
    await pool.clock.run(pool.pay('solana', { address: 'spendAddress' }))
    wallet.held.clear()
    await pool.clock.run(work)
    assert.equal(pool.fake.count('resync'), 2)
    // It stays current until something happens, also for two at once:
    await pool.clock.run(
      Promise.all([
        pool.spender.makeCurrent('spend'),
        pool.spender.makeCurrent('spend')
      ])
    )
    assert.equal(pool.fake.count('resync'), 2)
    // A new engine has read nothing. Two at once make one reading:
    pool.fake.restart()
    wallet.held.add('balance')
    const both = Promise.all([
      pool.spender.makeCurrent('spend'),
      pool.spender.makeCurrent('spend')
    ])
    await pool.clock.pass(10 * SECONDS)
    assert.equal(pool.fake.count('resync'), 3)
    // And one that starts in the middle of it has it begin again:
    pool.fake.restart()
    await pool.clock.pass(10 * SECONDS)
    wallet.held.clear()
    await pool.clock.run(both)
    assert.equal(pool.fake.count('resync'), 4)
    await pool.clock.run(pool.spender.sendHome(home('solana', null)))
    assert.equal(pool.fake.count('resync'), 4)
  })

  it('is read again for one that needs a newer view than the one under way', async () => {
    const pool = await withSpendWallet('solana')
    const wallet = pool.fake.wallet('spend')
    wallet.held.add('balance')
    const first = pool.spender.makeCurrent('spend')
    await pool.clock.pass(10 * SECONDS)
    const since = pool.clock.now().getTime()
    const second = pool.spender.makeCurrent('spend', since)
    wallet.held.clear()
    assert.equal(pool.fake.count('resync'), 1)
    await pool.clock.run(Promise.all([first, second]))
    assert.equal(pool.fake.count('resync'), 2)
    // What the second one read is new enough for both:
    await pool.clock.run(pool.spender.makeCurrent('spend', since))
    assert.equal(pool.fake.count('resync'), 2)
  })

  it('is read to its end when nobody waits any more, and not from an old look', async () => {
    const pool = await withSpendWallet('solana')
    const wallet = pool.fake.wallet('spend')
    wallet.held.add('balance')
    const first = codeOf(pool.spender.makeCurrent('spend'))
    assert.equal(await pool.clock.minutes(first), 3)
    assert.equal(await first, 'wallets loading')
    wallet.held.clear()
    await pool.clock.pass(MINUTES)
    assert.equal(pool.spender.isCurrent('spend'), true)
    await pool.clock.run(pool.spender.makeCurrent('spend'))
    assert.equal(pool.fake.count('resync'), 1)
    const since = pool.clock.now().getTime()
    await pool.clock.run(pool.spender.makeCurrent('spend', since))
    assert.equal(pool.fake.count('resync'), 2)
  })

  it('begins again after 45 minutes, however often it is asked for', async () => {
    const pool = await withSpendWallet('solana')
    pool.fake.chain('solana').down = true
    const began = pool.clock.now().getTime()
    const passed = (): number => pool.clock.now().getTime() - began
    const resyncs: number[] = []
    while (passed() < 85 * MINUTES) {
      const work = codeOf(pool.spender.makeCurrent('spend'))
      assert.equal(await pool.clock.run(work), 'wallets loading')
      resyncs.push(pool.fake.count('resync'))
      await pool.clock.pass(2 * MINUTES)
    }
    assert.equal(resyncs[0], 1)
    assert.equal(resyncs[resyncs.length - 1], 2)
  })

  it('is read again when the wallet has other tokens than it read', async () => {
    const pool = await withSpendWallet('solana')
    const wallet = pool.fake.wallet('spend')
    const enable = (tokenId: string): void => {
      wallet.enabledTokenIds = [...wallet.enabledTokenIds, tokenId]
    }
    await pool.clock.run(pool.spender.makeCurrent('spend'))
    enable('late')
    await pool.clock.run(pool.spender.makeCurrent('spend'))
    assert.equal(pool.fake.count('resync'), 2)
    // Also when they change while it reads:
    pool.fake.restart()
    wallet.held.add('balance')
    const work = pool.spender.makeCurrent('spend')
    await pool.clock.pass(10 * SECONDS)
    assert.equal(pool.fake.count('resync'), 3)
    enable('later')
    wallet.held.clear()
    await pool.clock.run(work)
    assert.equal(pool.fake.count('resync'), 4)
  })

  it('waits for a payment to an address that turned up as it was read', async () => {
    const pool = await withSpendWallet('litecoin')
    const wallet = pool.fake.wallet('spend')
    const chain = pool.fake.chain('litecoin')
    wallet.held.add('balance')
    const work = codeOf(pool.spender.makeCurrent('spend'))
    await pool.clock.pass(10 * SECONDS)
    assert.equal(pool.fake.count('resync'), 1)
    // One on its way to the wallet's next address:
    chain.stalled = true
    const order = { address: 'spendAddressx1', nativeAmount: '60000' }
    await pool.clock.run(pool.pay('litecoin', order))
    // Which another look at the wallet learns of first:
    wallet.freshAddress = 'spendAddressx1'
    await pool.spender.addressesOf({
      walletId: 'spend',
      pluginId: 'litecoin'
    })
    wallet.held.clear()
    assert.equal(await pool.clock.run(work), 'wallets loading')
    assert.equal(pool.spender.isCurrent('spend'), false)
    chain.stalled = false
    await pool.clock.run(pool.spender.makeCurrent('spend'))
    assert.equal(pool.fake.count('resync'), 2)
  })

  it('is not made current, or changed, after its limit or a stop', async () => {
    for (const ends of ['limit', 'stop']) {
      const pool = await withSpendWallet('solana')
      pool.fake.wallet('spend').held.add('balance')
      let prepared = 0
      const work = pool.spender.makeAllCurrent({
        walletIds: ['spend'],
        made: new Set(),
        limitMs: MINUTES,
        prepare: async () => {
          prepared += 1
          return false
        }
      })
      await pool.clock.pass(2 * MINUTES)
      await work
      // The last look is answered when the reading's 45 minutes are over:
      const wallet = pool.fake.wallet('spend')
      await pool.clock.pass(42 * MINUTES + 50 * SECONDS)
      pool.fake.next('wallet', { how: 'slow', ms: 25 * SECONDS })
      await pool.clock.pass(9 * SECONDS)
      const before = prepared
      wallet.held.clear()
      if (ends === 'stop') pool.stopping.begin()
      await pool.clock.pass(2 * MINUTES)
      assert.equal(prepared, before, ends)
      assert.equal(pool.spender.isCurrent('spend'), false, ends)
      assert.equal(pool.fake.count('resync'), 1)
    }
  })

  it('is made by the reading under way when all wallets are read', async () => {
    const pool = await withSpendWallet('solana')
    const wallet = pool.fake.wallet('spend')
    wallet.held.add('balance')
    const first = codeOf(pool.spender.makeCurrent('spend'))
    assert.equal(await pool.clock.run(first), 'wallets loading')
    const all = pool.spender.makeAllCurrent({
      walletIds: ['spend'],
      made: new Set(),
      // It was begun before this, and ends after it:
      endedSince: pool.clock.now().getTime(),
      limitMs: 10 * MINUTES,
      prepare: async () => false
    })
    await pool.clock.pass(2 * MINUTES)
    wallet.held.clear()
    assert.deepEqual(await pool.clock.run(all), new Map())
    assert.equal(pool.spender.isCurrent('spend'), true)
    assert.equal(pool.fake.count('resync'), 1)
  })

  it('is kept once when nobody waited for it, and not for long', async () => {
    const pool = await withSpendWallet('solana')
    const wallet = pool.fake.wallet('spend')
    const readAll = async (since?: number): Promise<number> => {
      const late = await pool.clock.run(
        pool.spender.makeAllCurrent({
          walletIds: ['spend'],
          made: new Set(),
          endedSince: since,
          limitMs: 10 * MINUTES,
          prepare: async () => false
        })
      )
      assert.equal(late.size, wallet.held.size)
      return pool.fake.count('resync')
    }
    const readLate = async (): Promise<number> => {
      wallet.held.add('balance')
      const resyncs = await readAll()
      wallet.held.clear()
      await pool.clock.pass(5 * MINUTES)
      return resyncs
    }
    assert.equal(await readLate(), 1)
    await pool.clock.pass(70 * MINUTES)
    assert.equal(await readAll(), 1)
    // That it was looked at again makes it no newer:
    const now = pool.clock.now().getTime()
    assert.equal(pool.spender.isReadSince('spend', now - 60 * MINUTES), false)
    assert.equal(pool.spender.isReadSince('spend', now - 80 * MINUTES), true)
    // The next one is not given what this one was:
    assert.equal(await readAll(), 2)
    assert.equal(await readLate(), 3)
    await pool.clock.pass(80 * MINUTES)
    assert.equal(await readAll(), 4)
    // Nor is it given what one was that asked for this wallet alone:
    assert.equal(await readLate(), 5)
    await pool.clock.run(pool.spender.makeCurrent('spend'))
    assert.equal(pool.fake.count('resync'), 5)
    assert.equal(await readAll(), 6)
    // Nor to one that needs a view of its own:
    assert.equal(await readLate(), 7)
    assert.equal(await readAll(pool.clock.now().getTime()), 8)
  })

  it('is no newer than the last moment it was not known to be read', async () => {
    const readBeside = async (
      pool: Pool,
      made = new Set<string>()
    ): Promise<(seconds: number) => boolean> => {
      const start = pool.clock.now().getTime()
      const late = await pool.clock.run(
        pool.spender.makeAllCurrent({
          walletIds: ['spend', 'other'],
          made,
          limitMs: 10 * MINUTES,
          prepare: async () => false
        })
      )
      assert.equal(late.size, 0)
      return seconds =>
        pool.spender.isReadSince('spend', start + seconds * SECONDS)
    }
    const withTwo = async (): Promise<Pool> => {
      const pool = await withSpendWallet('solana')
      pool.addWallet('solana', 'other', BigInt(1e6))
      pool.fake.pollAll()
      pool.fake.onCall = route => {
        if (route !== 'resync') return
        const { body } = pool.fake.calls[pool.fake.calls.length - 1]
        // Both are read long before their calls are answered:
        const ms = (body.walletId === 'other' ? 55 : 50) * SECONDS
        pool.fake.next('resync', { how: 'work, then slow', ms })
      }
      return pool
    }
    // By when its resync was asked for, when the first look finds it read:
    const pool = await withTwo()
    const isSince = await readBeside(pool)
    assert.ok(pool.clock.now().getTime() >= Date.parse(NOON) + 55 * SECONDS)
    assert.deepEqual([isSince(0), isSince(1)], [true, false])

    // Nobody knows that of a new one, which has no resync:
    const added = await withTwo()
    const isNewSince = await readBeside(added, new Set(['spend']))
    assert.equal(added.spender.isCurrent('spend'), true)
    assert.equal(isNewSince(-3600), false)

    // By the start of the last look that found it unfinished:
    const slow = await withTwo()
    slow.fake.wallet('spend').held.add('balance')
    slow.clock.after(94 * SECONDS, () => {
      slow.fake.next('wallet', { how: 'slow', ms: 23 * SECONDS })
    })
    slow.clock.after(110 * SECONDS, () => {
      slow.fake.wallet('spend').held.clear()
    })
    const isSlowSince = await readBeside(slow)
    // That one began at 95 seconds, was answered at 118, and was the last one:
    const took = (slow.clock.now().getTime() - Date.parse(NOON)) / SECONDS
    assert.ok(took >= 120 && took < 125, String(took))
    assert.deepEqual([isSlowSince(95), isSlowSince(96)], [true, false])
  })

  it('is told to read by no older reading once it is current', async () => {
    const pool = await withSpendWallet('solana')
    let looks = 0
    const current: boolean[] = []
    pool.fake.onCall = route => {
      if (route === 'resync') current.push(pool.spender.isCurrent('spend'))
      // Its addresses are known by then, and its resync comes next:
      if (route !== 'wallet' || ++looks !== 2) return
      pool.fake.next('wallet', { how: 'slow', ms: 28 * SECONDS })
    }
    const readAll = async (limitMs: number): Promise<Map<string, unknown>> =>
      await pool.spender.makeAllCurrent({
        walletIds: ['spend'],
        made: new Set(),
        limitMs,
        prepare: async () => false
      })
    // The chain is polled at 40 seconds, between the two resyncs there would be:
    await pool.clock.pass(16 * SECONDS)
    assert.equal((await pool.clock.run(readAll(10 * SECONDS))).size, 1)
    assert.equal(looks, 2)
    // Nobody waits for that reading now, and it is over for another engine:
    pool.fake.restart()
    await pool.clock.run(pool.engine.touch())
    await pool.clock.pass(11 * SECONDS)
    const late = await pool.clock.run(readAll(10 * MINUTES))
    assert.equal(late.size, 0)
    await pool.clock.pass(MINUTES)
    assert.equal(pool.spender.isCurrent('spend'), true)
    assert.ok(!current.includes(true), current.join())
  })

  it('is as new as its last reading, also one that was kept before', async () => {
    const pool = await withSpendWallet('litecoin')
    const wallet = pool.fake.wallet('spend')
    const chain = pool.fake.chain('litecoin')
    const readAll = async (): Promise<number> => {
      const late = await pool.clock.run(
        pool.spender.makeAllCurrent({
          walletIds: ['spend'],
          made: new Set(),
          limitMs: 10 * MINUTES,
          prepare: async () => false
        })
      )
      return late.size
    }
    wallet.held.add('balance')
    assert.equal(await readAll(), 1)
    wallet.held.clear()
    await pool.clock.pass(2 * MINUTES)
    // Another address turns up in the next look, with a payment to it that is
    // in no block yet. So the wallet is read again, which takes five minutes:
    chain.stalled = true
    wallet.freshAddress = 'spendAddressx1'
    await pool.clock.run(pool.pay('litecoin', { address: 'spendAddressx1' }))
    wallet.freshAddress = 'spendAddressx1'
    pool.fake.onCall = route => {
      if (route === 'resync') wallet.slowPolls = 3 * 5
    }
    pool.clock.after(MINUTES, () => {
      chain.stalled = false
    })
    assert.equal(await readAll(), 0)
    assert.equal(pool.fake.count('resync'), 2)
    const now = pool.clock.now().getTime()
    assert.equal(pool.spender.isReadSince('spend', now - MINUTES), true)
  })

  it('is not read by a kept view until a look confirms that', async () => {
    const pool = await withSpendWallet('solana')
    const wallet = pool.fake.wallet('spend')
    wallet.held.add('balance')
    await pool.clock.run(codeOf(pool.spender.makeCurrent('spend')))
    wallet.held.clear()
    await pool.clock.pass(5 * MINUTES)
    assert.equal(pool.spender.isCurrent('spend'), true)
    // Its nodes are behind again:
    wallet.slowPolls = 3 * 15
    wallet.ratio = 0.999
    const read = async (): Promise<Map<string, unknown>> =>
      await pool.clock.run(
        pool.spender.makeAllCurrent({
          walletIds: ['spend'],
          made: new Set(),
          limitMs: 10 * MINUTES,
          prepare: async () => false
        })
      )
    assert.match(String((await read()).get('spend')), /in time/)
    assert.equal(pool.spender.isCurrent('spend'), false)
    assert.deepEqual(await read(), new Map())
    assert.equal(pool.fake.count('resync'), 1)
    // Which makes it no newer:
    const since = pool.clock.now().getTime() - 10 * MINUTES
    assert.equal(pool.spender.isReadSince('spend', since), false)
  })

  it('says why it is late, also when nobody waits any more', async () => {
    const pool = await withSpendWallet('solana')
    const wallet = pool.fake.wallet('spend')
    wallet.held.add('balance')
    const read = async (): Promise<unknown> =>
      await pool.clock.run(
        pool.spender.makeCurrent('spend').catch((error: unknown) => error)
      )
    assert.match(String(await read()), /in time/)
    assert.deepEqual(pool.logs, [])
    pool.fake.next(
      'wallet',
      ...Array(1000).fill({ ...broadcastFailed(), code: 'INTERNAL_ERROR' })
    )
    await pool.clock.pass(10 * MINUTES)
    // Once, however often it failed:
    assert.equal(pool.logs.length, 1)
    assert.match(pool.logs[0], /Wallet spend is not read: .*INTERNAL_ERROR/)
    assert.match(String(await read()), /INTERNAL_ERROR/)
    // It is over at its limit, which the next one to ask is told with it:
    await pool.clock.pass(35 * MINUTES)
    assert.match(pool.logs[1], /in 45 minutes: .*INTERNAL_ERROR/)
    pool.fake.clearFaults()
    assert.match(String(await read()), /in 45 minutes: .*INTERNAL_ERROR/)
    assert.doesNotMatch(String(await read()), /in 45 minutes/)
    assert.equal(pool.fake.count('resync'), 2)
  })

  it('is over when the engine starts again and nobody waits', async () => {
    const pool = await withSpendWallet('solana')
    const wallet = pool.fake.wallet('spend')
    wallet.held.add('balance')
    await pool.clock.run(codeOf(pool.spender.makeCurrent('spend')))
    pool.fake.restart()
    await pool.clock.pass(10 * MINUTES)
    assert.equal(pool.fake.count('resync'), 1)
    wallet.held.clear()
    await pool.clock.run(pool.spender.makeCurrent('spend'))
    assert.equal(pool.fake.count('resync'), 2)
  })

  it('waits five minutes after a resync that failed', async () => {
    const pool = await withSpendWallet('solana')
    pool.fake.next('resync', { how: 'work, then hang' }, broadcastFailed())
    const read = async (): Promise<string> =>
      await pool.clock.run(codeOf(pool.spender.makeCurrent('spend')))
    assert.equal(await read(), 'engine unavailable')
    assert.equal(pool.fake.count('resync'), 1)
    assert.equal(await read(), 'refused by the engine')
    assert.equal(pool.fake.count('resync'), 2)
    await pool.clock.pass(8 * MINUTES)
    assert.equal(pool.fake.count('resync'), 3)
    assert.equal(pool.spender.isCurrent('spend'), true)
  })

  it('is refused when the engine restarted since it was read', async () => {
    const pool = await withSpendWallet('solana')
    pool.fake.next('broadcastTx', { how: 'slow', ms: 50 * SECONDS })
    const first = codeOf(pool.pay('solana'))
    const work = codeOf(pool.spender.sendHome(home('solana', null)))
    await pool.clock.pass(45 * SECONDS)
    assert.equal(pool.fake.count('resync'), 1)
    pool.fake.restart()
    await pool.clock.pass(3 * MINUTES)
    assert.equal(await pool.clock.run(work), 'wallets loading')
    assert.equal(pool.fake.count('getMaxSpendable'), 0)
    await pool.clock.run(first)
  })

  it('is read once by a timer that ends a little early', async () => {
    const pool = await withSpendWallet('solana')
    const { clock } = pool
    const after = clock.after.bind(clock)
    clock.after = (ms, run) => after(ms === MINUTES ? ms - 1 : ms, run)
    const since = clock.now().getTime() + MINUTES
    // The second one has what the first one read:
    await clock.run(pool.spender.makeCurrent('spend', since))
    await clock.run(pool.spender.makeCurrent('spend', since))
    assert.equal(pool.fake.count('resync'), 1)
    assert.equal(pool.spender.isSince('spend', since), true)
  })

  it('waits two quiet minutes after a lease’s return began', async () => {
    const pool = await withSpendWallet('solana')
    const chain = pool.fake.chain('solana')
    // Current, and old once a lane has had the wallet:
    await pool.clock.run(pool.spender.makeCurrent('spend'))
    const { id } = pool.ledger.append({
      kind: 'lease',
      key: 'lease:1',
      body: {
        ...RUN,
        requestId: 'lease-1',
        chain: 'solana',
        ttlMinutes: 1,
        currency: null,
        nativeAmount: null
      },
      walletId: 'spend',
      expiresAt: '2026-12-10T13:00:00.000Z'
    })
    // A lane that holds it can spend at any time, so no view is good twice:
    await pool.clock.run(pool.spender.makeCurrent('spend'))
    await pool.clock.run(pool.spender.makeCurrent('spend'))
    assert.equal(pool.fake.count('resync'), 3)
    pool.ledger.append({ kind: 'returning', lease: id })
    const work = pool.spender.sendHome(home('solana', null))
    // A send signed on the phone lands late:
    await pool.clock.pass(115 * SECONDS)
    chain.pay({ from: 'spendAddress', to: 'lane', amount: BigInt(3e5) })
    assert.equal(pool.fake.count('resync'), 3)
    const paid = await pool.clock.run(work)
    assert.equal(paid.nativeAmount, String(7e5 - 2000))
    // What was read after those minutes is good for the same return:
    await pool.clock.run(pool.spender.makeCurrent('spend'))
    const resyncs = pool.fake.count('resync')
    await pool.clock.run(pool.spender.makeCurrent('spend'))
    assert.equal(pool.fake.count('resync'), resyncs)
  })
})

describe('a swept key', () => {
  async function withKeys(...keys: string[]): Promise<Pool> {
    const pool = await poolOf(['litecoin'])
    for (const key of keys) {
      pool.fake.paperKeys.set(key, `${key}Address`)
      pool.fake.chain('litecoin').add(`${key}Address`, null, BigInt(50000))
    }
    return pool
  }
  const sweep = async (pool: Pool, key: string): Promise<any> =>
    await pool.spender.sweep({
      chain: 'litecoin',
      currency: 'litecoin',
      privateKeys: [key],
      keyHash: `${key}Hash`,
      run: RUN
    })

  it('brings in all it holds, and never names the key', async () => {
    const pool = await withKeys('secretKey')
    const paid = await pool.clock.run(sweep(pool, 'secretKey'))
    assert.equal(paid.nativeAmount, '49000')
    const [, intent] = pool.lines()
    assert.equal(intent.source, 'secretKeyHash')
    assert.equal(intent.walletId, 'litecoinFunding')
    assert.equal(intent.purpose, 'recovery')
    assert.ok(!JSON.stringify(pool.lines()).includes('"secretKey"'))
  })

  it('holds the key and not the funding wallet', async () => {
    const pool = await withKeys('one', 'two')
    pool.fake.next('broadcastTx', failed(), failed(), failed())
    assert.equal(await pool.clock.run(codeOf(sweep(pool, 'one'))), 'unresolved')
    pool.fake.chain('litecoin').fee += BigInt(1)
    assert.equal(
      await pool.clock.run(codeOf(sweep(pool, 'one'))),
      'wallet on hold'
    )
    await pool.clock.run(sweep(pool, 'two'))
    await pool.clock.run(pool.pay('litecoin'))
  })

  it('never takes the bytes of another key’s sweep for its own', async () => {
    const pool = await withKeys('one')
    const chain = pool.fake.chain('litecoin')
    const { txid } = await pool.clock.run(sweep(pool, 'one'))
    chain.drop(txid)
    pool.fake.paperKeys.set('two', 'oneAddress')
    assert.equal(
      await pool.clock.run(codeOf(sweep(pool, 'two'))),
      'blocked: payment amount'
    )
    assert.deepEqual(pool.kinds(), ['intent', 'sent', 'saved'])
  })

  it('answers what the engine says of an empty one, at once', async () => {
    const pool = await withKeys()
    const work = assert.rejects(sweep(pool, 'none'), {
      engineCode: 'INTERNAL_ERROR',
      engineMessage: 'Private key has no funds'
    })
    assert.equal(await pool.clock.minutes(work), 0)
    await work
  })

  it('is closed with others in one paged read, behind many newer ones', async () => {
    const keys = ['one', 'two', 'three']
    const pool = await withKeys(...keys)
    const chain = pool.fake.chain('litecoin')
    chain.add('payer', null, BigInt(1e9))
    const payIn = (): void => {
      chain.pay({
        from: 'payer',
        to: 'litecoinFundingAddress',
        amount: BigInt(6000)
      })
    }
    // Older ones, which it has no need to read:
    for (let i = 0; i < 150; ++i) payIn()
    await pool.clock.pass(20 * SECONDS)
    await pool.clock.run(pool.spender.reconcile())
    assert.equal(pool.fake.count('getTransactions'), 0)

    pool.funding('litecoin').held.add('balance')
    for (const key of keys) {
      pool.fake.next('saveTx', { how: 'hang' })
      await pool.clock.run(sweep(pool, key))
    }
    for (let i = 0; i < 150; ++i) {
      await pool.clock.pass(1)
      payIn()
    }
    pool.funding('litecoin').held.clear()
    pool.fake.pollAll()
    const broadcasts = pool.fake.count('broadcastTx')
    assert.equal(pool.ledger.state.open.size, 3)
    await pool.clock.run(pool.spender.reconcile())
    assert.equal(pool.ledger.state.open.size, 0)
    assert.equal(pool.fake.count('getTransactions'), 2)
    assert.equal(pool.fake.count('broadcastTx'), broadcasts)
    const reads = pool.fake.calls.filter(
      ({ route }) => route === 'getTransactions'
    )
    assert.deepEqual(
      reads.map(({ query }) => [
        query.offset,
        query.limit,
        query.spamThreshold
      ]),
      [
        ['0', '99', '0'],
        ['99', '99', '0']
      ]
    )
    const [first] = pool.lines().filter(line => line.kind === 'intent')
    assert.equal(
      Date.parse(first.at) - Date.parse(reads[0].query.startDate),
      180 * MINUTES
    )
  })
})

describe('the reconciler', () => {
  it('leaves a payment alone while its turn goes on', async () => {
    const pool = await poolOf(['litecoin'])
    pool.fake.next('broadcastTx', { how: 'work, then hang' })
    const work = pool.pay('litecoin')
    await pool.clock.pass(30 * SECONDS)
    assert.equal(pool.ledger.state.open.size, 1)
    await pool.clock.run(pool.spender.reconcile())
    assert.deepEqual(pool.kinds(), ['intent'])
    await pool.clock.run(work)
    assert.deepEqual(pool.kinds(), ['intent', 'sent', 'saved'])
  })

  it('takes a payment that is broadcast again as the reconciler left it', async () => {
    const pool = await poolOf(['litecoin'])
    pool.fake.paperKeys.set('one', 'oneAddress')
    pool.fake.chain('litecoin').add('oneAddress', null, BigInt(50000))
    const sweep = async (): Promise<any> =>
      await pool.spender.sweep({
        chain: 'litecoin',
        currency: 'litecoin',
        privateKeys: ['one'],
        keyHash: 'oneHash',
        run: RUN
      })
    pool.fake.next('broadcastTx', failed(), failed(), failed())
    assert.equal(await pool.clock.run(codeOf(sweep())), 'unresolved')

    // A read is out while the same sweep goes out again, and works:
    const late = broadcastFailed('work, then fail')
    pool.fake.next('getTransactions', { how: 'slow', ms: 20 * SECONDS })
    pool.fake.next('broadcastTx', late, { how: 'slow', ms: 40 * SECONDS })
    pool.fake.chain('litecoin').answersRepeats = true
    const read = pool.spender.reconcile()
    const again = sweep()
    await pool.clock.run(read)
    assert.equal((await pool.clock.run(again)).nativeAmount, '49000')
    assert.deepEqual(pool.kinds(), ['intent', 'sent', 'saved'])
    assert.ok(!pool.logs.slice(1).join().includes('unresolved'))
  })

  it('closes the others when one was closed during its read', async () => {
    const pool = await poolOf(['litecoin'])
    for (const key of ['one', 'two']) {
      pool.fake.paperKeys.set(key, `${key}Address`)
      pool.fake.chain('litecoin').add(`${key}Address`, null, BigInt(50000))
      pool.fake.next('saveTx', failed())
      const work = pool.spender.sweep({
        chain: 'litecoin',
        currency: 'litecoin',
        privateKeys: [key],
        keyHash: `${key}Hash`,
        run: RUN
      })
      await pool.clock.run(work)
    }
    await pool.clock.pass(MINUTES)
    pool.logs.length = 0
    pool.fake.next('getTransactions', { how: 'slow', ms: 5 * SECONDS })
    const read = pool.spender.reconcile()
    await pool.clock.pass(SECONDS)
    await pool.clock.run(pool.spender.lookAtSweeps('oneHash'))
    assert.equal(pool.ledger.state.open.size, 1)
    await pool.clock.run(read)
    assert.equal(pool.ledger.state.open.size, 0)
    assert.deepEqual(pool.logs, [])
  })

  it('closes what one wallet shows when another cannot be read', async () => {
    const pool = await poolOf(['litecoin', 'dogecoin'])
    for (const pluginId of ['litecoin', 'dogecoin']) {
      pool.fake.next('saveTx', { how: 'hang' })
      await pool.clock.run(pool.pay(pluginId))
    }
    await pool.clock.pass(20 * SECONDS)
    pool.logs.length = 0
    pool.fake.next('getTransactions', { how: 'hang' })
    const work = pool.spender.reconcile()
    await pool.clock.pass(0)
    assert.equal(pool.ledger.state.open.size, 1)
    assert.equal(await pool.clock.minutes(work), 1)
    assert.match(pool.logs.join(), /were not read/)
    await pool.clock.run(pool.spender.reconcile())
    assert.equal(pool.ledger.state.open.size, 0)
  })
})

describe('a stop', () => {
  it('ends a send home at once, whatever it waits for', async () => {
    const pool = await poolOf(['litecoin'])
    const wallet = pool.addWallet('litecoin', 'spend', BigInt(1e9))
    const home: HomeOrder = {
      purpose: 'return',
      leaseId: null,
      chain: 'litecoin',
      currency: 'litecoin',
      tokenId: null,
      walletId: wallet.id,
      run: null
    }
    // It never becomes current, which takes three minutes to find out:
    wallet.held.add('balance')
    const waiting = codeOf(pool.spender.sendHome(home))
    await pool.clock.pass(10 * SECONDS)
    const stoppedAt = pool.clock.now()
    pool.stopping.begin()
    assert.equal(await pool.clock.run(waiting), 'stopping')
    assert.deepEqual(pool.clock.now(), stoppedAt)

    // And what comes after the stop does not begin:
    const calls = pool.fake.calls.length
    const { id: walletId } = pool.addWallet('litecoin', 'other', BigInt(1e9))
    const late = [
      pool.spender.sendHome({ ...home, walletId }),
      pool.pay('litecoin'),
      pool.spender.sweep({
        chain: 'litecoin',
        currency: 'litecoin',
        privateKeys: ['paper'],
        keyHash: 'hash',
        run: null
      })
    ]
    for (const work of late) assert.equal(await codeOf(work), 'stopping')
    await pool.clock.idle()
    assert.equal(pool.fake.calls.length, calls)
    await pool.spender.finish()
    assert.deepEqual(pool.kinds(), [])
  })

  // What the work under way waits for when the stop comes. Each begins it, and
  // comes to an end just before the payment is to begin:
  const waits: Record<
    string,
    (pool: Pool) => Promise<{ work: Promise<string> }>
  > = {
    async 'the quiet minutes'(pool) {
      const { id } = pool.ledger.append({
        kind: 'lease',
        key: 'lease:1',
        body: {
          ...RUN,
          requestId: 'lease-1',
          chain: 'stellar',
          ttlMinutes: 1,
          currency: null,
          nativeAmount: null
        },
        walletId: 'spend',
        expiresAt: '2026-12-10T13:00:00.000Z'
      })
      pool.ledger.append({ kind: 'returning', lease: id })
      const work = codeOf(pool.spender.sendHome(home('stellar', null)))
      // They end while the payment is still being broadcast:
      await pool.clock.pass(100 * SECONDS)
      return { work }
    },
    async 'the wallet, before a reading'(pool) {
      await pool.clock.run(pool.spender.makeCurrent('spend'))
      pool.fake.next('wallet', { how: 'slow', ms: 25 * SECONDS })
      const work = codeOf(pool.spender.makeCurrent('spend'))
      await pool.clock.idle()
      // Its answer is then that it is not synced, so a reading would begin:
      const wallet = pool.fake.wallet('spend')
      wallet.held.add('balance')
      wallet.ratio = 0.5
      return { work }
    },
    async 'a look at the wallet'(pool) {
      pool.fake.wallet('spend').held.add('balance')
      const work = codeOf(pool.spender.makeCurrent('spend'))
      await pool.clock.pass(9 * SECONDS)
      pool.fake.next('wallet', { how: 'slow', ms: 25 * SECONDS })
      await pool.clock.pass(2 * SECONDS)
      return { work }
    },
    async 'the time between two looks'(pool) {
      pool.fake.wallet('spend').held.add('balance')
      const work = codeOf(pool.spender.makeCurrent('spend'))
      await pool.clock.pass(12 * SECONDS)
      return { work }
    }
  }

  // One chain has the txid in the intent, and the other learns it at the end:
  for (const paying of ['litecoin', 'solana']) {
    for (const [name, begin] of Object.entries(waits)) {
      it(`during ${name} lets a payment on ${paying} end`, async () => {
        const pool = await poolOf(['stellar', paying])
        pool.addWallet('stellar', 'spend', BigInt(1e9))
        pool.fake.pollAll()
        const { work } = await begin(pool)
        const before = pool.kinds().length
        pool.fake.next('broadcastTx', { how: 'slow', ms: 50 * SECONDS })
        const paid = pool.pay(paying)
        await pool.clock.pass(2 * SECONDS)
        assert.deepEqual(pool.kinds().slice(before), ['intent'])
        const resyncs = pool.fake.count('resync')
        pool.stopping.begin()
        assert.equal(await work, 'stopping')
        assert.ok((await pool.clock.minutes(pool.spender.finish())) < 6)
        await paid
        // And nothing begins once that is over:
        await pool.clock.pass(5 * MINUTES)
        assert.deepEqual(pool.kinds().slice(before), [
          'intent',
          'sent',
          'saved'
        ])
        assert.equal(pool.fake.count('resync'), resyncs)
      })
    }

    it(`ends what is queued behind a payment on ${paying}, and not that`, async () => {
      const pool = await poolOf([paying])
      pool.addWallet(paying, 'spend', BigInt(1e9))
      pool.fake.pollAll()
      await pool.clock.run(pool.spender.makeCurrent('spend'))
      pool.fake.next('broadcastTx', { how: 'slow', ms: 50 * SECONDS })
      const paid = pool.pay(paying)
      await pool.clock.pass(SECONDS)
      const queued = [
        codeOf(pool.pay(paying)),
        codeOf(pool.spender.sendHome(home(paying, null)))
      ]
      await pool.clock.pass(SECONDS)
      pool.stopping.begin()
      assert.deepEqual(await Promise.all(queued), ['stopping', 'stopping'])
      assert.ok((await pool.clock.minutes(pool.spender.finish())) < 6)
      await paid
      await pool.clock.pass(10 * MINUTES)
      assert.deepEqual(pool.kinds(), ['intent', 'sent', 'saved'])
    })
  }

  it('sends a payment whose intent was entered the moment before', async () => {
    const pool = await poolOf(['litecoin'])
    const append = pool.ledger.append.bind(pool.ledger)
    pool.ledger.append = entry => {
      if (entry.kind === 'intent') {
        queueMicrotask(() => {
          pool.stopping.begin()
        })
      }
      return append(entry)
    }
    await pool.clock.run(pool.pay('litecoin'))
    assert.deepEqual(pool.kinds(), ['intent', 'sent', 'saved'])
  })

  it('waits for each payment that has its intent, and tries it as often', async () => {
    const pool = await poolOf(['litecoin', 'dogecoin'])
    pool.fake.next('broadcastTx', failed(), failed())
    const paid = [pool.pay('litecoin'), pool.pay('dogecoin')]
    await pool.clock.pass(1 * SECONDS)
    pool.stopping.begin()
    let isOver = false
    const over = pool.spender.finish().then(() => {
      isOver = true
    })
    await pool.clock.pass(5 * SECONDS)
    assert.equal(isOver, false)
    await pool.clock.run(over)
    assert.equal(pool.kinds().filter(kind => kind === 'saved').length, 2)
    await Promise.all(paid)
  })
})
