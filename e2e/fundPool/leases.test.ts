import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { hide } from '../runner/redact'
import { dayCap } from './budget'
import type { Lease } from './leases'
import type { LeaseLine } from './ledger'
import type { FakeRoute, FakeWallet } from './test/fakeEngine'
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
import { closingServices, type Reply, type Service } from './test/service'

const SECONDS = 1000
const MINUTES = 60 * SECONDS
const HOURS = 60 * MINUTES
/** What a new spend wallet holds of its coin, and a replacement is given. */
const COIN = 1e6
const ACTIVATION = '500000'
/** Cardano takes no payment as small as those. */
const scaleOf = (pluginId: string): number => (pluginId === 'cardano' ? 5 : 1)

const openService = closingServices()
const openPool = closingPools()

/** A pool with this many spend wallets on each chain, a week in service. */
async function poolOf(plugins: string[], wallets = 1): Promise<Pool> {
  const pool = await openPool(NOON, plugins)
  for (const [pluginId, chain] of pool.chains) {
    chain.activation = String(Number(ACTIVATION) * scaleOf(pluginId))
    chain.spendWallets = []
    for (let i = 1; i <= wallets; ++i) {
      const walletId = `${pluginId}-spend-${i}`
      chain.spendWallets.push({ walletId, inServiceSince: '2026-12-03' })
      pool.addWallet(pluginId, walletId, BigInt(COIN * scaleOf(pluginId)))
    }
  }
  pool.fake.pollAll()
  return pool
}

let counter = 0

const leaseBody = (
  chain: string,
  over: Partial<LeaseLine['body']> = {}
): LeaseLine['body'] => ({
  requestId: `request-${++counter}`,
  chain,
  ttlMinutes: 10,
  currency: null,
  nativeAmount: null,
  ...RUN,
  ...over
})

const topUp = (chain: string): Partial<LeaseLine['body']> => ({
  currency: chain,
  nativeAmount: '70000'
})

async function lend(
  pool: Pool,
  chain: string,
  over?: Partial<LeaseLine['body']>
): Promise<Lease> {
  return await pool.clock.run(pool.leases.lease(leaseBody(chain, over)))
}

const lost = broadcastFailed('work, then fail')
const refused = broadcastFailed()

/** Lets time pass until something is so, which may take two hours. */
async function until(pool: Pool, isSo: () => boolean): Promise<void> {
  for (let i = 0; !isSo(); ++i) {
    assert.ok(i < 360, 'It never came')
    await pool.clock.pass(20 * SECONDS)
  }
}

/** How many of a kind of entry the ledger has. */
const entries = (pool: Pool, kind: string): number =>
  pool.kinds().filter(item => item === kind).length

const intentsOf = (pool: Pool, purpose: string): any[] =>
  pool
    .lines()
    .filter(line => line.kind === 'intent' && line.purpose === purpose)

const leaseOf = (pool: Pool, walletId: string): string | undefined =>
  pool.ledger.state.leaseOf(walletId)?.stage

const balanceOf = (pool: Pool, chain: string, walletId: string): number =>
  Number(pool.fake.chain(chain).balance(pool.fake.wallet(walletId).address))

/** Gives a wallet a history, of payments in from somebody else. */
function addHistory(
  pool: Pool,
  pluginId: string,
  walletId: string,
  count: number,
  tokenId: string | null = null
): void {
  const chain = pool.fake.chain(pluginId)
  const { address } = pool.fake.wallet(walletId)
  chain.add('somebody', null, BigInt(1e9))
  if (tokenId != null) chain.add('somebody', tokenId, BigInt(1e6))
  for (let i = 0; i < count; ++i) {
    chain.pay({ from: 'somebody', to: address, amount: BigInt(1), tokenId })
  }
  chain.mine()
  pool.fake.pollAll()
}

/** Has a wallet need four minutes for its history each time it reads it. */
function readSlowly(pool: Pool, wallet: FakeWallet): void {
  pool.fake.onCall = route => {
    if (route === 'resync') wallet.slowPolls = 12
  }
}

/** Runs the jobs up to a crash with the activation sent and not `replaced`. */
async function stopAfterActivation(pool: Pool): Promise<void> {
  const { onCall } = pool.fake
  pool.fake.onCall = route => {
    onCall(route)
    if (route === 'saveTx' && intentsOf(pool, 'activation').length > 0) {
      pool.ledger.close()
    }
  }
  pool.startJobs()
  await until(pool, () => !pool.ledger.available)
  pool.fake.onCall = () => {}
  pool.restartService()
  assert.equal(entries(pool, 'replaced'), 0)
}

describe('a lease', () => {
  it('has a wallet for one lane at a time, with its key', async () => {
    const pool = await poolOf(['ripple'], 2)
    pool.fake.wallet('ripple-spend-2').keys = {
      rippleKey: 'the key of the second wallet',
      rippleMnemonic: 'the seed words of the second wallet'
    }
    const one = await lend(pool, 'ripple')
    const [line] = pool.lines().slice(-1)
    assert.deepEqual(one, {
      leaseId: line.id,
      walletType: 'wallet:ripple',
      address: 'ripple-spend-1Address',
      importText: pool.fake.wallet('ripple-spend-1').keys.rippleKey,
      expiresAt: '2026-12-10T12:10:00.000Z',
      topUp: null
    })
    const two = await lend(pool, 'ripple')
    assert.equal(two.importText, 'the seed words of the second wallet')
    assert.equal(two.address, 'ripple-spend-2Address')
    assert.equal(
      await codeOf(lend(pool, 'ripple')),
      'blocked: no free spend wallet'
    )

    // It is free again once it came back, and not before:
    const back = pool.leases.release(one.leaseId)
    await pool.clock.pass(MINUTES)
    assert.equal(leaseOf(pool, 'ripple-spend-1'), 'returning')
    assert.equal(
      await codeOf(lend(pool, 'ripple')),
      'blocked: no free spend wallet'
    )
    await pool.clock.run(back)
    assert.equal((await lend(pool, 'ripple')).address, one.address)
  })

  it('goes to one of two that ask at once for the last wallet', async () => {
    for (const wallets of [1, 2]) {
      const pool = await poolOf(['ripple'], wallets)
      const codes = await pool.clock.run(
        Promise.all([
          codeOf(pool.leases.lease(leaseBody('ripple'))),
          codeOf(pool.leases.lease(leaseBody('ripple')))
        ])
      )
      assert.equal(codes.filter(code => code === 'done').length, wallets)
      assert.equal(entries(pool, 'lease'), wallets)
      assert.equal(pool.ledger.state.openLeases().length, wallets)
    }
  })

  it('is not given for a wallet the engine cannot open', async () => {
    const pool = await poolOf(['ripple'])
    const wallet = pool.fake.wallet('ripple-spend-1')
    wallet.loaded = false
    assert.equal(await codeOf(lend(pool, 'ripple')), 'refused by the engine')
    wallet.loaded = true
    wallet.keys = { rippleKeys: 'another field' }
    assert.equal(await codeOf(lend(pool, 'ripple')), 'engine unavailable')
    wallet.keys = { rippleKey: 'a key of eight or more' }
    pool.fake.next('getAddresses', { how: 'answer', body: { addresses: [] } })
    assert.equal(await codeOf(lend(pool, 'ripple')), 'wallets loading')
    assert.deepEqual(pool.kinds(), [])
    await lend(pool, 'ripple')
  })

  it('is of the next free wallet when one cannot be opened', async () => {
    const pool = await poolOf(['ripple'], 2)
    pool.fake.wallet('ripple-spend-1').loaded = false
    const { address } = await lend(pool, 'ripple')
    assert.equal(address, 'ripple-spend-2Address')
    assert.match(pool.logs.join(), /Wallet ripple-spend-1 cannot be lent/)
    // With none left the first one's own reason is told:
    await assert.rejects(lend(pool, 'ripple'), {
      engineCode: 'WALLET_NOT_FOUND'
    })
    assert.equal(entries(pool, 'lease'), 1)
  })

  it('has no top-up of a token that its wallet does not accept', async () => {
    const pool = await poolOf(['ripple'])
    const [wallet] = pool.chains.get('ripple')?.spendWallets ?? []
    wallet.inServiceSince = '2026-01-01'
    pool.startJobs()
    await until(pool, () => entries(pool, 'replaced') > 0)
    const token = { currency: 'xrp-rlusd', nativeAmount: '70000' }
    await assert.rejects(lend(pool, 'ripple', token), {
      code: 'blocked: no free spend wallet',
      message: /does not accept xrp-rlusd yet/
    })
    assert.equal(entries(pool, 'lease'), 0)
    // It can be lent without it, and with it once a person activated it:
    const { leaseId, address } = await lend(pool, 'ripple')
    await pool.clock.run(pool.leases.release(leaseId))
    pool.fake.chain('ripple').add(address, 'xrp-rlusdId', BigInt(0))
    const lease = await lend(pool, 'ripple', token)
    assert.equal(lease.topUp?.nativeAmount, '70000')
  })

  it('is refused past the caps, and its top-up at them', async () => {
    const pool = await poolOf(['ripple'])
    const spend = (feeMicros: number): void => {
      pool.ledger.append({
        kind: 'record',
        what: 'send',
        chain: 'ripple',
        pluginId: 'ripple',
        currency: 'ripple',
        tokenId: null,
        nativeAmount: '1',
        feeNative: '1',
        feeMicros,
        spreadMicros: 0,
        received: null,
        run: null,
        txid: `past-${++counter}`
      })
    }
    // A lease alone costs nothing, so exactly at the cap it is given:
    spend(dayCap(DAY))
    const { leaseId } = await lend(pool, 'ripple')
    await pool.clock.run(pool.leases.release(leaseId))

    // The return took the day past it:
    assert.equal(await codeOf(lend(pool, 'ripple')), 'blocked: pool budget')
    assert.equal(entries(pool, 'lease'), 1)

    await pool.clock.pass(12 * HOURS)
    spend(dayCap('2026-12-11'))
    const body = leaseBody('ripple', topUp('ripple'))
    const work = codeOf(pool.leases.lease(body))
    assert.equal(await pool.clock.run(work), 'blocked: pool budget')
    assert.deepEqual(intentsOf(pool, 'topUp'), [])
    // That lease began its return, and its request is used up:
    assert.equal(leaseOf(pool, 'ripple-spend-1'), 'returning')
    assert.equal(await codeOf(pool.leases.lease(body)), 'lease over')
    await pool.clock.pass(10 * MINUTES)
    assert.equal(leaseOf(pool, 'ripple-spend-1'), undefined)
  })

  it('counts its top-up as one of the day’s payments', async () => {
    const pool = await poolOf(['ripple'], 2)
    const asset = pool.chains.get('ripple')?.assets.get('ripple')
    assert.ok(asset != null)
    asset.dailyFunds = 1
    await lend(pool, 'ripple', topUp('ripple'))
    assert.equal(
      await codeOf(lend(pool, 'ripple', topUp('ripple'))),
      'blocked: pool budget'
    )
  })

  it('is the same for a repeat, at once, later and after a restart', async () => {
    const pool = await poolOf(['ripple'], 2)
    const body = leaseBody('ripple', topUp('ripple'))
    const [one, two] = await pool.clock.run(
      Promise.all([pool.leases.lease(body), pool.leases.lease({ ...body })])
    )
    assert.deepEqual(two, one)
    assert.equal(one.topUp?.nativeAmount, '70000')
    assert.deepEqual(await pool.clock.run(pool.leases.lease(body)), one)
    pool.restartService()
    assert.deepEqual(await pool.clock.run(pool.leases.lease(body)), one)

    for (const over of [
      { ttlMinutes: 11 },
      { lane: 'another' },
      { nativeAmount: '70001' }
    ]) {
      const other = pool.leases.lease({ ...body, ...over })
      assert.equal(await codeOf(other), 'request id reused')
    }
    assert.equal(entries(pool, 'lease'), 1)
    assert.equal(pool.sent('ripple').length, 1)
    assert.equal(balanceOf(pool, 'ripple', 'ripple-spend-1'), COIN + 70000)

    await pool.clock.run(pool.leases.release(one.leaseId))
    for (const restarted of [false, true]) {
      if (restarted) pool.restartService()
      const reads = pool.fake.count('getRawPrivateKey')
      assert.equal(await codeOf(pool.leases.lease(body)), 'lease over')
      assert.equal(pool.fake.count('getRawPrivateKey'), reads)
    }
    assert.equal(entries(pool, 'lease'), 1)
  })

  it('is the same for a repeat when the wallet has another address since', async () => {
    const pool = await poolOf(['litecoin'])
    const body = leaseBody('litecoin', topUp('litecoin'))
    const first = await pool.clock.run(pool.leases.lease(body))
    await pool.clock.pass(MINUTES)
    const wallet = pool.fake.wallet('litecoin-spend-1')
    const [now] = await pool.clock.run(pool.engine.addresses(wallet.id))
    assert.notEqual(now, first.address)
    for (const restarted of [false, true]) {
      if (restarted) pool.restartService()
      assert.deepEqual(await pool.clock.run(pool.leases.lease(body)), first)
    }
    assert.equal(leaseOf(pool, wallet.id), 'held')
    assert.equal(pool.sent('litecoin').length, 1)
  })

  it('is over for a repeat that its return overtakes', async () => {
    const pool = await poolOf(['ripple'])
    const body = leaseBody('ripple')
    const { leaseId } = await pool.clock.run(pool.leases.lease(body))
    pool.fake.next('getRawPrivateKey', { how: 'slow', ms: 10 * SECONDS })
    const repeat = codeOf(pool.leases.lease(body))
    await pool.clock.pass(SECONDS)
    const back = pool.leases.release(leaseId)
    assert.equal(await pool.clock.run(repeat), 'lease over')
    await pool.clock.run(back)
  })

  it('is over once its time is, also before any timer runs', async () => {
    const pool = await poolOf(['ripple'])
    const body = leaseBody('ripple')
    await pool.clock.run(pool.leases.lease(body))
    pool.ledger.close()
    await pool.clock.pass(10 * MINUTES)
    pool.restartService()
    assert.equal(await codeOf(pool.leases.lease(body)), 'lease over')
  })

  it('makes the top-up of a lease that a crash left without one', async () => {
    const pool = await poolOf(['ripple'])
    const body = leaseBody('ripple', topUp('ripple'))
    pool.ledger.append({
      kind: 'lease',
      key: `lease:${body.requestId}`,
      body,
      walletId: 'ripple-spend-1',
      expiresAt: '2026-12-10T12:10:00.000Z'
    })
    pool.restartService()
    const lease = await pool.clock.run(pool.leases.lease(body))
    assert.equal(lease.address, 'ripple-spend-1Address')
    assert.equal(lease.topUp?.txid, pool.sent('ripple')[0].txid)
    assert.equal(entries(pool, 'lease'), 1)
  })

  it('is over when its time ran out during its own top-up', async () => {
    const pool = await poolOf(['ripple'])
    pool.fake.next('signTx', { how: 'slow', ms: 29 * SECONDS })
    pool.fake.next('broadcastTx', { how: 'slow', ms: 59 * SECONDS })
    const body = leaseBody('ripple', { ...topUp('ripple'), ttlMinutes: 1 })
    assert.equal(
      await pool.clock.run(codeOf(pool.leases.lease(body))),
      'lease over'
    )
    // The top-up came home with the rest:
    await pool.clock.pass(10 * MINUTES)
    assert.equal(leaseOf(pool, 'ripple-spend-1'), undefined)
    assert.equal(balanceOf(pool, 'ripple', 'ripple-spend-1'), 0)
  })

  it('stays as it is when the service stops before its top-up', async () => {
    const pool = await poolOf(['ripple'], 2)
    pool.fake.next('signTx', { how: 'slow', ms: 20 * SECONDS })
    const body = leaseBody('ripple', topUp('ripple'))
    const work = codeOf(pool.leases.lease(body))
    await pool.clock.pass(30 * SECONDS)
    pool.stopping.begin()
    assert.equal(await pool.clock.run(work), 'stopping')
    assert.deepEqual(pool.kinds(), ['lease'])
    assert.equal(
      await codeOf(pool.leases.lease(leaseBody('ripple'))),
      'stopping'
    )
    pool.restartService()
    const lease = await pool.clock.run(pool.leases.lease(body))
    assert.equal(lease.topUp?.nativeAmount, '70000')
  })

  it('goes on for a repeat once a ledger that failed is back', async () => {
    // Before its top-up is entered, and after that was sent:
    for (const [route, end, next] of [
      ['signTx', 'ledger unavailable', 'done'],
      ['broadcastTx', 'unresolved', 'unresolved']
    ] as const) {
      const pool = await poolOf(['solana'])
      pool.fake.onCall = called => {
        if (called === route) pool.ledger.close()
      }
      if (route === 'broadcastTx') {
        pool.fake.next(route, refused, refused, refused)
      }
      const body = leaseBody('solana', {
        currency: 'solana',
        nativeAmount: '1500000'
      })
      const ask = async (): Promise<string> =>
        await pool.clock.run(codeOf(pool.leases.lease(body)))
      assert.equal(await ask(), end)
      pool.fake.onCall = () => {}
      pool.restartService()
      assert.equal(await ask(), next)
      assert.equal(entries(pool, 'lease'), 1)
      // An unresolved top-up ends the lease, and a held one is the same again:
      assert.equal(await ask(), next === 'done' ? 'done' : 'lease over')
    }
  })

  it('keeps its key out of the ledger, the log and every error', async () => {
    const pool = await poolOf(['ripple'])
    const { importText, leaseId } = await lend(pool, 'ripple')
    assert.equal(hide(`a ${importText} b`), 'a <hidden> b')
    pool.fake.next('makeSpend', { ...refused, message: importText })
    await assert.rejects(
      pool.clock.run(pool.leases.release(leaseId)),
      (error: Error) => !String(error.stack).includes(importText)
    )
    pool.startJobs()
    await pool.clock.pass(10 * MINUTES)
    const file = join(pool.ledgerDir, '2026-12.jsonl')
    const written = readFileSync(file, 'utf8') + pool.logs.join()
    assert.ok(!written.includes(importText))
  })
})

describe('a return', () => {
  it('sends the tokens and then the coin home, and answers both', async () => {
    const pool = await poolOf(['ripple'])
    pool.fake.chain('ripple').reserve = BigInt(200000)
    const { leaseId } = await lend(pool, 'ripple', topUp('ripple'))
    const returned = await pool.clock.run(pool.leases.release(leaseId))
    const sent = intentsOf(pool, 'return')
    assert.deepEqual(returned, [
      {
        currency: 'xrp-rlusd',
        nativeAmount: '1000000000',
        txid: sent[0].txid,
        feeMicros: 1000
      },
      {
        currency: 'ripple',
        // Its own fee comes out of the reserve:
        nativeAmount: String(COIN + 70000 - 200000 - 1000),
        txid: sent[1].txid,
        feeMicros: 1000
      }
    ])
    assert.equal(balanceOf(pool, 'ripple', 'ripple-spend-1'), 199000)
    for (const { run, leaseId: of } of sent) {
      assert.deepEqual([run, of], [RUN, leaseId])
    }

    // The next lease of the wallet has its own return:
    const next = await lend(pool, 'ripple')
    assert.deepEqual(
      await pool.clock.run(pool.leases.release(next.leaseId)),
      []
    )
    assert.deepEqual(
      await pool.clock.run(pool.leases.release(leaseId)),
      returned
    )
  })

  it('is one, however often and by whomever it is asked for', async () => {
    const pool = await poolOf(['ripple'])
    pool.startJobs()
    const { leaseId } = await lend(pool, 'ripple', { ttlMinutes: 5 })
    // The timer, the upkeep and two callers in one moment:
    const asked: Array<Promise<unknown>> = []
    pool.clock.after(5 * MINUTES, () => {
      asked.push(pool.leases.release(leaseId), pool.leases.release(leaseId))
    })
    await pool.clock.pass(6 * MINUTES)
    asked.push(pool.leases.release(leaseId))
    const [one, two, three] = await pool.clock.run(Promise.all(asked))
    assert.deepEqual(two, one)
    assert.deepEqual(three, one)
    assert.deepEqual(await pool.clock.run(pool.leases.release(leaseId)), one)
    assert.equal(entries(pool, 'returning'), 1)
    assert.equal(entries(pool, 'released'), 1)
    assert.equal(intentsOf(pool, 'return').length, 2)
  })

  it('knows no lease that was never given', async () => {
    const pool = await poolOf(['ripple'])
    assert.equal(await codeOf(pool.leases.release('none')), 'unknown lease')
  })

  it('begins when the lease’s time is over, and not before', async () => {
    const pool = await poolOf(['ripple'])
    // Longer than one timer is:
    await lend(pool, 'ripple', { ttlMinutes: 26 * 60 })
    await pool.clock.pass(26 * HOURS - SECONDS)
    assert.equal(leaseOf(pool, 'ripple-spend-1'), 'held')
    await pool.clock.pass(SECONDS)
    assert.equal(leaseOf(pool, 'ripple-spend-1'), 'returning')
    await pool.clock.pass(10 * MINUTES)
    assert.equal(leaseOf(pool, 'ripple-spend-1'), undefined)
    assert.equal(balanceOf(pool, 'ripple', 'ripple-spend-1'), 0)
    // And longer than any can be:
    await lend(pool, 'ripple', { ttlMinutes: 40 * 24 * 60 })
    assert.equal(leaseOf(pool, 'ripple-spend-1'), 'held')
  })

  it('begins after a start for a lease that ran out before it', async () => {
    const pool = await poolOf(['ripple'], 2)
    const over = await lend(pool, 'ripple', { ttlMinutes: 5 })
    const held = await lend(pool, 'ripple', { ttlMinutes: 22 })
    pool.ledger.close()
    await pool.clock.pass(10 * MINUTES)
    pool.restartService()
    assert.equal(leaseOf(pool, 'ripple-spend-1'), 'held')
    pool.startJobs()
    await pool.clock.pass(5 * MINUTES)
    const { leases } = pool.ledger.state
    assert.equal(leases.get(over.leaseId)?.stage, 'released')
    await pool.clock.pass(7 * MINUTES - SECONDS)
    assert.equal(leases.get(held.leaseId)?.stage, 'held')
    // On time, and not at the upkeep's next one:
    await pool.clock.pass(SECONDS)
    assert.equal(leases.get(held.leaseId)?.stage, 'returning')
    await pool.clock.pass(10 * MINUTES)
    assert.equal(leases.get(held.leaseId)?.stage, 'released')
  })

  it('that stops is finished by the upkeep, with no restart', async () => {
    const pool = await poolOf(['ripple'])
    pool.startJobs()
    const { leaseId } = await lend(pool, 'ripple')
    pool.fake.next('signTx', refused)
    assert.equal(
      await pool.clock.run(codeOf(pool.leases.release(leaseId))),
      'refused by the engine'
    )
    assert.equal(leaseOf(pool, 'ripple-spend-1'), 'returning')
    await pool.clock.pass(5 * MINUTES)
    assert.equal(leaseOf(pool, 'ripple-spend-1'), undefined)
    assert.equal(balanceOf(pool, 'ripple', 'ripple-spend-1'), 0)
    // One that nobody waits for says in the log why it stopped:
    await lend(pool, 'ripple', { ttlMinutes: 1 })
    pool.fake.chain('ripple').down = true
    await pool.clock.pass(10 * MINUTES)
    assert.match(pool.logs.join(), /^The return of lease \S+ stopped: The/)
  })

  it('holds up no other chain’s, nor an open payment', async () => {
    const pool = await poolOf(['ripple', 'solana', 'litecoin'])
    pool.startJobs()
    // Whichever job took XRP's return on would wait for it until minute 12:
    await lend(pool, 'ripple', { ttlMinutes: 7 })
    await lend(pool, 'solana', { ttlMinutes: 5 })
    pool.fake.next('saveTx', refused)
    await pool.clock.run(pool.pay('litecoin'))
    assert.equal(pool.ledger.state.open.size, 1)
    // XRP's nodes are gone, so its return runs into every limit, and
    // Solana's needs a second try:
    pool.fake.chain('ripple').down = true
    pool.fake.next('signTx', refused)
    await pool.clock.pass(9 * MINUTES)
    assert.equal(pool.ledger.state.open.size, 0)
    assert.equal(leaseOf(pool, 'solana-spend-1'), 'returning')
    await pool.clock.pass(2 * MINUTES + 30 * SECONDS)
    assert.equal(leaseOf(pool, 'solana-spend-1'), undefined)
    assert.equal(leaseOf(pool, 'ripple-spend-1'), 'returning')
  })

  it('sends what the lane left, also of a send seen only later', async () => {
    for (const chain of ['ripple', 'stellar', 'solana', 'algorand']) {
      const pool = await poolOf([chain])
      const { leaseId, address } = await lend(pool, chain)
      const fakeChain = pool.fake.chain(chain)
      const spend = (): void => {
        fakeChain.pay({ from: address, to: 'lane', amount: BigInt(3e5) })
      }
      spend()
      const work = pool.clock.run(pool.leases.release(leaseId))
      // Signed on the phone before the release, it lands after it:
      pool.clock.after(110 * SECONDS, spend)
      const returned = await work
      const coin = returned[returned.length - 1]
      const fees = 1000 * (2 + returned.length)
      assert.equal(coin.nativeAmount, String(COIN - 6e5 - fees), chain)
      assert.equal(balanceOf(pool, chain, `${chain}-spend-1`), 0)
      assert.equal(returned.length, TOKENS[chain] == null ? 1 : 2)
      assert.equal(pool.fake.count('broadcastTx'), returned.length)
      const numbers = fakeChain.txs
        .filter(tx => tx.from === address)
        .map(({ number }) => number)
      if (chain === 'ripple' || chain === 'stellar') {
        numbers.forEach((number, i) => {
          assert.equal(number, (numbers[0] ?? BigInt(0)) + BigInt(i))
        })
      }
    }
  })

  it('waits for a payment to the wallet that is on its way', async () => {
    // A top-up that nobody knows the end of:
    const pool = await poolOf(['ripple'])
    await pool.clock.run(pool.pay('ripple'))
    pool.fake.next('broadcastTx', lost, lost, lost)
    pool.fake.next('getTransactions', refused)
    const body = leaseBody('ripple', topUp('ripple'))
    const work = codeOf(pool.leases.lease(body))
    assert.equal(await pool.clock.run(work), 'unresolved')
    const { id } = pool.ledger.state.openLeases()[0].line
    assert.equal(
      await pool.clock.run(codeOf(pool.leases.release(id))),
      'wallets loading'
    )
    assert.equal(leaseOf(pool, 'ripple-spend-1'), 'returning')
    assert.deepEqual(intentsOf(pool, 'return'), [])
    pool.startJobs()
    await pool.clock.pass(20 * MINUTES)
    assert.equal(leaseOf(pool, 'ripple-spend-1'), undefined)
    assert.equal(
      intentsOf(pool, 'return').pop().nativeAmount,
      String(COIN + 70000 - 2000)
    )
  })

  it('looks again when a payment came in behind it', async () => {
    const pool = await poolOf(['solana'])
    const { leaseId, address } = await lend(pool, 'solana')
    const order = { address, nativeAmount: '1500000' }
    let paid: Promise<any> | undefined
    // It is asked for while the coin is sent, and waits behind that:
    pool.fake.onCall = route => {
      if (route !== 'broadcastTx' || paid != null) return
      if (intentsOf(pool, 'return').length === 2)
        paid = pool.pay('solana', order)
    }
    const returned = await pool.clock.run(pool.leases.release(leaseId))
    await paid
    assert.deepEqual(
      returned.map(({ nativeAmount }) => nativeAmount),
      ['1000000000', String(COIN - 2000), '1499000']
    )
    assert.equal(pool.kinds().pop(), 'released')
    assert.equal(balanceOf(pool, 'solana', 'solana-spend-1'), 0)
  })

  it('looks again also when that payment was over in the meantime', async () => {
    const pool = await poolOf(['solana'])
    const { leaseId, address } = await lend(pool, 'solana')
    const order = { address, nativeAmount: '1500000' }
    let paid: Promise<any> | undefined
    pool.fake.onCall = route => {
      if (paid != null || route !== 'getNumTransactions') return
      if (intentsOf(pool, 'return').length < 2) return
      // The last look found nothing, and the count after it takes longer than
      // the payment does:
      pool.fake.next(route, { how: 'slow', ms: 20 * SECONDS })
      paid = pool.pay('solana', order)
    }
    const returned = await pool.clock.run(pool.leases.release(leaseId))
    assert.ok(paid != null)
    assert.equal(returned.length, 3)
    assert.equal(balanceOf(pool, 'solana', 'solana-spend-1'), 0)
  })

  it('keeps the wallet held while a payment of its own is unresolved', async () => {
    const pool = await poolOf(['solana'])
    const { leaseId } = await lend(pool, 'solana')
    pool.fake.next('broadcastTx', lost, lost, lost)
    assert.equal(
      await pool.clock.run(codeOf(pool.leases.release(leaseId))),
      'unresolved'
    )
    pool.startJobs()
    await pool.clock.pass(20 * MINUTES)
    assert.equal(await codeOf(pool.leases.release(leaseId)), 'wallet on hold')
    assert.equal(leaseOf(pool, 'solana-spend-1'), 'returning')
    assert.equal(pool.fake.chain('solana').txs.length, 1)
    assert.equal(
      await codeOf(lend(pool, 'solana')),
      'blocked: no free spend wallet'
    )
    // Solana's txid is known only to a person who looks at the chain:
    const [{ id }] = intentsOf(pool, 'return')
    const [{ txid }] = pool.fake.chain('solana').txs
    pool.ledger.append({ kind: 'sent', intent: id, txid })
    pool.ledger.append({ kind: 'saved', intent: id })
    await pool.clock.pass(10 * MINUTES)
    assert.equal(leaseOf(pool, 'solana-spend-1'), undefined)
    const returned = await pool.leases.release(leaseId)
    assert.deepEqual(
      returned.map(({ currency }) => currency),
      ['sol-usdc', 'solana']
    )
  })

  it('keeps the wallet held until its last payment is saved', async () => {
    const pool = await poolOf(['stellar'])
    const { leaseId } = await lend(pool, 'stellar')
    pool.fake.next('saveTx', refused)
    // The next look waits for it, and then nobody knows yet:
    assert.equal(
      await pool.clock.run(codeOf(pool.leases.release(leaseId))),
      'wallets loading'
    )
    assert.equal(balanceOf(pool, 'stellar', 'stellar-spend-1'), 0)
    assert.equal(leaseOf(pool, 'stellar-spend-1'), 'returning')
    pool.startJobs()
    await pool.clock.pass(10 * MINUTES)
    assert.equal(leaseOf(pool, 'stellar-spend-1'), undefined)
  })

  it('stops for a token that the coin cannot pay to send', async () => {
    const pool = await poolOf(['base'])
    pool.startJobs()
    const { leaseId, address } = await lend(pool, 'base')
    pool.fake.chain('base').pay({
      from: address,
      to: 'lane',
      amount: BigInt(COIN - 1000 - 400)
    })
    await assert.rejects(pool.clock.run(pool.leases.release(leaseId)), {
      code: 'blocked: pool funds',
      message: /of its coin to send its base-usdc home$/
    })
    assert.match(pool.logs.join(), /base-usdc of wallet base-spend-1 cannot/)
    await pool.clock.pass(20 * MINUTES)
    assert.equal(leaseOf(pool, 'base-spend-1'), 'returning')
    assert.deepEqual(intentsOf(pool, 'return'), [])

    // A person sends it the coin, and the next pass goes on:
    await pool.clock.run(pool.pay('base', { address, nativeAmount: '5000' }))
    await pool.clock.pass(12 * MINUTES)
    assert.equal(leaseOf(pool, 'base-spend-1'), undefined)
    assert.deepEqual(
      intentsOf(pool, 'return').map(line => [line.currency, line.nativeAmount]),
      [
        ['base-usdc', '1000000000'],
        ['base', '3000']
      ]
    )
  })

  it('takes no zero for empty when a node did not answer', async () => {
    const pool = await poolOf(['stellar'])
    const { leaseId } = await lend(pool, 'stellar')
    const zero = { how: 'answer', body: { nativeAmount: '0' } } as const
    pool.fake.next('getMaxSpendable', zero)
    pool.fake.next('makeSpend', { ...refused, code: 'NETWORK_ERROR' })
    const release = async (): Promise<string> =>
      await pool.clock.run(codeOf(pool.leases.release(leaseId)))
    assert.equal(await release(), 'refused by the engine')
    assert.equal(leaseOf(pool, 'stellar-spend-1'), 'returning')
    assert.equal(await release(), 'done')
    assert.equal(balanceOf(pool, 'stellar', 'stellar-spend-1'), 0)
  })

  it('takes no coin for sent that was named and then refused', async () => {
    for (const route of ['makeSpend', 'signTx'] as const) {
      const pool = await poolOf(['solana'])
      const { leaseId } = await lend(pool, 'solana')
      const { address } = pool.fake.wallet('solana-spend-1')
      const chain = pool.fake.chain('solana')
      chain.pay({
        from: address,
        to: 'lane',
        tokenId: `${TOKENS.solana}Id`,
        amount: BigInt(1e9)
      })
      chain.mine()
      pool.fake.next(route, { ...refused, code: 'INSUFFICIENT_FUNDS' })
      const work = codeOf(pool.leases.release(leaseId))
      assert.equal(await pool.clock.run(work), 'refused by the engine', route)
      assert.equal(leaseOf(pool, 'solana-spend-1'), 'returning')
      await pool.clock.run(pool.leases.release(leaseId))
      assert.equal(balanceOf(pool, 'solana', 'solana-spend-1'), 0)
    }
  })

  it('looks once more after the coin went, for what came in', async () => {
    const pool = await poolOf(['stellar'])
    const { leaseId, address } = await lend(pool, 'stellar')
    let late = 1
    pool.fake.onCall = route => {
      if (route !== 'saveTx' || late-- !== 1) return
      pool.fake.chain('stellar').add(address, null, BigInt(80000))
    }
    const returned = await pool.clock.run(pool.leases.release(leaseId))
    assert.deepEqual(
      returned.map(({ nativeAmount }) => nativeAmount),
      ['999000', '79000']
    )
  })

  it('keeps the coin until the pool accepts every token', async () => {
    for (const pluginId of ['ripple', 'algorand']) {
      const pool = await poolOf([pluginId])
      const chain = pool.fake.chain(pluginId)
      // Algorand takes no token's fee out of it:
      chain.reserve = BigInt(200000)
      const { leaseId, address } = await lend(pool, pluginId)
      chain.add(address, 'issued', BigInt(5))
      pool.startJobs()
      const work = codeOf(pool.leases.release(leaseId))
      assert.equal(await pool.clock.run(work), 'refused by the engine')
      await pool.clock.pass(20 * MINUTES)
      const sent = (): string[] =>
        intentsOf(pool, 'return').map(({ currency }) => currency)
      assert.deepEqual(sent(), [TOKENS[pluginId]])
      assert.equal(leaseOf(pool, `${pluginId}-spend-1`), 'returning')
      const [report] = await pool.clock.run(pool.leases.report())
      assert.equal(report.stranded, true)
      assert.match(pool.logs.join(), /\/issued .* does not accept it/)
      assert.ok(!pool.logs.join().includes('does not pay the fee'))

      // All that a person does is to have the pool accept it:
      chain.add(pool.funding(pluginId).address, 'issued', BigInt(0))
      await pool.clock.pass(10 * MINUTES)
      assert.deepEqual(sent(), [
        TOKENS[pluginId],
        `${pluginId}/issued`,
        pluginId
      ])
      assert.equal(leaseOf(pool, `${pluginId}-spend-1`), undefined)
      assert.deepEqual(chain.tokensOf(address), [])
      const [after] = await pool.clock.run(pool.leases.report())
      assert.equal(after.stranded, false)
    }
  })

  it('ends on Base with less than one fee, and with nothing', async () => {
    for (const left of [400, 0]) {
      const pool = await poolOf(['base'])
      const { leaseId, address } = await lend(pool, 'base')
      const chain = pool.fake.chain('base')
      const tokenId = 'base-usdcId'
      chain.pay({ from: address, to: 'lane', amount: BigInt(1e9), tokenId })
      const amount = BigInt(COIN - 2000 - left)
      chain.pay({ from: address, to: 'lane', amount })
      const returned = await pool.clock.run(pool.leases.release(leaseId))
      assert.deepEqual(returned, [])
      assert.equal(pool.kinds().pop(), 'released')
      assert.equal(balanceOf(pool, 'base', 'base-spend-1'), left)
    }
  })

  it('ends on Base with more than one fee, and less than its maximum’s', async () => {
    const pool = await poolOf(['base'])
    const { leaseId, address } = await lend(pool, 'base')
    // The token's own fee comes out of it first:
    const amount = BigInt(COIN - 1000 - 1000 - 1200)
    pool.fake.chain('base').pay({ from: address, to: 'lane', amount })
    const returned = await pool.clock.run(pool.leases.release(leaseId))
    assert.deepEqual(
      returned.map(({ currency }) => currency),
      ['base-usdc', 'base']
    )
    assert.equal(pool.kinds().pop(), 'released')
    assert.ok(balanceOf(pool, 'base', 'base-spend-1') < 1000)
  })

  it('is not over while the chain has dropped its payment again', async () => {
    const pool = await poolOf(['litecoin'])
    const chain = pool.fake.chain('litecoin')
    const { leaseId } = await lend(pool, 'litecoin')
    chain.stalled = true
    const release = async (): Promise<string> =>
      await pool.clock.run(codeOf(pool.leases.release(leaseId)))
    assert.equal(await release(), 'wallets loading')
    const [{ txid }] = chain.txs
    await pool.clock.pass(5 * MINUTES)
    chain.drop(txid)
    await pool.clock.pass(6 * MINUTES)
    // Sent again as the same payment, which is in no block:
    assert.equal(await release(), 'wallets loading')
    assert.equal(pool.fake.count('broadcastTx'), 2)
    assert.equal(entries(pool, 'intent'), 1)
    assert.deepEqual(
      chain.txs.map(tx => tx.txid),
      [txid]
    )
    assert.equal(leaseOf(pool, 'litecoin-spend-1'), 'returning')
    chain.stalled = false
    assert.equal(await release(), 'done')
    assert.equal(balanceOf(pool, 'litecoin', 'litecoin-spend-1'), 0)
  })

  it('is over for a history that takes longer to read than one try', async () => {
    const pool = await poolOf(['stellar'])
    const wallet = pool.fake.wallet('stellar-spend-1')
    readSlowly(pool, wallet)
    const { leaseId } = await lend(pool, 'stellar')
    const work = codeOf(pool.leases.release(leaseId))
    assert.equal(await pool.clock.run(work), 'wallets loading')
    pool.startJobs()
    await pool.clock.pass(30 * MINUTES)
    assert.equal(entries(pool, 'released'), 1)
    // Once before the coin is sent, and once after it:
    assert.equal(pool.fake.count('resync'), 2)
  })

  it('ends for a token that grows by itself, and not for new money', async () => {
    const tokenId = `${TOKENS.solana}Id`
    for (const [rest, code] of [
      [1, 'done'],
      [1e8, 'wallets loading']
    ] as const) {
      const pool = await poolOf(['solana'])
      const { leaseId, address } = await lend(pool, 'solana')
      pool.fake.onCall = route => {
        if (route !== 'saveTx') return
        pool.fake.chain('solana').add(address, tokenId, BigInt(rest))
      }
      const work = codeOf(pool.leases.release(leaseId))
      assert.equal(await pool.clock.run(work), code)
      const tokens = intentsOf(pool, 'return').filter(
        ({ tokenId }) => tokenId != null
      )
      assert.equal(tokens.length, 1)
      assert.equal(entries(pool, 'dust'), rest === 1 ? 1 : 0)
      assert.equal(entries(pool, 'released'), rest === 1 ? 1 : 0)
      pool.fake.onCall = () => {}
      await pool.clock.run(pool.leases.release(leaseId))
      assert.equal(entries(pool, 'released'), 1)
    }
  })

  it('leaves no timer after a stop', async () => {
    const pool = await poolOf(['ripple'])
    await lend(pool, 'ripple')
    pool.stopping.begin()
    pool.leases.stop()
    await pool.clock.pass(20 * MINUTES)
    assert.deepEqual(pool.logs, [])
  })

  it('leaves a coin too small to pay its own fee', async () => {
    for (const code of [null, 'INSUFFICIENT_FUNDS', 'DUST_SPEND']) {
      const pool = await poolOf(['stellar'])
      const { leaseId, address } = await lend(pool, 'stellar')
      pool.fake.chain('stellar').pay({
        from: address,
        to: 'lane',
        amount: BigInt(COIN - 1000 - 400)
      })
      if (code != null) {
        pool.fake.next('getMaxSpendable', { ...refused, code })
      }
      const returned = await pool.clock.run(pool.leases.release(leaseId))
      assert.deepEqual(returned, [])
      assert.equal(pool.kinds().pop(), 'released')
    }
  })

  it('takes no balance for empty that the engine has not read', async () => {
    // It starts again between the reading and the look at what was read:
    for (const [route, nth] of [
      ['balanceMap', 1],
      ['getMaxSpendable', 1],
      // The coin's, after the token's:
      ['getMaxSpendable', 2]
    ] as const) {
      const pool = await poolOf(['solana'])
      const { leaseId } = await lend(pool, 'solana')
      let calls = 0
      pool.fake.onCall = called => {
        if (called !== route || ++calls !== nth) return
        pool.fake.wallet('solana-spend-1').balances = new Map()
        pool.fake.wallet('solana-spend-1').ratio = 0
        // The answer is the new engine's, so its credentials are too:
        pool.engine.restarts += 1
      }
      const work = codeOf(pool.leases.release(leaseId))
      assert.equal(
        await pool.clock.run(work),
        'wallets loading',
        `${route} ${nth}`
      )
      assert.equal(leaseOf(pool, 'solana-spend-1'), 'returning')
      await pool.clock.run(pool.leases.release(leaseId))
      assert.equal(balanceOf(pool, 'solana', 'solana-spend-1'), 0)
    }
  })

  it('sees a token that was not enabled', async () => {
    const pool = await poolOf(['solana'])
    pool.fake.wallet('solana-spend-1').enabledTokenIds = ['other']
    pool.fake.pollAll()
    const { leaseId } = await lend(pool, 'solana')
    const [token] = await pool.clock.run(pool.leases.release(leaseId))
    assert.equal(token.currency, 'sol-usdc')
    assert.deepEqual(pool.fake.wallet('solana-spend-1').enabledTokenIds, [
      'other',
      'sol-usdcId'
    ])
  })

  it('is not over while a token that it holds is not enabled', async () => {
    const pool = await poolOf(['base'])
    const { leaseId, address } = await lend(pool, 'base')
    pool.fake.chain('base').add(address, 'odd', BigInt(4242))
    // The engine takes the call, and does nothing:
    const nothing = { how: 'answer', body: { enabledTokenIds: [] } } as const
    pool.fake.next('changeEnabledTokenIds', ...Array(50).fill(nothing))
    const work = codeOf(pool.leases.release(leaseId))
    assert.equal(await pool.clock.run(work), 'wallets loading')
    assert.equal(leaseOf(pool, 'base-spend-1'), 'returning')
  })

  it('sends a token home that the settings do not name', async () => {
    const pool = await poolOf(['base'])
    const { leaseId, address } = await lend(pool, 'base')
    pool.fake.chain('base').add(address, 'odd', BigInt(4242))
    const returned = await pool.clock.run(pool.leases.release(leaseId))
    assert.deepEqual(returned.map(({ currency }) => currency).sort(), [
      'base',
      'base-usdc',
      'base/odd'
    ])
    assert.equal(returned[2].currency, 'base')
    assert.deepEqual(pool.fake.chain('base').tokensOf(address), [])
  })

  it('never ends while such a token cannot leave', async () => {
    const pool = await poolOf(['base'])
    pool.startJobs()
    const { leaseId, address } = await lend(pool, 'base')
    const chain = pool.fake.chain('base')
    chain.pay({
      from: address,
      to: 'lane',
      amount: BigInt(1e9),
      tokenId: 'base-usdcId'
    })
    chain.pay({ from: address, to: 'lane', amount: BigInt(COIN - 2000 - 400) })
    chain.add(address, 'odd', BigInt(4242))
    assert.equal(
      await pool.clock.run(codeOf(pool.leases.release(leaseId))),
      'blocked: pool funds'
    )
    assert.match(pool.logs.join(), /base\/odd of wallet base-spend-1 cannot/)
    await pool.clock.pass(20 * MINUTES)
    assert.equal(leaseOf(pool, 'base-spend-1'), 'returning')
    assert.equal(
      await codeOf(lend(pool, 'base')),
      'blocked: no free spend wallet'
    )
  })
})

/** The one wallet that took another one's place. */
const replacementOf = (pool: Pool, walletId: string): string => {
  const { replacement } = pool.ledger.state.retirements.get(walletId) ?? {}
  assert.ok(replacement != null)
  return replacement.walletId
}

/** One replacement, one activation, and the old wallet empty and archived. */
function assertRetired(pool: Pool, pluginId: string): void {
  const old = `${pluginId}-spend-1`
  const fresh = replacementOf(pool, old)
  const made = [...pool.fake.wallets.values()].filter(
    ({ name }) => name?.startsWith('spend-after') === true
  )
  assert.deepEqual(
    made.map(({ id }) => id),
    [fresh]
  )
  assert.equal(
    balanceOf(pool, pluginId, fresh),
    Number(ACTIVATION) * scaleOf(pluginId)
  )
  assert.equal(balanceOf(pool, pluginId, old), 0)
  assert.equal(pool.fake.wallet(old).archived, true)
  for (const kind of ['retiring', 'replaced', 'archived']) {
    assert.equal(entries(pool, kind), 1, kind)
  }
  assert.equal(pool.ledger.state.open.size, 0)
}

describe('a retirement', () => {
  it('is due past 200 transactions, a token’s included', async () => {
    const pool = await poolOf(['ripple'])
    pool.startJobs()
    addHistory(pool, 'ripple', 'ripple-spend-1', 120)
    addHistory(pool, 'ripple', 'ripple-spend-1', 80, 'xrp-rlusdId')
    await pool.clock.pass(6 * MINUTES)
    assert.equal(entries(pool, 'retiring'), 0)
    const { leaseId, address } = await lend(pool, 'ripple')
    addHistory(pool, 'ripple', 'ripple-spend-1', 1, 'xrp-rlusdId')
    await pool.clock.run(pool.leases.release(leaseId))

    // The return would have freed it, and retires it instead:
    assert.deepEqual(pool.kinds().slice(-2), ['retiring', 'released'])
    assert.equal(
      await codeOf(lend(pool, 'ripple')),
      'blocked: no free spend wallet'
    )
    await pool.clock.pass(30 * MINUTES)
    assertRetired(pool, 'ripple')
    const fresh = replacementOf(pool, 'ripple-spend-1')
    const [replaced] = pool.lines().filter(line => line.kind === 'replaced')
    assert.equal(replaced.reserve, ACTIVATION)
    const [activation] = intentsOf(pool, 'activation')
    assert.deepEqual(
      [activation.key, activation.run, activation.leaseId],
      ['activation:ripple-spend-1', null, null]
    )
    assert.deepEqual(pool.fake.wallet(fresh).enabledTokenIds, ['xrp-rlusdId'])

    const next = await lend(pool, 'ripple')
    assert.notEqual(next.address, address)
    assert.equal(next.address, pool.fake.wallet(fresh).address)
    pool.restartService()
    assert.equal(
      await codeOf(lend(pool, 'ripple')),
      'blocked: no free spend wallet'
    )
  })

  it('has a lease pass over a wallet that is due', async () => {
    const pool = await poolOf(['stellar'], 2)
    addHistory(pool, 'stellar', 'stellar-spend-1', 201)
    // Never counted before, so the lease itself finds out:
    const { address } = await lend(pool, 'stellar')
    assert.equal(address, 'stellar-spend-2Address')
    // A wallet that is read again shows too few, which is no count:
    pool.fake.wallet('stellar-spend-1').ratio = 0
    pool.fake.wallet('stellar-spend-1').txs = []
    pool.fake.wallet('stellar-spend-1').held.add('balance')
    assert.equal(
      await codeOf(lend(pool, 'stellar')),
      'blocked: no free spend wallet'
    )
    pool.startJobs()
    await pool.clock.pass(SECONDS)
    assert.equal(entries(pool, 'retiring'), 1)
  })

  it('is due after 90 days, for a wallet that nobody leases', async () => {
    const pool = await poolOf(['stellar'])
    const [wallet] = pool.chains.get('stellar')?.spendWallets ?? []
    // Ninety days on the eleventh of December:
    wallet.inServiceSince = '2026-09-12'
    pool.startJobs()
    await pool.clock.pass(12 * HOURS - SECONDS)
    assert.equal(entries(pool, 'retiring'), 0)
    const { leaseId } = await lend(pool, 'stellar')
    await pool.clock.pass(SECONDS)
    // Too old for another lease, and not taken from a lane:
    await pool.clock.pass(5 * MINUTES)
    assert.equal(entries(pool, 'retiring'), 0)
    await pool.clock.run(pool.leases.release(leaseId))
    await pool.clock.pass(30 * MINUTES)
    assertRetired(pool, 'stellar')
  })

  it('and a lease in one moment never both get the wallet', async () => {
    const pool = await poolOf(['stellar'])
    const [wallet] = pool.chains.get('stellar')?.spendWallets ?? []
    wallet.inServiceSince = '2026-09-12'
    await pool.clock.pass(12 * HOURS - SECONDS)
    // Begun a second early, and ready to take the wallet a second late:
    pool.fake.next('getAddresses', { how: 'slow', ms: 2 * SECONDS })
    const work = codeOf(pool.leases.lease(leaseBody('stellar')))
    await pool.clock.pass(SECONDS)
    pool.startJobs()
    assert.equal(await pool.clock.run(work), 'blocked: no free spend wallet')
    assert.deepEqual(pool.kinds().slice(0, 1), ['retiring'])
    assert.equal(entries(pool, 'lease'), 0)
  })

  it('goes on by its age when its transactions cannot be read', async () => {
    const pool = await poolOf(['stellar'])
    const [wallet] = pool.chains.get('stellar')?.spendWallets ?? []
    wallet.inServiceSince = '2026-01-01'
    pool.fake.next('getNumTransactions', refused)
    pool.startJobs()
    await pool.clock.pass(SECONDS)
    assert.deepEqual(pool.kinds(), ['retiring'])
    assert.match(
      pool.logs.join(),
      /The count of wallet stellar-spend-1 stopped/
    )
  })

  /** Has the upkeep find the one wallet of a chain due. */
  function makeOld(pool: Pool, pluginId: string): void {
    const [wallet] = pool.chains.get(pluginId)?.spendWallets ?? []
    wallet.inServiceSince = '2026-01-01'
  }

  it('archives nothing while the wallet cannot be read', async () => {
    const pool = await poolOf(['ripple'])
    makeOld(pool, 'ripple')
    pool.startJobs()
    const wallet = pool.fake.wallet('ripple-spend-1')
    const chain = pool.fake.chain('ripple')
    wallet.ratio = 0.5
    wallet.held.add('balance')
    await pool.clock.pass(20 * MINUTES)
    assert.deepEqual(pool.kinds(), ['retiring'])
    wallet.held.clear()
    await until(pool, () => entries(pool, 'replaced') > 0)

    // A lane's money comes in late, and the nodes go down before it shows:
    chain.add(wallet.address, null, BigInt(80000))
    chain.down = true
    await pool.clock.pass(30 * MINUTES)
    assert.equal(wallet.ratio, 0)
    assert.equal(pool.fake.count('changeWalletStates'), 0)
    chain.down = false
    // First it is sent home, and another look finds nothing:
    const before = intentsOf(pool, 'return').length
    await until(pool, () => intentsOf(pool, 'return').length > before)
    assert.equal(pool.fake.count('changeWalletStates'), 0)
    assert.equal(intentsOf(pool, 'return').pop().nativeAmount, '79000')
    await pool.clock.pass(15 * MINUTES)
    assertRetired(pool, 'ripple')
  })

  it('looks afresh before the archiving, however lately it looked', async () => {
    const pool = await poolOf(['stellar'])
    pool.startJobs()
    // Its return empties it, so the retirement's own look finds nothing:
    const { leaseId } = await lend(pool, 'stellar')
    addHistory(pool, 'stellar', 'stellar-spend-1', 201)
    await pool.clock.run(pool.leases.release(leaseId))
    await until(pool, () => entries(pool, 'replaced') > 0)
    const wallet = pool.fake.wallet('stellar-spend-1')
    const chain = pool.fake.chain('stellar')
    assert.equal(pool.spender.isCurrent('stellar-spend-1'), true)
    chain.add(wallet.address, null, BigInt(80000))
    chain.down = true
    await pool.clock.pass(30 * MINUTES)
    assert.equal(wallet.archived, false)
    chain.down = false
    await pool.clock.pass(30 * MINUTES)
    assertRetired(pool, 'stellar')
  })

  it('takes along a token that the settings do not name', async () => {
    const pool = await poolOf(['base'])
    makeOld(pool, 'base')
    const { address } = pool.fake.wallet('base-spend-1')
    pool.fake.chain('base').add(address, 'odd', BigInt(4242))
    pool.startJobs()
    await pool.clock.pass(40 * MINUTES)
    assertRetired(pool, 'base')
    assert.deepEqual(pool.fake.chain('base').tokensOf(address), [])
    assert.ok(
      intentsOf(pool, 'return').some(({ currency }) => currency === 'base/odd')
    )
  })

  it('archives nothing while its last payment is in no block', async () => {
    const pool = await poolOf(['cardano'])
    makeOld(pool, 'cardano')
    pool.startJobs()
    await until(pool, () => entries(pool, 'replaced') > 0)
    const chain = pool.fake.chain('cardano')
    const wallet = pool.fake.wallet('cardano-spend-1')
    const [{ id }] = intentsOf(pool, 'return')
    const { txid } =
      pool.lines().find(line => line.kind === 'sent' && line.intent === id) ??
      {}
    // Its plugin goes on taking the coins for spent, so it shows nothing:
    chain.drop(txid)
    await pool.clock.pass(40 * MINUTES)
    assert.equal(wallet.archived, false)
    assert.ok(pool.logs.some(line => line.includes(`dropped ${id}`)))
    // A person restarts the engine, and then it sees them:
    pool.fake.restart()
    await pool.clock.pass(40 * MINUTES)
    assertRetired(pool, 'cardano')
  })

  it('archives nothing while a payment to it is in no block', async () => {
    const pool = await poolOf(['stellar'])
    makeOld(pool, 'stellar')
    pool.startJobs()
    await until(pool, () => entries(pool, 'replaced') > 0)
    const chain = pool.fake.chain('stellar')
    const { address, archived } = pool.fake.wallet('stellar-spend-1')
    assert.equal(archived, false)
    chain.stalled = true
    const order = { address, nativeAmount: '1500000' }
    const { id, txid } = await pool.clock.run(pool.pay('stellar', order))
    // Nothing shows it now, and a node may still have it. This is much longer
    // than a view waits for it:
    chain.drop(txid)
    await pool.clock.pass(3 * HOURS)
    assert.equal(pool.fake.wallet('stellar-spend-1').archived, false)
    assert.ok(
      pool.logs.some(line =>
        line.includes(`A payment to it is in no block. The chain may have`)
      )
    )
    assert.ok(pool.logs.some(line => line.includes(`dropped ${id}`)))
    // As `settle --not-sent` does:
    chain.stalled = false
    pool.ledger.append({ kind: 'void', intent: id, reason: 'settled' })
    await pool.clock.pass(70 * MINUTES)
    assertRetired(pool, 'stellar')
  })

  it('archives nothing when money came in since it found nothing', async () => {
    const pool = await poolOf(['stellar'])
    makeOld(pool, 'stellar')
    pool.startJobs()
    await until(pool, () => entries(pool, 'replaced') > 0)
    const wallet = pool.fake.wallet('stellar-spend-1')
    let isLate = false
    pool.fake.onCall = route => {
      // The count after the last look, before the wallet is archived:
      if (route !== 'getNumTransactions' || isLate) return
      const { query } = pool.fake.calls[pool.fake.calls.length - 1]
      if (query.walletId !== wallet.id) return
      isLate = true
      pool.fake.chain('stellar').add(wallet.address, null, BigInt(80000))
      pool.fake.pollAll()
    }
    await until(pool, () => isLate)
    await pool.clock.pass(MINUTES)
    assert.equal(wallet.archived, false)
    await pool.clock.pass(70 * MINUTES)
    assertRetired(pool, 'stellar')
  })

  it('looks again for a token it had to enable first', async () => {
    const pool = await poolOf(['solana'])
    const wallet = pool.fake.wallet('solana-spend-1')
    wallet.enabledTokenIds = []
    pool.fake.pollAll()
    await pool.clock.run(pool.spender.makeCurrent(wallet.id))
    makeOld(pool, 'solana')
    pool.startJobs()
    await pool.clock.pass(5 * MINUTES)
    assert.deepEqual(
      intentsOf(pool, 'return').map(({ currency }) => currency),
      ['sol-usdc', 'solana']
    )
  })

  it('is over for a history that takes longer to read than one try', async () => {
    const pool = await poolOf(['stellar'])
    makeOld(pool, 'stellar')
    readSlowly(pool, pool.fake.wallet('stellar-spend-1'))
    pool.startJobs()
    await pool.clock.pass(90 * MINUTES)
    assertRetired(pool, 'stellar')
    // Before the coin, after it, and before the archive:
    assert.equal(pool.fake.count('resync'), 3)
  })

  it('has the replacement that was paid, when two have its name', async () => {
    const pool = await poolOf(['ripple'])
    makeOld(pool, 'ripple')
    await stopAfterActivation(pool)
    const { wallets } = pool.fake
    const [paid] = [...wallets.values()].filter(
      ({ name }) => name?.startsWith('spend-after') === true
    )
    // Another creation came to its end after a crash, and is listed first:
    const twin = pool.addWallet('ripple', 'twin', BigInt(0), BigInt(0))
    twin.name = paid.name
    const all = [...wallets].reverse()
    wallets.clear()
    for (const [id, wallet] of all) wallets.set(id, wallet)
    // While the one that was paid is not listed, there is no replacement:
    const { name } = paid
    paid.name = 'lost'
    pool.startJobs()
    await pool.clock.pass(20 * MINUTES)
    assert.equal(entries(pool, 'replaced'), 0)
    assert.match(pool.logs.join(), /No wallet spend-after-ripple-spend-1 has/)
    paid.name = name
    await pool.clock.pass(10 * MINUTES)
    assert.equal(replacementOf(pool, 'ripple-spend-1'), paid.id)
    assert.equal(intentsOf(pool, 'activation').length, 1)
    assert.deepEqual(paid.enabledTokenIds, ['xrp-rlusdId'])
  })

  it('waits for a wallet that the engine has not loaded', async () => {
    const pool = await poolOf(['stellar'])
    makeOld(pool, 'stellar')
    pool.startJobs()
    await until(pool, () => entries(pool, 'replaced') > 0)
    pool.fake.wallet('stellar-spend-1').loaded = false
    await pool.clock.pass(20 * MINUTES)
    assert.equal(entries(pool, 'archived'), 0)
    pool.fake.wallet('stellar-spend-1').loaded = true
    await pool.clock.pass(10 * MINUTES)
    assertRetired(pool, 'stellar')
  })

  it('archives ten minutes after the replacement, and not before', async () => {
    const pool = await poolOf(['stellar'])
    makeOld(pool, 'stellar')
    pool.startJobs()
    await until(pool, () => entries(pool, 'replaced') > 0)
    await pool.clock.pass(9 * MINUTES)
    assert.equal(pool.fake.count('changeWalletStates'), 0)
    await pool.clock.pass(10 * MINUTES)
    assertRetired(pool, 'stellar')
  })

  it('archives none that is not read any more when its turn comes', async () => {
    const pool = await poolOf(['stellar'])
    makeOld(pool, 'stellar')
    const wallet = pool.fake.wallet('stellar-spend-1')
    pool.startJobs()
    await until(pool, () => entries(pool, 'replaced') > 0)
    const archive = pool.engine.setArchived.bind(pool.engine)
    pool.engine.setArchived = async (walletId, archived, onTurn) => {
      pool.engine.setArchived = archive
      // It waits behind another change, in which the engine starts again:
      pool.addWallet('stellar', 'other', BigInt(0))
      const other = archive('other', true, () => {
        pool.fake.restart()
        return true
      })
      const [isArchived] = await Promise.all([
        archive(walletId, archived, onTurn),
        other
      ])
      assert.equal(isArchived, false)
      return isArchived
    }
    await until(pool, () => pool.logs.join().includes('not current any more'))
    assert.equal(wallet.archived, false)
    assert.equal(entries(pool, 'archived'), 0)
    await pool.clock.pass(20 * MINUTES)
    assertRetired(pool, 'stellar')
  })

  it('resumes after a crash at any step, with one of each', async () => {
    const steps: Array<[FakeRoute, number]> = [
      // The return's payments, the creation, the activation and the archive:
      ['signTx', 1],
      ['broadcastTx', 1],
      ['saveTx', 2],
      ['createCurrencyWallet', 1],
      ['changeEnabledTokenIds', 1],
      ['signTx', 3],
      ['broadcastTx', 3],
      ['saveTx', 3],
      ['changeWalletStates', 1]
    ]
    for (const [route, at] of steps) {
      const pool = await poolOf(['ripple'])
      makeOld(pool, 'ripple')
      pool.startJobs()
      let calls = 0
      pool.fake.onCall = called => {
        if (called === route && ++calls === at) pool.ledger.close()
      }
      for (let i = 0; i < 100 && pool.ledger.available; ++i) {
        await pool.clock.pass(MINUTES)
      }
      assert.ok(!pool.ledger.available, route)
      pool.restartService()
      pool.startJobs()
      await pool.clock.pass(60 * MINUTES)
      assertRetired(pool, 'ripple')
      assert.equal(intentsOf(pool, 'activation').length, 1, `${route} ${at}`)
    }
  })

  it('archives none that a false zero shows as empty', async () => {
    const pool = await poolOf(['stellar'])
    makeOld(pool, 'stellar')
    pool.startJobs()
    await until(pool, () => entries(pool, 'replaced') > 0)
    const wallet = pool.fake.wallet('stellar-spend-1')
    pool.fake.chain('stellar').add(wallet.address, null, BigInt(80000))
    const zero = { how: 'answer', body: { nativeAmount: '0' } } as const
    pool.fake.next('getMaxSpendable', zero)
    pool.fake.next('makeSpend', { ...refused, code: 'NETWORK_ERROR' })
    await until(pool, () => pool.logs.join().includes('The retirement of'))
    assert.equal(wallet.archived, false)
    await pool.clock.pass(70 * MINUTES)
    assertRetired(pool, 'stellar')
  })

  it('keeps its activation when the settings change after it', async () => {
    const pool = await poolOf(['stellar'])
    makeOld(pool, 'stellar')
    await stopAfterActivation(pool)
    const chain = pool.chains.get('stellar')
    const coin = chain?.assets.get('stellar')
    assert.ok(chain != null && coin != null)
    chain.activation = '600000'
    chain.assets.delete('stellar')
    chain.assets.set('xlm', coin)
    pool.startJobs()
    await pool.clock.pass(40 * MINUTES)
    assertRetired(pool, 'stellar')
    const replaced = pool.lines().find(line => line.kind === 'replaced')
    assert.equal(replaced.reserve, ACTIVATION)
    assert.equal(intentsOf(pool, 'activation').length, 1)
  })

  it('reads a wallet that is stuck once an hour, until something moves', async () => {
    const pool = await poolOf(['base'])
    makeOld(pool, 'base')
    pool.startJobs()
    await until(pool, () => entries(pool, 'replaced') > 0)
    const { address, id } = pool.fake.wallet('base-spend-1')
    const reads = (): number =>
      pool.fake.calls.filter(
        ({ route, body }) => route === 'resync' && body.walletId === id
      ).length
    const before = reads()
    pool.fake.chain('base').add(address, 'odd', BigInt(5))
    await pool.clock.pass(6 * HOURS)
    const looks = reads() - before
    assert.ok(looks >= 4 && looks <= 7, String(looks))
    await pool.clock.run(pool.pay('base', { address, nativeAmount: '1500000' }))
    await pool.clock.pass(15 * MINUTES)
    assertRetired(pool, 'base')
  })

  it('resumes when only its first entry was written', async () => {
    const pool = await poolOf(['ripple'])
    const { leaseId } = await lend(pool, 'ripple')
    pool.ledger.append({ kind: 'returning', lease: leaseId })
    pool.ledger.append({
      kind: 'retiring',
      chain: 'ripple',
      walletId: 'ripple-spend-1'
    })
    pool.restartService()
    pool.startJobs()
    await pool.clock.pass(40 * MINUTES)
    assert.equal(entries(pool, 'released'), 1)
    assertRetired(pool, 'ripple')
  })

  it('refused at the caps is finished on another day', async () => {
    const pool = await poolOf(['stellar'])
    makeOld(pool, 'stellar')
    pool.fake.rates.set('stellar', dayCap(DAY))
    pool.startJobs()
    // The return alone takes the day to its cap, and so past the next fee:
    pool.fake.chain('stellar').fee = BigInt(10)
    await pool.clock.pass(30 * MINUTES)
    assert.equal(entries(pool, 'replaced'), 0)
    assert.match(pool.logs.join(), /retirement of wallet \S+ stopped: The fee/)
    assert.deepEqual(intentsOf(pool, 'activation'), [])
    pool.fake.rates.set('stellar', 1)
    await pool.clock.pass(12 * HOURS)
    assertRetired(pool, 'stellar')
  })

  it('needs the settings of a replacement', async () => {
    const pool = await poolOf(['stellar'])
    makeOld(pool, 'stellar')
    const chain = pool.chains.get('stellar')
    assert.ok(chain != null)
    chain.activation = undefined
    pool.startJobs()
    await pool.clock.pass(MINUTES)
    assert.match(pool.logs.join(), /have no activation/)
  })

  it('makes no second wallet while the engine loads the first', async () => {
    const pool = await poolOf(['stellar'])
    makeOld(pool, 'stellar')
    pool.startJobs()
    pool.fake.onCall = route => {
      if (
        route === 'makeSpend' &&
        pool.fake.count('createCurrencyWallet') === 1
      ) {
        pool.ledger.close()
      }
    }
    await pool.clock.pass(5 * MINUTES)
    pool.fake.onCall = () => {}
    const [made] = [...pool.fake.wallets.values()].slice(-1)
    assert.equal(made.name, 'spend-after-stellar-spend-1')
    made.loaded = false
    pool.restartService()
    pool.startJobs()
    pool.logs.length = 0
    await pool.clock.pass(4 * MINUTES)
    // With its id, for a person who has to archive one that never loads:
    assert.ok(
      pool.logs.some(line =>
        line.endsWith(`has not loaded every wallet: ${made.id}`)
      )
    )
    await pool.clock.pass(20 * MINUTES)
    assert.equal(pool.fake.count('createCurrencyWallet'), 1)
    assert.equal(entries(pool, 'replaced'), 0)
    made.loaded = true
    await pool.clock.pass(30 * MINUTES)
    assertRetired(pool, 'stellar')
  })
})

describe('a new wallet', () => {
  const NAME = 'spend-after-stellar-spend-1'

  it('is the one that a failed creation left behind', async () => {
    for (const name of [NAME, '']) {
      const pool = await poolOf(['stellar'])
      const [wallet] = pool.chains.get('stellar')?.spendWallets ?? []
      wallet.inServiceSince = '2026-01-01'
      pool.fake.next('createCurrencyWallet', lost)
      // The failure can come before it has its name:
      pool.fake.onCall = route => {
        if (route !== 'currencyWallets') return
        for (const made of pool.fake.wallets.values()) {
          if (made.name === NAME) made.name = name
        }
      }
      pool.startJobs()
      await pool.clock.pass(5 * MINUTES)
      assert.equal(pool.fake.count('createCurrencyWallet'), 1)
      assert.equal(entries(pool, 'replaced'), 1, name)
    }
  })

  it('keeps its name after a stop, though its creation failed before it', async () => {
    const pool = await poolOf(['stellar'])
    const [wallet] = pool.chains.get('stellar')?.spendWallets ?? []
    wallet.inServiceSince = '2026-01-01'
    pool.fake.next('createCurrencyWallet', lost)
    let isMade = false
    pool.fake.onCall = route => {
      if (route !== 'currencyWallets' || isMade) return
      for (const made of pool.fake.wallets.values()) {
        if (made.name?.startsWith('spend-after') !== true) continue
        made.name = null
        isMade = true
      }
    }
    await stopAfterActivation(pool)
    pool.startJobs()
    await pool.clock.pass(40 * MINUTES)
    assertRetired(pool, 'stellar')
    assert.equal(pool.fake.count('createCurrencyWallet'), 1)
  })

  it('is asked for again when the creation left none', async () => {
    const pool = await poolOf(['stellar'])
    const [wallet] = pool.chains.get('stellar')?.spendWallets ?? []
    wallet.inServiceSince = '2026-01-01'
    pool.fake.next('createCurrencyWallet', refused)
    pool.startJobs()
    await pool.clock.pass(30 * MINUTES)
    assert.equal(pool.fake.count('createCurrencyWallet'), 2)
    assertRetired(pool, 'stellar')
  })

  it('is made after the one before it', async () => {
    const pool = await poolOf(['stellar', 'ripple'])
    for (const chain of pool.chains.values()) {
      for (const wallet of chain.spendWallets ?? []) {
        wallet.inServiceSince = '2026-01-01'
      }
    }
    pool.fake.next(
      'createCurrencyWallet',
      { how: 'slow', ms: 90 * SECONDS },
      { how: 'slow', ms: 90 * SECONDS }
    )
    let first = 0
    pool.fake.onCall = route => {
      if (route !== 'createCurrencyWallet') return
      const now = pool.clock.now().getTime()
      if (first === 0) first = now
      else assert.ok(now - first >= 90 * SECONDS)
    }
    pool.startJobs()
    await pool.clock.pass(30 * MINUTES)
    assert.equal(entries(pool, 'replaced'), 2)
    assert.equal(pool.fake.count('createCurrencyWallet'), 2)
    // Each is its own chain's:
    const lease = await lend(pool, 'ripple')
    const fresh = replacementOf(pool, 'ripple-spend-1')
    assert.equal(lease.address, pool.fake.wallet(fresh).address)
    assert.equal(
      await codeOf(lend(pool, 'ripple')),
      'blocked: no free spend wallet'
    )
  })
})

describe('the routes', () => {
  async function serve(plugins: string[], wallets?: number): Promise<Service> {
    return await openService(await poolOf(plugins, wallets))
  }

  /** What a caller sends, which has no nulls. */
  const asked = (chain: string, over: object = {}): Record<string, unknown> => {
    const { currency, nativeAmount, ...body } = leaseBody(chain)
    return { ...body, ...over }
  }

  const refusal = ({ status, body }: Reply): [number, string] => [
    status,
    body.code
  ]

  it('lend a wallet and take it back', async () => {
    const service = await serve(['ripple'])
    const { pool } = service
    const body = asked('ripple', topUp('ripple'))
    const lease = await service.run('POST /lease', body)
    assert.equal(lease.status, 200)
    const { importText } = lease.body
    const [intent] = intentsOf(pool, 'topUp')
    assert.deepEqual(lease.body, {
      leaseId: pool.ledger.state.openLeases()[0].line.id,
      walletType: 'wallet:ripple',
      address: 'ripple-spend-1Address',
      importText: pool.fake.wallet('ripple-spend-1').keys.rippleKey,
      expiresAt: pool.ledger.state.openLeases()[0].line.expiresAt,
      topUp: {
        id: intent.id,
        txid: intent.txid,
        feeNative: '1000',
        feeUsd: 0.001
      }
    })
    const full = await service.run('POST /lease', asked('ripple'))
    assert.deepEqual(refusal(full), [409, 'blocked: no free spend wallet'])

    const { leaseId } = lease.body
    const back = await service.run('POST /release', { leaseId })
    assert.equal(back.status, 200)
    assert.deepEqual(back.body.returned[1], {
      currency: 'ripple',
      nativeAmount: String(COIN + 70000 - 2000),
      txid: intentsOf(pool, 'return')[1].txid,
      feeUsd: 0.001
    })
    const over = await service.run('POST /lease', body)
    assert.deepEqual(refusal(over), [409, 'lease over'])
    const none = await service.run('POST /release', { leaseId: 'none' })
    assert.deepEqual(refusal(none), [404, 'unknown lease'])

    const plain = await service.run('POST /lease', asked('ripple'))
    assert.equal(plain.body.topUp, null)
    assert.ok(!service.logs.join().includes(importText))
  })

  it('refuse each field that does not fit, by its name', async () => {
    const service = await serve(['ripple', 'base'])
    service.pool.chains.get('ripple')?.assets.forEach(asset => {
      asset.maxFund = '70000'
    })
    const cases: Array<[object, string]> = [
      [{ requestId: '' }, 'requestId'],
      [{ chain: 'xrp' }, 'chain'],
      [{ ttlMinutes: 0 }, 'ttlMinutes'],
      [{ ttlMinutes: 1.5 }, 'ttlMinutes'],
      [{ ttlMinutes: 61 }, 'ttlMinutes'],
      [{ lane: undefined }, 'lane'],
      [{ currency: 'ripple' }, 'nativeAmount'],
      [{ nativeAmount: '1' }, 'currency'],
      [{ currency: 'base', nativeAmount: '1' }, 'currency'],
      [{ currency: 'ripple', nativeAmount: '0' }, 'nativeAmount'],
      [{ currency: 'ripple', nativeAmount: '70001' }, 'nativeAmount']
    ]
    for (const [over, field] of cases) {
      const reply = await service.run('POST /lease', asked('ripple', over))
      const what = JSON.stringify(over)
      assert.deepEqual(refusal(reply), [400, 'bad request'], what)
      assert.match(reply.body.error, new RegExp(`at \\.${field}$`), what)
    }
    const bad = await service.run('POST /release', {})
    assert.deepEqual(refusal(bad), [400, 'bad request'])
    assert.deepEqual(service.pool.kinds(), [])
    const most = asked('ripple', { ttlMinutes: 60, ...topUp('ripple') })
    assert.equal((await service.run('POST /lease', most)).status, 200)
  })

  it('say why a token cannot come home', async () => {
    const service = await serve(['base'])
    const { pool } = service
    const { body } = await service.run('POST /lease', asked('base'))
    pool.fake.chain('base').pay({
      from: body.address,
      to: 'lane',
      amount: BigInt(COIN - 1000)
    })
    const stuck = await service.run('POST /release', { leaseId: body.leaseId })
    assert.deepEqual(refusal(stuck), [409, 'blocked: pool funds'])
    assert.match(stuck.body.error, /^The wallet has too little of its coin/)
  })

  it('stop at once, with the lease’s return begun and nothing sent', async () => {
    const service = await serve(['ripple'])
    const { pool } = service
    const { body } = await service.run('POST /lease', asked('ripple'))
    const { leaseId } = body
    const work = service.call('POST /release', { body: { leaseId } })
    await pool.clock.pass(MINUTES)
    await pool.clock.run(service.server.stop())
    assert.deepEqual(refusal(await work), [503, 'stopping'])
    assert.deepEqual(pool.kinds(), ['lease', 'returning'])
  })

  it('show each spend wallet in service, with its transactions', async () => {
    const service = await serve(['ripple', 'base'], 2)
    const { pool } = service
    pool.fake.tokens.set('ripple xrp-rlusdId', { code: 'RLUSD', decimals: 6 })
    addHistory(pool, 'ripple', 'ripple-spend-1', 3)
    addHistory(pool, 'ripple', 'ripple-spend-1', 2, 'xrp-rlusdId')
    await lend(pool, 'ripple')
    pool.fake.wallet('base-spend-2').ratio = 0.9
    const read = async (): Promise<any[]> =>
      (await service.run('GET /budget')).body.spendWallets
    const at = (chain: string, i: number, over: object = {}): object => ({
      chain,
      walletId: `${chain}-spend-${i}`,
      transactions: 0,
      leased: false,
      stranded: false,
      ...over
    })
    assert.deepEqual(await read(), [
      at('ripple', 1, { transactions: 5, leased: true }),
      at('ripple', 2),
      at('base', 1),
      at('base', 2, { transactions: null })
    ])
    pool.fake.next('getNumTransactions', refused)
    const partly = (await read()).filter(wallet => wallet.transactions == null)
    assert.equal(partly.length, 2)
    pool.fake.next('currencyWallets', refused)
    assert.ok((await read()).every(wallet => wallet.transactions == null))
  })

  it('show a retired wallet only while its token cannot leave it', async () => {
    const service = await serve(['base'])
    const { pool } = service
    const [config] = pool.chains.get('base')?.spendWallets ?? []
    config.inServiceSince = '2026-01-01'
    const { address } = pool.fake.wallet('base-spend-1')
    pool.fake
      .chain('base')
      .pay({ from: address, to: 'lane', amount: BigInt(COIN - 1000) })
    pool.startJobs()
    await pool.clock.pass(6 * MINUTES)
    const read = async (): Promise<any[]> =>
      (await service.run('GET /budget')).body.spendWallets
    const [stuck, ...others] = await read()
    assert.equal(stuck.walletId, 'base-spend-1')
    assert.deepEqual([stuck.stranded, stuck.leased, others], [true, false, []])
    assert.equal(
      await codeOf(lend(pool, 'base')),
      'blocked: no free spend wallet'
    )
    await pool.clock.run(pool.pay('base', { address, nativeAmount: '5000' }))
    await pool.clock.pass(40 * MINUTES)
    assertRetired(pool, 'base')
    const live = (await read()).map(wallet => wallet.walletId)
    assert.deepEqual(live, [replacementOf(pool, 'base-spend-1')])
  })
})
