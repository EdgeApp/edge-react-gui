import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { isRemembered } from '../runner/redact'
import { dayCap } from './budget'
import { LedgerUnavailable } from './ledger'
import { rulesOf } from './plugins'
import type { Folder, KeyResult } from './recover'
import type { KeyFile } from './routes'
import {
  type FakeRoute,
  type FakeWallet,
  type Fault,
  IMPORT_FORMATS,
  importedAddress
} from './test/fakeEngine'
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
import { closingServices, type Service } from './test/service'

const SECONDS = 1000
const MINUTES = 60 * SECONDS
const DAYS = 24 * 60 * MINUTES
const TOP_UP = '30000'

const openService = closingServices()
const openPool = closingPools()

async function poolOf(...plugins: string[]): Promise<Pool> {
  const pool = await openPool(NOON, plugins)
  for (const chain of pool.chains.values()) {
    const { leastToOpen = TOP_UP } = rulesOf(chain.pluginId)
    chain.feeCoinTopUp = leastToOpen
  }
  return pool
}

let counter = 0

/** A key that was made for this test, on a chain that has it hold this. */
function keyOf(
  pool: Pool,
  pluginId: string,
  coin: number,
  tokens: Record<string, number> = {}
): KeyFile & { secret: string; address: string } {
  const secret = `made up seed words number ${++counter}`
  const address = importedAddress(pluginId, secret)
  const chain = pool.fake.chain(pluginId)
  chain.add(address, null, BigInt(coin))
  for (const [tokenId, amount] of Object.entries(tokens)) {
    chain.add(address, tokenId, BigInt(amount))
  }
  const formats = IMPORT_FORMATS[pluginId]
  const field = formats == null ? 'Mnemonic' : 'Key'
  return {
    name: `key-${counter}.json`,
    walletType: `wallet:${pluginId}`,
    privateKeys: { [`${pluginId}${field}`]: secret, ...formats },
    secret,
    address
  }
}

function wifOf(pool: Pool, coin: number): KeyFile & { secret: string } {
  const secret = `madeUpWif${++counter}`
  pool.fake.paperKeys.set(secret, `${secret}Address`)
  pool.fake.chain('litecoin').add(`${secret}Address`, null, BigInt(coin))
  return {
    name: `wif-${counter}`,
    walletType: 'wallet:litecoin',
    wif: secret,
    secret
  }
}

const setTopUp = (pool: Pool, chainName: string, amount?: string): void => {
  const chain = pool.chains.get(chainName)
  assert.ok(chain != null)
  chain.feeCoinTopUp = amount
}

/** What a lone key's end is until its sweep is in a block. */
const SENT = 'failed: sent, not confirmed'

/** Recovers a lone key, and once more when its sweep is in a block. */
const sweepAll = async (pool: Pool, ...keys: KeyFile[]): Promise<string[]> => {
  await recover(pool, folderOf(...keys))
  await pool.clock.pass(MINUTES)
  return await ends(pool, ...keys)
}

/** A folder without what only the test knows of its keys. */
const folderOf = (...keys: KeyFile[]): Folder => ({
  folder: `folder-${++counter}`,
  keys: keys.map(({ name, walletType, privateKeys, wif }) => ({
    name,
    walletType,
    privateKeys,
    wif
  })),
  run: RUN
})

const recover = async (pool: Pool, folder: Folder): Promise<KeyResult[]> =>
  await pool.clock.run(pool.recoveries.recover(folder))

const outcomes = (results: KeyResult[]): string[] =>
  results.map(({ outcome, reason }) =>
    reason == null ? outcome : `${outcome}: ${reason}`
  )

/** Recovers keys as one folder, and answers how each ended. */
const ends = async (pool: Pool, ...keys: KeyFile[]): Promise<string[]> =>
  outcomes(await recover(pool, folderOf(...keys)))

/** Has a wallet made for each key, which no call has read yet. */
async function importAll(pool: Pool, folder: Folder): Promise<FakeWallet[]> {
  const faults = folder.keys.map(() => refuse('NETWORK_ERROR'))
  pool.fake.next('getRawPrivateKey', ...faults)
  await recover(pool, folder)
  return imported(pool)
}

/** Counts the resyncs of each wallet, whose reading then takes this long. */
function readFor(
  pool: Pool,
  minutesOf: (walletId: string) => number
): Map<string, number> {
  const resyncs = new Map<string, number>()
  pool.fake.onCall = route => {
    if (route !== 'resync') return
    const { body } = pool.fake.calls[pool.fake.calls.length - 1]
    const id = String(body.walletId)
    resyncs.set(id, (resyncs.get(id) ?? 0) + 1)
    // It is polled three times a minute:
    pool.fake.wallet(id).slowPolls = 3 * minutesOf(id)
  }
  return resyncs
}

const imported = (pool: Pool): FakeWallet[] =>
  [...pool.fake.wallets.values()].filter(
    ({ name }) => name?.startsWith('recover-') === true
  )

const entries = (pool: Pool, kind: string): any[] =>
  pool.lines().filter(line => line.kind === kind)

/** The payments out of the keys, as currency and amount, in order. */
const sentHome = (pool: Pool): Array<[string, string]> =>
  entries(pool, 'intent')
    .filter(({ purpose }) => purpose === 'recovery')
    .map(({ currency, nativeAmount }) => [currency, nativeAmount])

const topUps = (pool: Pool): any[] =>
  entries(pool, 'intent').filter(({ purpose }) => purpose === 'feeCoinTopUp')

const refuse = (code: string, message = 'It failed'): Fault => ({
  how: 'refuse',
  status: 500,
  code,
  message
})
const lost = broadcastFailed('work, then fail')
const failed = broadcastFailed
const hang: Fault = { how: 'hang' }

describe('a lone key', () => {
  it('is swept, and recovered once the sweep is in a block', async () => {
    const pool = await poolOf('litecoin')
    const key = wifOf(pool, 50000)
    pool.fake.chain('litecoin').stalled = true
    const [first] = await recover(pool, folderOf(key))
    const [intent] = entries(pool, 'intent')
    const expected = {
      name: key.name,
      outcome: 'failed',
      reason: 'sent, not confirmed',
      sent: [
        {
          currency: 'litecoin',
          nativeAmount: '49000',
          txid: intent.txid,
          feeNative: '1000',
          feeMicros: 10
        }
      ],
      dust: []
    }
    assert.deepEqual(first, expected)
    // However long the chain takes, also over a restart:
    await pool.clock.pass(2 * DAYS)
    pool.restartService()
    const [second] = await recover(pool, folderOf(key))
    assert.deepEqual(second, expected)

    pool.fake.chain('litecoin').stalled = false
    await pool.clock.pass(MINUTES)
    const { reason, ...done } = expected
    // Every call after that says the same, so that no answer can be missed:
    for (let i = 0; i < 2; ++i) {
      const [result] = await recover(pool, folderOf(key))
      assert.deepEqual(result, { ...done, outcome: 'recovered' })
    }
    assert.deepEqual(pool.kinds(), ['intent', 'sent', 'saved'])
    assert.equal(pool.fake.count('broadcastTx'), 1)
    assert.deepEqual(intent.run, RUN)
    assert.match(intent.source, /^[0-9a-f]{64}$/)
    assert.equal(pool.fake.count('createCurrencyWallet'), 0)
  })

  it('whose sweep the chain dropped is sent again, as the same one', async () => {
    for (const restarted of [false, true]) {
      const pool = await poolOf('litecoin')
      const chain = pool.fake.chain('litecoin')
      chain.stalled = true
      const key = wifOf(pool, 50000)
      assert.deepEqual(await ends(pool, key), [SENT])
      const [{ txid }] = entries(pool, 'intent')
      const fees = pool.ledger.state.spentMicros(DAY)
      if (restarted) pool.restartService()

      // As often as it takes, with a node that refuses it in between:
      for (let i = 0; i < 3; ++i) {
        chain.drop(txid)
        pool.fake.next('broadcastTx', failed(), failed(), failed())
        assert.deepEqual(await ends(pool, key), [SENT])
        assert.equal(chain.txs.length, 0)
        assert.deepEqual(await ends(pool, key), [SENT])
        assert.equal(chain.txs[0].txid, txid)
      }
      chain.stalled = false
      await pool.clock.pass(MINUTES)
      const [result] = await recover(pool, folderOf(key))
      assert.equal(result.outcome, 'recovered')
      assert.deepEqual(
        result.sent.map(sent => sent.txid),
        [txid]
      )
      assert.deepEqual(pool.kinds(), ['intent', 'sent', 'saved'])
      assert.equal(pool.ledger.state.spentMicros(DAY), fees)
      assert.equal(
        chain.balance(`${key.secret}Address`),
        BigInt(0),
        'the key still holds its money'
      )
    }
  })

  it('whose open sweep comes out the same is that sweep', async () => {
    const pool = await poolOf('litecoin')
    const chain = pool.fake.chain('litecoin')
    const key = wifOf(pool, 50000)
    // No node took it, and nobody can say so:
    pool.fake.next('broadcastTx', failed(), failed(), failed())
    assert.deepEqual(await ends(pool, key), ['failed: unresolved'])
    // Other bytes are another payment, which has to wait:
    chain.fee += BigInt(1)
    assert.deepEqual(await ends(pool, key), ['failed: wallet on hold'])
    chain.fee -= BigInt(1)
    assert.deepEqual(await sweepAll(pool, key), ['recovered'])
    assert.deepEqual(pool.kinds(), ['intent', 'sent', 'saved'])
  })

  it('swept twice is done when either sweep is in a block', async () => {
    for (const lands of ['first', 'second']) {
      const pool = await poolOf('litecoin')
      const chain = pool.fake.chain('litecoin')
      chain.stalled = true
      const key = wifOf(pool, 50000)
      await ends(pool, key)
      const first = chain.txs[0].txid
      chain.drop(first)
      chain.fee += BigInt(1)
      const [both] = await recover(pool, folderOf(key))
      assert.equal(both.reason, 'sent, not confirmed')
      const second = chain.txs[0].txid
      assert.deepEqual(
        both.sent.map(({ txid }) => txid),
        [first, second]
      )
      if (lands === 'first') {
        chain.drop(second)
        chain.sendAgain(first)
      }
      chain.stalled = false
      await pool.clock.pass(MINUTES)
      const [result] = await recover(pool, folderOf(key))
      assert.equal(result.outcome, 'recovered')
      assert.deepEqual(
        result.sent.map(({ txid }) => txid),
        [lands === 'first' ? first : second]
      )
      assert.equal(sentHome(pool).length, 2)
    }
  })

  it('is not held by an open sweep whose coins another one spent', async () => {
    const pool = await poolOf('litecoin')
    const chain = pool.fake.chain('litecoin')
    const key = wifOf(pool, 50000)
    chain.stalled = true
    assert.deepEqual(await ends(pool, key), [SENT])
    const [{ txid }] = entries(pool, 'intent')
    chain.drop(txid)
    chain.fee += BigInt(1)
    pool.fake.next('broadcastTx', failed(), failed(), failed())
    assert.deepEqual(await ends(pool, key), ['failed: unresolved'])
    chain.sendAgain(txid)
    chain.stalled = false
    await pool.clock.pass(MINUTES)
    assert.deepEqual(await ends(pool, key), ['recovered'])
    assert.deepEqual(
      entries(pool, 'void').map(({ reason }) => reason),
      ['coins spent']
    )
    assert.equal(pool.ledger.state.open.size, 0)
  })

  it('sends what came in later, though a beaten sweep of it is open', async () => {
    const pool = await poolOf('litecoin')
    const chain = pool.fake.chain('litecoin')
    const key = wifOf(pool, 50000)
    chain.stalled = true
    assert.deepEqual(await ends(pool, key), [SENT])
    const [{ txid }] = entries(pool, 'intent')
    chain.drop(txid)
    chain.fee += BigInt(1)
    pool.fake.next('broadcastTx', failed(), failed(), failed())
    assert.deepEqual(await ends(pool, key), ['failed: unresolved'])
    chain.sendAgain(txid)
    chain.stalled = false
    chain.add(`${key.secret}Address`, null, BigInt(20000))
    await pool.clock.pass(MINUTES)
    assert.deepEqual(await sweepAll(pool, key), ['recovered'])
    assert.equal(chain.balance(`${key.secret}Address`), BigInt(0))
  })

  it('has less than the chain takes, which is dust and no open payment', async () => {
    const pool = await poolOf('litecoin')
    const key = wifOf(pool, 1000 + 5459)
    assert.deepEqual(await ends(pool, key), ['dust'])
    assert.deepEqual(pool.kinds(), ['dust'])
  })

  it('waits for a sweep that a person closed and the chain took after all', async () => {
    const pool = await poolOf('litecoin')
    const chain = pool.fake.chain('litecoin')
    const key = wifOf(pool, 50000)
    chain.stalled = true
    pool.funding('litecoin').held.add('balance')
    pool.fake.next('broadcastTx', lost, lost, lost)
    assert.deepEqual(await ends(pool, key), ['failed: unresolved'])
    const [{ id, txid }] = entries(pool, 'intent')
    chain.drop(txid)
    pool.funding('litecoin').held.clear()
    pool.ledger.append({ kind: 'void', intent: id, reason: 'settled' })

    const isWaiting = async (): Promise<void> => {
      const [result] = await recover(pool, folderOf(key))
      assert.equal(result.reason, 'sent, not confirmed')
      assert.deepEqual(
        result.sent.map(sent => sent.txid),
        [txid]
      )
    }
    // Also before the wallet shows it:
    chain.sendAgain(txid)
    await isWaiting()
    await pool.clock.pass(MINUTES)
    await isWaiting()
    assert.deepEqual(pool.kinds(), ['intent', 'void'])
    // Dropped once more, it is swept again, and told once:
    chain.drop(txid)
    await isWaiting()
    assert.deepEqual(pool.kinds(), [
      'intent',
      'void',
      'intent',
      'sent',
      'saved'
    ])
    chain.stalled = false
    await pool.clock.pass(MINUTES)
    assert.deepEqual(await ends(pool, key), ['recovered'])
  })

  it('is not told of a sweep that a person closed and another one replaced', async () => {
    const pool = await poolOf('litecoin')
    const chain = pool.fake.chain('litecoin')
    const key = wifOf(pool, 50000)
    pool.fake.next('broadcastTx', failed(), failed(), failed())
    assert.deepEqual(await ends(pool, key), ['failed: unresolved'])
    const [{ id, txid }] = entries(pool, 'intent')
    pool.ledger.append({ kind: 'void', intent: id, reason: 'settled' })
    chain.fee += BigInt(1)
    const [result] = await recover(pool, folderOf(key))
    assert.equal(result.sent.length, 1)
    assert.notEqual(result.sent[0].txid, txid)
  })

  it('that has more later is swept again', async () => {
    const pool = await poolOf('litecoin')
    const key = wifOf(pool, 50000)
    assert.deepEqual(await sweepAll(pool, key), ['recovered'])
    const address = `${key.secret}Address`
    pool.fake.chain('litecoin').add(address, null, BigInt(20000))
    const [result] = await recover(pool, folderOf(key))
    assert.equal(result.reason, 'sent, not confirmed')
    assert.deepEqual(
      result.sent.map(({ nativeAmount }) => nativeAmount),
      ['19000']
    )
    await pool.clock.pass(MINUTES)
    assert.deepEqual(await ends(pool, key), ['recovered'])
  })

  it('is not swept with bytes that cannot be read', async () => {
    const pool = await poolOf('litecoin')
    const key = wifOf(pool, 50000)
    pool.funding('litecoin').garbled = true
    assert.deepEqual(await ends(pool, key), ['failed: engine unavailable'])
    assert.deepEqual(pool.kinds(), [])
    assert.equal(pool.fake.count('broadcastTx'), 0)
  })

  it('is told what was sent when nobody can look for it', async () => {
    const pool = await poolOf('litecoin')
    pool.fake.next('getNumTransactions', { how: 'hang' })
    pool.fake.next('getTransactions', { how: 'hang' })
    const [result] = await recover(pool, folderOf(wifOf(pool, 50000)))
    assert.deepEqual(
      [result.outcome, result.reason, result.sent.length],
      ['failed', 'engine unavailable', 1]
    )
  })

  it('is done with only for two of the engine’s answers', async () => {
    const pool = await poolOf('litecoin')
    assert.deepEqual(await ends(pool, wifOf(pool, 0)), ['empty'])
    assert.deepEqual(entries(pool, 'dust'), [])

    const [result] = await recover(pool, folderOf(wifOf(pool, 900)))
    assert.equal(result.outcome, 'dust')
    assert.deepEqual(result.dust, [
      { currency: 'litecoin', nativeAmount: null }
    ])
    const [dust] = entries(pool, 'dust')
    assert.deepEqual([dust.nativeAmount, dust.run], [null, RUN])
    assert.match(dust.source, /^[0-9a-f]{64}$/)

    const words = 'Private key has no funds'
    const faults: Array<[FakeRoute, Fault, string]> = [
      ['sweepPrivateKeys', refuse('INTERNAL_ERROR'), 'refused by the engine'],
      [
        'sweepPrivateKeys',
        refuse('INTERNAL_ERROR', `${words}.`),
        'refused by the engine'
      ],
      [
        'sweepPrivateKeys',
        refuse('NETWORK_ERROR', words),
        'refused by the engine'
      ],
      ['sweepPrivateKeys', { how: 'hang' }, 'engine unavailable'],
      ['signTx', refuse('INTERNAL_ERROR', words), 'refused by the engine'],
      ['signTx', refuse('INSUFFICIENT_FUNDS'), 'refused by the engine'],
      ['wallet', refuse('INTERNAL_ERROR', words), 'refused by the engine']
    ]
    const key = wifOf(pool, 50000)
    for (const [route, fault, reason] of faults) {
      pool.fake.next(route, fault)
      assert.deepEqual(await ends(pool, key), [`failed: ${reason}`])
    }
    assert.equal(entries(pool, 'dust').length, 1)
    assert.deepEqual(await sweepAll(pool, key), ['recovered'])
  })

  it('has failed while its payment is open, sent or not', async () => {
    const pool = await poolOf('litecoin')
    const key = wifOf(pool, 50000)
    pool.funding('litecoin').held.add('balance')
    pool.fake.next('saveTx', { how: 'hang' })
    const [result] = await recover(pool, folderOf(key))
    assert.equal(result.outcome, 'failed')
    assert.equal(result.reason, 'wallet on hold')
    assert.equal(result.sent.length, 1)
    assert.deepEqual(await ends(pool, key), ['failed: wallet on hold'])
    pool.funding('litecoin').held.clear()
    await pool.clock.pass(MINUTES)
    assert.deepEqual(await ends(pool, key), ['recovered'])
    assert.equal(pool.ledger.state.open.size, 0)

    const other = wifOf(pool, 50000)
    pool.fake.next('broadcastTx', lost, lost, lost)
    pool.funding('litecoin').held.add('balance')
    assert.deepEqual(await ends(pool, other), ['failed: unresolved'])
  })
})

describe('a wallet’s key', () => {
  it('is imported, spent and archived, with coins and without', async () => {
    const pool = await poolOf('litecoin', 'base')
    const { running } = pool.fake
    const coins = keyOf(pool, 'litecoin', 50000)
    const account = keyOf(pool, 'base', 9000, { 'base-usdcId': 700 })
    const results = await recover(pool, folderOf(coins, account))
    assert.deepEqual(outcomes(results), ['recovered', 'recovered'])
    // The token before the coin that pays its fee:
    assert.deepEqual(sentHome(pool), [
      ['litecoin', '49000'],
      ['base-usdc', '700'],
      ['base', '6600']
    ])
    assert.deepEqual(
      results[1].sent.map(({ currency }) => currency),
      ['base-usdc', 'base']
    )
    for (const { archived, name, keys } of imported(pool)) {
      assert.ok(archived)
      assert.match(name ?? '', /^recover-[0-9a-f]{64}$/)
      assert.ok(Object.values(keys).length > 0)
    }
    assert.equal(entries(pool, 'imported').length, 2)
    assert.equal(entries(pool, 'archived').length, 2)
    assert.equal(pool.fake.running, running)
    assert.equal(pool.ledger.state.open.size, 0)
  })

  it('recovered again has the same wallet, and is empty', async () => {
    const pool = await poolOf('litecoin', 'base')
    const folder = folderOf(
      keyOf(pool, 'litecoin', 50000),
      keyOf(pool, 'base', 9000, { 'base-usdcId': 700 }),
      wifOf(pool, 50000)
    )
    await recover(pool, folder)
    await pool.clock.pass(MINUTES)
    for (const restarted of [false, true]) {
      if (restarted) pool.restartService()
      const results = await recover(pool, folder)
      assert.deepEqual(outcomes(results), ['empty', 'empty', 'recovered'])
      assert.deepEqual(
        results.map(({ sent }) => sent.length),
        [0, 0, 1]
      )
      assert.ok(imported(pool).every(({ archived }) => archived))
    }
    assert.equal(pool.fake.count('createCurrencyWallet'), 2)
    assert.equal(imported(pool).length, 2)
    assert.equal(sentHome(pool).length, 4)
    // What came in while it was archived is in no view that it had:
    assert.equal(pool.fake.count('resync'), 8)
    // An entry each time that it was taken out of the archive:
    assert.equal(entries(pool, 'imported').length, 6)
    assert.equal(entries(pool, 'archived').length, 6)
  })

  it('starts no engine for one that was recovered before', async () => {
    const pool = await poolOf('litecoin')
    const { running } = pool.fake
    await ends(pool, keyOf(pool, 'litecoin', 50000))
    const next = pool.recoveries.recover(
      folderOf(keyOf(pool, 'litecoin', 50000))
    )
    let most = 0
    pool.fake.onCall = () => {
      most = Math.max(most, pool.fake.running)
    }
    assert.deepEqual(outcomes(await pool.clock.run(next)), ['recovered'])
    assert.equal(most, running + 1)
  })

  it('leaves dust, which is entered and counts as recovered', async () => {
    // XRP's fee comes out of its reserve:
    for (const [plugin, kept, stays, least] of [
      ['litecoin', 0, 1000, 5460],
      ['ripple', 5000, 5000, 1]
    ] as const) {
      const pool = await poolOf(plugin)
      pool.fake.chain(plugin).reserve = BigInt(kept)
      // One unit less than what must stay and the least payment:
      const small = stays + least - 1
      const key = keyOf(pool, plugin, small)
      const [result] = await recover(pool, folderOf(key))
      assert.equal(result.outcome, 'dust', plugin)
      assert.deepEqual(result.dust, [
        { currency: plugin, nativeAmount: String(small) }
      ])
      const [dust] = entries(pool, 'dust')
      const [wallet] = imported(pool)
      assert.deepEqual(
        [dust.source, dust.nativeAmount],
        [wallet.id, String(small)]
      )
      assert.ok(wallet.archived)

      // One unit more can be sent, and what it leaves is no dust of its own:
      const more = keyOf(pool, plugin, small + 1)
      const [sent] = await recover(pool, folderOf(more))
      assert.deepEqual([sent.outcome, sent.dust], ['recovered', []])
      assert.equal(sent.sent[0].nativeAmount, String(least))
      assert.equal(entries(pool, 'dust').length, 1)
      assert.ok(imported(pool).every(({ archived }) => archived))
    }
  })

  it('is no dust for any other answer of the engine', async () => {
    const pool = await poolOf('litecoin')
    const key = keyOf(pool, 'litecoin', 50000)
    const zero: Fault = { how: 'answer', body: { nativeAmount: '0' } }
    const faults: Array<[string, () => void]> = [
      // Core answers zero for a node that did not answer:
      [
        'refused by the engine',
        () => {
          pool.fake.next('getMaxSpendable', zero)
          pool.fake.next('makeSpend', refuse('NETWORK_ERROR'))
        }
      ],
      [
        'wallets loading',
        () => {
          pool.fake.next('getMaxSpendable', ...Array(60).fill(zero))
        }
      ],
      [
        'refused by the engine',
        () => {
          pool.fake.next('getMaxSpendable', refuse('INTERNAL_ERROR'))
        }
      ],
      [
        'refused by the engine',
        () => {
          // The first one asks whether it can pay more than its maximum:
          const slow: Fault = { how: 'slow', ms: 1 }
          pool.fake.next('makeSpend', slow, refuse('INSUFFICIENT_FUNDS'))
        }
      ],
      [
        'refused by the engine',
        () => {
          pool.fake.next('signTx', refuse('INSUFFICIENT_FUNDS'))
        }
      ],
      [
        'engine unavailable',
        () => {
          pool.fake.next('balanceMap', { how: 'hang' })
        }
      ],
      [
        // The list leaves out the coin:
        'wallets loading',
        () => {
          pool.fake.next('balanceMap', {
            how: 'answer',
            body: { balances: [] }
          })
        }
      ]
    ]
    for (const [reason, fault] of faults) {
      fault()
      assert.deepEqual(await ends(pool, key), [`failed: ${reason}`])
      pool.fake.clearFaults()
      assert.deepEqual(entries(pool, 'dust'), [])
      assert.deepEqual(entries(pool, 'archived'), [])
    }
    assert.deepEqual(await ends(pool, key), ['recovered'])
    // The engine's own word for too little is one:
    for (const code of ['INSUFFICIENT_FUNDS', 'DUST_SPEND']) {
      pool.fake.next('getMaxSpendable', refuse(code))
      const small = keyOf(pool, 'litecoin', 10)
      assert.deepEqual(await ends(pool, small), ['dust'])
    }
  })

  it('stays while a payment is on its way to an address it used before', async () => {
    // One that may be sent, and one that is sent and in no block:
    for (const [awaited, isSent] of [
      [0, false],
      [1, false],
      [1, true]
    ] as const) {
      const pool = await poolOf('litecoin')
      const key = keyOf(pool, 'litecoin', 0)
      const addresses = [key.address, `${key.address}x1`]
      const chain = pool.fake.chain('litecoin')
      chain.add('payer', null, BigInt(1e9))
      for (const to of addresses) {
        chain.pay({ from: 'payer', to, amount: BigInt(50000) })
      }
      chain.mine()
      chain.stalled = isSent
      if (!isSent) {
        pool.fake.next('broadcastTx', failed(), failed(), failed())
      }
      const order = { address: addresses[awaited], nativeAmount: '6000' }
      const paid = await pool.clock.run(codeOf(pool.pay('litecoin', order)))
      assert.equal(paid, isSent ? 'done' : 'unresolved')
      // A new wallet has read nothing, and gives its first address:
      let isNew = true
      pool.fake.onCall = route => {
        if (route !== 'getRawPrivateKey' || !isNew) return
        const [made] = imported(pool)
        made.txs = []
        made.freshAddress = made.address
        made.ratio = 0
        isNew = false
      }
      // However long that takes:
      for (let i = 0; i < 3; ++i) {
        // After ten minutes the rest goes home, and the wallet stays for this:
        const isRest = isSent && i === 1
        const [end] = await ends(pool, key)
        assert.equal(
          end,
          isRest ? 'recovered' : 'failed: wallets loading',
          `${awaited} ${isSent} ${i}`
        )
        assert.equal(imported(pool)[0].archived, false)
        // Now nothing but the wallet's own history has the first address:
        pool.restartService()
      }
      const [wallet] = imported(pool)
      assert.ok(!addresses.includes(wallet.freshAddress))
      assert.equal(wallet.archived, false)
      const [{ id }] = entries(pool, 'intent')
      if (isSent) chain.stalled = false
      else pool.ledger.append({ kind: 'void', intent: id, reason: 'settled' })
      await pool.clock.pass(MINUTES)
      assert.deepEqual(await ends(pool, key), [isSent ? 'empty' : 'recovered'])
      assert.ok(wallet.archived)
      assert.ok(
        addresses.every(address => chain.balance(address) === BigInt(0))
      )
    }
  })

  it('keeps its coin until the pool accepts every token', async () => {
    for (const pluginId of ['ripple', 'algorand']) {
      const pool = await poolOf(pluginId)
      const chain = pool.fake.chain(pluginId)
      // Algorand takes no token's fee out of it:
      chain.reserve = BigInt(20000)
      const token = TOKENS[pluginId]
      const key = keyOf(pool, pluginId, 50000, {
        issued: 5,
        [`${token}Id`]: 700
      })
      for (const sent of [[token], [], []]) {
        const [result] = await recover(pool, folderOf(key))
        assert.equal(result.reason, 'refused by the engine')
        assert.deepEqual(
          result.sent.map(({ currency }) => currency),
          sent
        )
      }
      assert.match(pool.logs.join(), /\/issued .* does not accept it/)
      assert.equal(imported(pool)[0].archived, false)
      // Its coin is still there for its fee:
      chain.add(pool.funding(pluginId).address, 'issued', BigInt(0))
      const [result] = await recover(pool, folderOf(key))
      assert.equal(result.outcome, 'recovered')
      assert.deepEqual(
        result.sent.map(({ currency }) => currency),
        [`${pluginId}/issued`, pluginId]
      )
      assert.equal(topUps(pool).length, 0)
      assert.ok(imported(pool)[0].archived)
    }
  })

  it('is done with on Base below one fee, and with nothing', async () => {
    const pool = await poolOf('base')
    const full = keyOf(pool, 'base', 50000)
    const small = keyOf(pool, 'base', 400)
    assert.deepEqual(await ends(pool, full, small), ['recovered', 'dust'])
    assert.deepEqual(await ends(pool, full, small), ['empty', 'dust'])
    assert.ok(imported(pool).every(({ archived }) => archived))
  })

  it('has its dust entered once, however often it is looked at', async () => {
    const pool = await poolOf('base')
    // The coin that the token's fee leaves is too little to send:
    const key = keyOf(pool, 'base', 1500, { 'base-usdcId': 500 })
    const dust = [{ currency: 'base', nativeAmount: '500' }]
    const [first] = await recover(pool, folderOf(key))
    assert.equal(first.outcome, 'recovered')
    assert.deepEqual(first.dust, dust)
    pool.restartService()
    const [again] = await recover(pool, folderOf(key))
    assert.deepEqual([again.outcome, again.dust], ['dust', dust])
    assert.equal(entries(pool, 'dust').length, 1)
    // Another amount is another entry:
    pool.fake.chain('base').add(key.address, null, BigInt(1))
    await recover(pool, folderOf(key))
    assert.deepEqual(
      entries(pool, 'dust').map(({ nativeAmount }) => nativeAmount),
      ['500', '501']
    )
  })

  it('sends a token that grows by itself once in a call', async () => {
    const pool = await poolOf('base')
    const key = keyOf(pool, 'base', 1e6, { 'base-usdcId': 1e6 })
    pool.fake.onCall = route => {
      if (route !== 'saveTx') return
      pool.fake.chain('base').add(key.address, 'base-usdcId', BigInt(1))
    }
    const [result] = await recover(pool, folderOf(key))
    assert.equal(result.outcome, 'recovered')
    assert.deepEqual(
      sentHome(pool).map(([currency]) => currency),
      ['base-usdc', 'base']
    )
    assert.equal(result.dust[0].currency, 'base-usdc')
    assert.ok(imported(pool)[0].archived)
  })

  it('says why its view never came', async () => {
    const pool = await poolOf('base')
    const key = keyOf(pool, 'base', 50000)
    pool.fake.next(
      'changeEnabledTokenIds',
      ...Array(500).fill(refuse('TOKEN_NOT_FOUND'))
    )
    assert.deepEqual(await ends(pool, key), ['failed: refused by the engine'])
    assert.match(pool.logs.join(), /answered TOKEN_NOT_FOUND/)
  })

  it('names the place of an error that nobody foresaw', async t => {
    const pool = await poolOf('ripple')
    t.mock.method(pool.spender, 'sendHome', async () => {
      throw new RangeError('a secret')
    })
    const key = keyOf(pool, 'ripple', 50000)
    assert.deepEqual(await ends(pool, key), ['failed: internal error'])
    assert.match(pool.logs.join(), /An unforeseen RangeError at recover\.test/)
    assert.ok(!pool.logs.join().includes('a secret'))
  })

  it('is found among its other formats in the same call', async () => {
    const pool = await poolOf('litecoin')
    const key = keyOf(pool, 'litecoin', 50000)
    const other = {
      ...key,
      name: 'other',
      privateKeys: { ...key.privateKeys, format: 'bip44' }
    }
    assert.deepEqual(await ends(pool, other, key), [
      'failed: the import has another format or coin type',
      'recovered'
    ])
    assert.equal(imported(pool).length, 1)
    assert.ok(imported(pool)[0].archived)
  })

  it('is not archived for a file of another format while it has money', async () => {
    const pool = await poolOf('litecoin')
    const chain = pool.fake.chain('litecoin')
    const key = keyOf(pool, 'litecoin', 50000)
    const other = {
      ...key,
      name: 'other',
      privateKeys: { ...key.privateKeys, format: 'bip44' }
    }
    pool.fake.onCall = route => {
      if (route === 'saveTx') chain.stalled = true
    }
    assert.deepEqual(await ends(pool, key, other), [
      'recovered',
      'failed: the import has another format or coin type'
    ])
    pool.fake.onCall = () => {}
    // The caller deletes the first file, and the chain drops its payment:
    pool.refreshes = true
    chain.drop(chain.txs[0].txid)
    chain.stalled = false
    const [wallet] = imported(pool)
    assert.equal(wallet.archived, false)
    pool.startJobs()
    await pool.clock.pass(4 * DAYS + 70 * MINUTES)
    assert.equal(chain.balance(key.address), BigInt(0))
    assert.equal(wallet.archived, true)
  })

  it('is no replacement for a spend wallet whose creation fails', async () => {
    const pool = await poolOf('ripple')
    const key = keyOf(pool, 'ripple', 50000)
    assert.deepEqual(await ends(pool, key), ['recovered'])
    const [wallet] = imported(pool)
    const chain = pool.chains.get('ripple')
    assert.ok(chain != null)
    pool.addWallet('ripple', 'spend', BigInt(1e6))
    chain.activation = '500000'
    chain.spendWallets = [{ walletId: 'spend', inServiceSince: '2026-01-01' }]
    pool.fake.next('createCurrencyWallet', { how: 'hang' })
    pool.startJobs()
    while (pool.fake.count('createCurrencyWallet') < 2) {
      await pool.clock.pass(10 * SECONDS)
    }
    await pool.clock.pass(100 * SECONDS)
    pool.fake.chain('ripple').add(key.address, null, BigInt(50000))
    assert.deepEqual(await ends(pool, key), ['recovered'])
    await pool.clock.pass(30 * MINUTES)
    const { replacement } = pool.ledger.state.retirements.get('spend') ?? {}
    assert.ok(replacement != null)
    assert.notEqual(replacement.walletId, wallet.id)
    assert.equal(wallet.archived, true)
  })

  it('needs the format that an import has', async () => {
    const pool = await poolOf('litecoin')
    const { running } = pool.fake
    for (const [over, end] of [
      [{ format: 'bip44' }, 'failed'],
      [{ format: undefined }, 'failed'],
      [{ coinType: 0 }, 'failed'],
      [{ coinType: undefined }, 'recovered']
    ] as const) {
      const key = keyOf(pool, 'litecoin', 50000)
      Object.assign(key.privateKeys ?? {}, over)
      const [result] = await recover(pool, folderOf(key))
      assert.equal(result.outcome, end)
      if (end === 'recovered') continue
      assert.equal(result.reason, 'the import has another format or coin type')
      assert.deepEqual(sentHome(pool), [])
    }
    // The upkeep empties the others first, days later:
    assert.equal(entries(pool, 'archived').length, 1)
    assert.equal(pool.fake.running, running + 3)
    pool.startJobs()
    await pool.clock.pass(4 * DAYS + 70 * MINUTES)
    assert.equal(entries(pool, 'archived').length, 4)
    assert.equal(sentHome(pool).length, 4)
    assert.equal(pool.fake.running, running)
  })

  it('needs a seed or a key, and a chain of the pool', async () => {
    const pool = await poolOf('ripple', 'litecoin')
    const good = keyOf(pool, 'ripple', 50000)
    const results = await recover(
      pool,
      folderOf(
        { ...good, name: 'none', privateKeys: { publicKey: 'a public one' } },
        { ...good, name: 'empty', privateKeys: { rippleMnemonic: '' } },
        { ...good, name: 'other', walletType: 'wallet:monero' },
        good
      )
    )
    assert.deepEqual(outcomes(results), [
      'failed: no seed or key to import',
      'failed: no seed or key to import',
      'failed: not a wallet type of the pool',
      'recovered'
    ])
    assert.deepEqual(
      results.map(({ name }) => name),
      ['none', 'empty', 'other', good.name]
    )
  })

  it('is told apart from the same seed on another chain', async () => {
    const pool = await poolOf('ripple', 'stellar')
    const one = keyOf(pool, 'ripple', 50000)
    const address = importedAddress('stellar', one.secret)
    pool.fake.chain('stellar').add(address, null, BigInt(60000))
    const two = {
      name: 'two',
      walletType: 'wallet:stellar',
      privateKeys: { stellarMnemonic: one.secret }
    }
    assert.deepEqual(await ends(pool, one, two), ['recovered', 'recovered'])
    assert.deepEqual(sentHome(pool), [
      ['ripple', '49000'],
      ['stellar', '59000']
    ])
  })

  it('given twice in one folder is worked on once', async () => {
    const pool = await poolOf('ripple')
    const key = keyOf(pool, 'ripple', 50000)
    const results = await recover(
      pool,
      folderOf(key, { ...key, name: 'again' })
    )
    assert.deepEqual(outcomes(results), ['recovered', 'recovered'])
    assert.deepEqual(
      results.map(({ sent }) => sent.length),
      [1, 0]
    )
    assert.equal(imported(pool).length, 1)
  })

  it('is out of the ledger, the log, the answer and the wallet’s name', async () => {
    const pool = await poolOf('litecoin', 'ripple')
    const keys = [
      wifOf(pool, 50000),
      wifOf(pool, 50000),
      keyOf(pool, 'ripple', 50000),
      keyOf(pool, 'litecoin', 50000)
    ]
    for (const { secret } of keys) {
      pool.fake.next('createCurrencyWallet', refuse('BAD_REQUEST', secret))
      pool.fake.next('sweepPrivateKeys', refuse('INTERNAL_ERROR', secret))
    }
    const folder = folderOf(...keys)
    const answers = [await recover(pool, folder), await recover(pool, folder)]
    pool.fake.clearFaults()
    answers.push(await recover(pool, folder))
    assert.deepEqual(outcomes(answers[2]), [
      ...[SENT, SENT],
      ...['recovered', 'recovered']
    ])
    const written =
      readFileSync(join(pool.ledgerDir, '2026-12.jsonl'), 'utf8') +
      pool.logs.join() +
      JSON.stringify(answers) +
      imported(pool)
        .map(({ name }) => name)
        .join()
    assert.ok(pool.logs.length > 0)
    for (const { secret } of keys) assert.ok(!written.includes(secret))
  })
})

describe('a wallet that is not read', () => {
  it('is never empty: not at 99.9%, nor from an old view', async () => {
    const pool = await poolOf('ripple')
    const slow = keyOf(pool, 'ripple', 50000)
    const work = pool.recoveries.recover(folderOf(slow))
    await pool.clock.pass(SECONDS)
    const [wallet] = imported(pool)
    wallet.slowPolls = 1000
    assert.deepEqual(outcomes(await pool.clock.run(work)), [
      'failed: wallets loading'
    ])
    assert.equal(wallet.ratio, 0.999)
    assert.equal(wallet.archived, false)
    wallet.slowPolls = 0
    assert.deepEqual(await ends(pool, slow), ['recovered'])

    // An old zero, and then money, with the nodes down:
    const chain = pool.fake.chain('ripple')
    const key = keyOf(pool, 'ripple', 0)
    assert.deepEqual(await ends(pool, key), ['empty'])
    chain.add(key.address, null, BigInt(50000))
    chain.down = true
    assert.deepEqual(await ends(pool, key), ['failed: wallets loading'])
    for (const { archived, ratio } of imported(pool).slice(-1)) {
      assert.deepEqual([archived, ratio], [false, 0])
    }
    // Also for a wallet that says it is synced when a new reading begins:
    await pool.clock.pass(DAYS)
    imported(pool)[1].ratio = 1
    assert.deepEqual(await ends(pool, key), ['failed: wallets loading'])
    chain.down = false
    assert.deepEqual(await ends(pool, key), ['recovered'])
  })

  it('is not empty by what an earlier call read', async () => {
    for (const pluginId of ['ripple', 'stellar', 'litecoin']) {
      const pool = await poolOf(pluginId)
      const chain = pool.fake.chain(pluginId)
      const key = keyOf(pool, pluginId, 0)
      // The first call ends before the wallet is read, which it is later:
      chain.down = true
      const loading = ['failed: wallets loading']
      assert.deepEqual(await ends(pool, key), loading)
      chain.down = false
      await pool.clock.pass(MINUTES)
      assert.equal(imported(pool)[0].ratio, 1)
      const resyncs = pool.fake.count('resync')
      await pool.clock.pass(DAYS)
      // A day later the nodes are gone again, and money came in:
      chain.down = true
      chain.add(key.address, null, BigInt(50000))
      assert.deepEqual(await ends(pool, key), loading, pluginId)
      assert.equal(pool.fake.count('resync'), resyncs + 1)
      assert.equal(imported(pool)[0].archived, false)
      chain.down = false
      assert.deepEqual(await ends(pool, key), ['recovered'], pluginId)
      assert.equal(chain.balance(key.address), BigInt(0))
    }
  })

  it('is not empty, nor dust, by a view that an earlier call began', async () => {
    for (const [coin, end] of [
      [0, 'empty'],
      [1, 'dust']
    ] as const) {
      const pool = await poolOf('stellar')
      const chain = pool.fake.chain('stellar')
      const key = keyOf(pool, 'stellar', coin)
      const loading = ['failed: wallets loading']
      chain.down = true
      assert.deepEqual(await ends(pool, key), loading)
      chain.down = false
      await pool.clock.pass(2 * MINUTES)
      const [wallet] = imported(pool)
      assert.equal(pool.spender.isCurrent(wallet.id), true)
      const resyncs = pool.fake.count('resync')
      // The wallet does not see the money that comes in, and does not show that:
      wallet.held.add('balance')
      chain.add(key.address, null, BigInt(5e6))
      await pool.clock.pass(40 * MINUTES)
      assert.deepEqual([await ends(pool, key), end], [loading, end])
      assert.equal(wallet.archived, false)
      assert.deepEqual(entries(pool, 'dust'), [])
      assert.equal(pool.fake.count('resync'), resyncs + 1)
      wallet.held.clear()
      assert.deepEqual(await ends(pool, key), ['recovered'])
      assert.equal(chain.balance(key.address), BigInt(0))

      const other = keyOf(pool, 'stellar', coin)
      chain.down = true
      assert.deepEqual(await ends(pool, other), loading)
      chain.down = false
      await pool.clock.pass(2 * MINUTES)
      assert.deepEqual(await ends(pool, other), [end])
    }
  })

  it('that is empty and reads for long is left to the upkeep', async () => {
    const pool = await poolOf('stellar')
    const key = keyOf(pool, 'stellar', 0)
    pool.fake.next('getRawPrivateKey', refuse('NETWORK_ERROR'))
    await ends(pool, key)
    const [wallet] = imported(pool)
    let resyncs = 0
    pool.fake.onCall = route => {
      if (route !== 'resync') return
      resyncs += 1
      // Fifteen minutes, at three polls a minute:
      wallet.slowPolls = 45
    }
    pool.startJobs()
    for (let calls = 1; calls <= 5; ++calls) {
      assert.deepEqual(await ends(pool, key), ['failed: wallets loading'])
      assert.equal(resyncs, calls)
      await pool.clock.pass(30 * MINUTES)
    }
    await pool.clock.pass(4 * DAYS)
    assert.equal(wallet.archived, true)
    assert.equal(resyncs, 6)
    assert.equal(entries(pool, 'archived').length, 1)
  })

  it('that is empty is done with when a call waits as its reading ends', async () => {
    const pool = await poolOf('stellar')
    const key = keyOf(pool, 'stellar', 0)
    pool.fake.next('getRawPrivateKey', refuse('NETWORK_ERROR'))
    await ends(pool, key)
    const [wallet] = imported(pool)
    pool.fake.onCall = route => {
      if (route === 'resync') wallet.slowPolls = 3 * 15
    }
    assert.deepEqual(await ends(pool, key), ['failed: wallets loading'])
    assert.deepEqual(await ends(pool, key), ['empty'])
    assert.equal(pool.fake.count('resync'), 1)
    assert.equal(wallet.archived, true)
  })

  it('is not empty, nor dust, by a view from before a wait in the queue', async () => {
    const pool = await poolOf('litecoin')
    const chain = pool.fake.chain('litecoin')
    const key = keyOf(pool, 'litecoin', 500)
    pool.fake.next('broadcastTx', hang, hang, hang)
    const paid = codeOf(pool.pay('litecoin'))
    const work = ends(pool, key)
    await pool.clock.pass(30 * SECONDS)
    const [wallet] = imported(pool)
    assert.equal(pool.spender.isCurrent(wallet.id), true)
    chain.down = true
    chain.add(key.address, null, BigInt(5e6))
    assert.deepEqual(await work, ['failed: wallets loading'])
    assert.equal(await paid, 'unresolved')
    assert.equal(wallet.archived, false)
    assert.deepEqual(entries(pool, 'dust'), [])
    chain.down = false
    // The caller's payment is found first, which holds the funding wallet:
    await pool.clock.run(pool.spender.reconcile())
    assert.deepEqual(await ends(pool, key), ['recovered'])
    assert.equal(chain.balance(key.address), BigInt(0))
  })

  it('is not empty by a view from before the other keys’ turns', async () => {
    for (const isLast of [true, false]) {
      const pool = await poolOf('ripple', 'stellar')
      const chain = pool.fake.chain('stellar')
      const others = Array.from({ length: 45 }, () =>
        keyOf(pool, 'ripple', 50000)
      )
      const key = keyOf(pool, 'stellar', 0)
      const keys = isLast ? [...others, key] : [key, ...others]
      const work = recover(pool, folderOf(...keys))
      await pool.clock.pass(60 * SECONDS)
      chain.down = true
      chain.add(key.address, null, BigInt(5e6))
      const results = await work
      const { outcome, reason } = results[keys.indexOf(key)]
      assert.deepEqual([outcome, reason], ['failed', 'wallets loading'])
      assert.equal(
        results.filter(result => result.outcome === 'recovered').length,
        45
      )
      const wallet = imported(pool).find(
        ({ pluginId }) => pluginId === 'stellar'
      )
      assert.equal(wallet?.archived, false)
      chain.down = false
      assert.deepEqual(await ends(pool, key), ['recovered'])
    }
  })

  it('is done with as its own reading ends, whatever the others take', async () => {
    const pool = await poolOf('litecoin')
    const folder = folderOf(
      ...Array.from({ length: 10 }, () => keyOf(pool, 'litecoin', 0))
    )
    const ids = (await importAll(pool, folder)).map(({ id }) => id)
    const resyncs = readFor(pool, id => ids.indexOf(id))
    let results: KeyResult[] = []
    const minutes = await pool.clock.minutes(
      recover(pool, folder).then(ended => {
        results = ended
      })
    )
    assert.deepEqual(outcomes(results), Array(10).fill('empty'))
    // The longest one, once in the first wait and once at the end:
    assert.ok(minutes < 20, String(minutes))
    assert.equal(resyncs.size, 10)
    assert.ok(Math.max(...resyncs.values()) <= 2, [...resyncs.values()].join())
    assert.ok(imported(pool).every(({ archived }) => archived))
  })

  it('ends in one call when the archive of many is slow', async () => {
    const pool = await poolOf('litecoin')
    const folder = folderOf(
      ...Array.from({ length: 40 }, () => keyOf(pool, 'litecoin', 500))
    )
    await importAll(pool, folder)
    const resyncs = readFor(pool, () => 0)
    const slow: Fault = { how: 'slow', ms: 5 * SECONDS }
    pool.fake.next('changeWalletStates', ...Array(40).fill(slow))
    const ended = outcomes(await recover(pool, folder))
    assert.deepEqual(ended, Array(40).fill('dust'))
    assert.ok(imported(pool).every(({ archived }) => archived))
    // A round closes eleven or more within its minute:
    assert.ok(Math.max(...resyncs.values()) <= 5, [...resyncs.values()].join())
  })

  it('ends in one call when fifty are read by a slow engine', async () => {
    const pool = await poolOf('stellar')
    const folder = folderOf(
      ...Array.from({ length: 50 }, () => keyOf(pool, 'stellar', 0))
    )
    await importAll(pool, folder)
    pool.fake.callMs = 0.5 * SECONDS
    const ended = outcomes(await recover(pool, folder))
    assert.deepEqual(ended, Array(50).fill('empty'))
    assert.ok(imported(pool).every(({ archived }) => archived))
    pool.fake.callMs = 0
  })

  it('ends in one call when it is read as the thirty minutes end', async () => {
    const pool = await poolOf('ripple')
    pool.fake.chain('ripple').reserve = BigInt(1e6)
    // Which would have each wallet read twice at its start:
    pool.chains.get('ripple')?.assets.delete('xrp-rlusd')
    const folder = folderOf(
      ...Array.from({ length: 50 }, () => keyOf(pool, 'ripple', 1e6))
    )
    const ids = (await importAll(pool, folder)).map(({ id }) => id)
    const resyncs = readFor(pool, id => Math.round((9 * ids.indexOf(id)) / 49))
    let results: KeyResult[] = []
    const minutes = await pool.clock.minutes(
      recover(pool, folder).then(ended => {
        results = ended
      })
    )
    assert.deepEqual(outcomes(results), Array(50).fill('dust'))
    assert.ok(minutes > 30 && minutes <= 50, String(minutes))
    assert.ok(Math.max(...resyncs.values()) <= 2)
  })

  it('is not empty by a reading that ended long before its call did', async () => {
    for (const route of ['createCurrencyWallet', 'resync'] as const) {
      const pool = await poolOf('stellar')
      const chain = pool.fake.chain('stellar')
      const key = keyOf(pool, 'stellar', 0)
      if (route === 'resync') await importAll(pool, folderOf(key))
      const seconds = route === 'resync' ? 58 : 110
      pool.fake.next(route, { how: 'work, then slow', ms: seconds * SECONDS })
      if (route === 'resync') {
        const slow: Fault = { how: 'slow', ms: 10 * SECONDS }
        pool.fake.next('balanceMap', slow, slow)
      }
      const work = ends(pool, key)
      await pool.clock.pass(30 * SECONDS)
      chain.down = true
      await pool.clock.pass(5 * SECONDS)
      chain.add(key.address, null, BigInt(5e6))
      assert.deepEqual(await work, ['failed: wallets loading'], route)
      assert.equal(imported(pool)[0].archived, false, route)
      chain.down = false
      assert.deepEqual(await ends(pool, key), ['recovered'], route)
      assert.equal(chain.balance(key.address), BigInt(0))
    }
  })

  it('is not empty by a view that grew old as the engine answered', async () => {
    const pool = await poolOf('stellar')
    const chain = pool.fake.chain('stellar')
    const key = keyOf(pool, 'stellar', 0)
    const folder = folderOf(key)
    const [wallet] = await importAll(pool, folder)
    const slow: Fault = { how: 'slow', ms: 14 * SECONDS }
    pool.fake.next('wallet', ...Array(500).fill(slow))
    pool.fake.next('balanceMap', ...Array(500).fill(slow))
    const work = recover(pool, folder)
    while (!pool.spender.isCurrent(wallet.id)) await pool.clock.pass(SECONDS)
    await pool.clock.pass(2 * SECONDS)
    chain.down = true
    await pool.clock.pass(50 * SECONDS)
    chain.add(key.address, null, BigInt(5e6))
    assert.deepEqual(outcomes(await work), ['failed: wallets loading'])
    assert.equal(wallet.archived, false)
    pool.fake.clearFaults()
    chain.down = false
    assert.deepEqual(await ends(pool, key), ['recovered'])
    assert.equal(chain.balance(key.address), BigInt(0))
  })

  it('has failed when the engine takes over a minute to show it', async () => {
    const pool = await poolOf('stellar')
    const folder = folderOf(keyOf(pool, 'stellar', 0))
    const [wallet] = await importAll(pool, folder)
    const resyncs = readFor(pool, () => 0)
    const slow: Fault = { how: 'slow', ms: 25 * SECONDS }
    pool.fake.next('wallet', ...Array(500).fill(slow))
    pool.fake.next('balanceMap', ...Array(500).fill(slow))
    const minutes = await pool.clock.minutes(
      recover(pool, folder).then(ended => {
        assert.deepEqual(outcomes(ended), ['failed: wallets loading'])
      })
    )
    assert.ok(minutes < 10, String(minutes))
    assert.equal(resyncs.get(wallet.id), 2)
    assert.equal(wallet.archived, false)
    assert.ok(pool.logs.some(line => line.includes('took over a minute')))
    pool.fake.clearFaults()
    assert.deepEqual(outcomes(await recover(pool, folder)), ['empty'])
  })

  it('holds up no other key when its calls are slow each time', async () => {
    const pool = await poolOf('stellar')
    const folder = folderOf(
      ...Array.from({ length: 10 }, () => keyOf(pool, 'stellar', 0))
    )
    const [slow, ...others] = await importAll(pool, folder)
    const resyncs = readFor(pool, () => 0)
    const count = pool.fake.onCall
    let resyncedAt: number | undefined
    let lookedAt: number | undefined
    pool.fake.onCall = route => {
      count(route)
      const now = pool.clock.now().getTime()
      if (route === 'resync') resyncedAt ??= now
      if (route === 'currencyWallets' && resyncedAt != null) lookedAt ??= now
      const { query, body } = pool.fake.calls[pool.fake.calls.length - 1]
      if ((query.walletId ?? body?.walletId) !== slow.id) return
      if (route === 'wallet' || route === 'resync') {
        const seconds = route === 'wallet' ? 3 : 58
        pool.fake.next(route, {
          how: 'work, then slow',
          ms: seconds * SECONDS
        })
      }
    }
    assert.deepEqual(outcomes(await recover(pool, folder)), [
      'failed: wallets loading',
      ...Array(9).fill('empty')
    ])
    assert.equal(slow.archived, false)
    assert.ok(others.every(({ archived }) => archived))
    // Their minute has begun, so the first look at them comes soon:
    const waited = Number(lookedAt) - Number(resyncedAt)
    assert.ok(waited <= 10 * SECONDS, String(waited))
    // One resync is under way at a time, however long it takes:
    assert.ok((resyncs.get(slow.id) ?? 0) <= 3, String(resyncs.get(slow.id)))
  })

  it('is not waited for again when its last reading is late', async () => {
    const pool = await poolOf('stellar', 'ripple', 'litecoin')
    const keys = [keyOf(pool, 'stellar', 0), keyOf(pool, 'ripple', 0)]
    const [slow] = await importAll(pool, folderOf(...keys))
    // The sweep makes both views too old, and then one is read for an hour:
    pool.fake.next('sweepPrivateKeys', { how: 'slow', ms: 100 * SECONDS })
    readFor(pool, id =>
      pool.fake.count('sweepPrivateKeys') > 0 && id === slow.id ? 60 : 0
    )
    let ended: string[] = []
    const minutes = await pool.clock.minutes(
      ends(pool, ...keys, wifOf(pool, 50000)).then(all => {
        ended = all
      })
    )
    assert.deepEqual(ended, ['failed: wallets loading', 'empty', SENT])
    assert.ok(minutes > 10 && minutes < 15, String(minutes))
    const line = `A recovery on stellar failed for wallet ${slow.id}: `
    const [why, ...more] = pool.logs.filter(
      log => log.startsWith(line) && !log.includes('It failed')
    )
    assert.match(why, /did not read the chain in time/)
    assert.deepEqual(more, [])
  })

  it('holds up no other key when its nodes are behind again', async () => {
    const pool = await poolOf('ripple', 'stellar')
    const chain = pool.fake.chain('stellar')
    const slow = [1, 2, 3, 4, 5].map(() => keyOf(pool, 'stellar', 50000))
    chain.down = true
    await ends(pool, ...slow)
    chain.down = false
    await pool.clock.pass(2 * MINUTES)
    for (const wallet of imported(pool)) {
      assert.equal(pool.spender.isCurrent(wallet.id), true)
      wallet.slowPolls = 1000
      wallet.ratio = 0.999
    }
    const added = keyOf(pool, 'ripple', 50000)
    let ended: string[] = []
    const minutes = await pool.clock.minutes(
      ends(pool, ...slow, added).then(all => {
        ended = all
      })
    )
    assert.deepEqual(ended, [
      ...Array(5).fill('failed: wallets loading'),
      'recovered'
    ])
    assert.ok(minutes < 12, String(minutes))
  })

  it('of another type that never loads holds up no key', async () => {
    const pool = await poolOf('litecoin', 'stellar')
    pool.addWallet('litecoin', 'broken', BigInt(0)).loaded = false
    const key = keyOf(pool, 'stellar', 50000)
    assert.deepEqual(await ends(pool, key), ['recovered'])
  })

  it('is read again after its tokens change, whatever that call answers', async () => {
    for (const fault of [
      { ...broadcastFailed('work, then fail'), code: 'NETWORK_ERROR' },
      { how: 'slow', ms: 29 * SECONDS },
      { how: 'slow', ms: 31 * SECONDS },
      { how: 'slow', ms: 33 * SECONDS }
    ] as Fault[]) {
      const pool = await poolOf('base')
      const key = keyOf(pool, 'base', 0, { odd: 700000 })
      pool.fake.next('changeEnabledTokenIds', fault, fault)
      assert.deepEqual(await ends(pool, key), ['recovered'])
      assert.deepEqual(sentHome(pool)[0], ['base/odd', '700000'])
      assert.deepEqual(pool.fake.chain('base').tokensOf(key.address), [])
    }
  })

  it('is read again when the engine starts again meanwhile', async () => {
    const pool = await poolOf('ripple', 'stellar')
    const first = keyOf(pool, 'ripple', 50000)
    const second = keyOf(pool, 'stellar', 50000)
    const third = keyOf(pool, 'stellar', 50000)
    let isDone = false
    pool.fake.onCall = route => {
      // While the first one waits for a block, and the others for their turn:
      if (route !== 'balanceMap' || isDone) return
      isDone = true
      pool.clock.after(SECONDS, () => {
        pool.fake.restart()
        for (const wallet of imported(pool)) wallet.balances = new Map()
      })
    }
    assert.deepEqual(await ends(pool, first, second, third), [
      'failed: wallets loading',
      'recovered',
      'recovered'
    ])
    assert.deepEqual(await ends(pool, first), ['recovered'])
  })

  it('is not empty when its view is lost as its balances are read', async () => {
    const losses: Array<(pool: Pool, wallet: FakeWallet) => void> = [
      pool => {
        pool.fake.restart()
      },
      // One that is synced again by then:
      (pool, wallet) => {
        pool.fake.restart()
        wallet.ratio = 1
      },
      // A resync by hand:
      (pool, wallet) => {
        wallet.ratio = 0
      }
    ]
    for (const lose of losses) {
      const pool = await poolOf('ripple')
      const key = keyOf(pool, 'ripple', 50000)
      let isLost = false
      pool.fake.onCall = route => {
        if (route !== 'balanceMap' || isLost) return
        isLost = true
        const [wallet] = imported(pool)
        lose(pool, wallet)
        wallet.balances = new Map()
      }
      assert.deepEqual(await ends(pool, key), ['failed: wallets loading'])
      assert.deepEqual(entries(pool, 'archived'), [])
      assert.deepEqual(await ends(pool, key), ['recovered'])
    }
  })

  it('has no dust once the engine that said so is gone', async () => {
    const pool = await poolOf('ripple')
    const key = keyOf(pool, 'ripple', 50000)
    let isGone = false
    pool.fake.onCall = route => {
      if (route !== 'getMaxSpendable' || isGone) return
      isGone = true
      pool.fake.restart()
      for (const wallet of imported(pool)) wallet.balances = new Map()
    }
    assert.deepEqual(await ends(pool, key), ['failed: wallets loading'])
    assert.deepEqual(entries(pool, 'dust'), [])
    assert.deepEqual(await ends(pool, key), ['recovered'])
  })

  it('has no old error once it was read', async () => {
    const pool = await poolOf('ripple', 'stellar')
    const key = keyOf(pool, 'ripple', 50000)
    const other = keyOf(pool, 'stellar', 50000)
    const work = pool.recoveries.recover(folderOf(key, other))
    await pool.clock.pass(SECONDS)
    imported(pool)[1].slowPolls = 1000
    await pool.clock.pass(4 * SECONDS)
    pool.fake.pollAll()
    pool.fake.next('currencyWallets', refuse('NETWORK_ERROR'))
    await pool.clock.pass(85 * SECONDS)
    pool.fake.restart()
    assert.deepEqual(outcomes(await pool.clock.run(work)), [
      'failed: wallets loading',
      'failed: wallets loading'
    ])
  })

  it('signs nothing on XRP until its height is read', async () => {
    const pool = await poolOf('ripple')
    const key = keyOf(pool, 'ripple', 50000)
    const work = pool.recoveries.recover(folderOf(key))
    await pool.clock.pass(SECONDS)
    const [wallet] = imported(pool)
    wallet.held.add('height')
    assert.deepEqual(outcomes(await pool.clock.run(work)), [
      'failed: wallets loading'
    ])
    assert.equal(wallet.ratio, 1)
    assert.equal(pool.fake.count('signTx'), 0)
    wallet.held.clear()
    assert.deepEqual(await ends(pool, key), ['recovered'])
  })

  it('has one wait and one look with all the others', async () => {
    const pool = await poolOf('ripple', 'stellar')
    const keys = [1, 2, 3, 4, 5, 6].map(i =>
      keyOf(pool, i % 2 === 0 ? 'ripple' : 'stellar', 0)
    )
    const minutes = await pool.clock.minutes(ends(pool, ...keys))
    assert.ok(minutes < 1)

    let looks = 0
    pool.fake.onCall = route => {
      if (route === 'currencyWallets') looks += 1
    }
    const work = pool.recoveries.recover(folderOf(...keys))
    await pool.clock.pass(SECONDS)
    // Each is synced a minute after the one before it:
    for (const [i, wallet] of imported(pool).entries()) {
      wallet.slowPolls = 3 * (i + 1)
    }
    let results: KeyResult[] = []
    const took = await pool.clock.minutes(
      work.then(done => {
        results = done
      })
    )
    assert.deepEqual(outcomes(results), Array(6).fill('empty'))
    assert.ok(took > 5 && took < 8, String(took))
    // One each five seconds, however many wallets there are:
    assert.ok(looks > 60 && looks < 100, String(looks))
  })

  it('has ten minutes, and holds up the others no longer', async () => {
    const pool = await poolOf('ripple', 'stellar')
    pool.fake.chain('stellar').down = true
    const keys = [
      keyOf(pool, 'stellar', 50000),
      keyOf(pool, 'ripple', 50000),
      keyOf(pool, 'stellar', 50000)
    ]
    const work = recover(pool, folderOf(...keys))
    let looks = 0
    pool.fake.onCall = route => {
      if (route === 'currencyWallets') looks += 1
    }
    assert.deepEqual(outcomes(await work), [
      'failed: wallets loading',
      'recovered',
      'failed: wallets loading'
    ])
    // One each five seconds, also after those ten minutes:
    assert.ok(looks <= 140, String(looks))
    pool.fake.chain('stellar').down = false
    assert.deepEqual(await ends(pool, ...keys), [
      'recovered',
      'empty',
      'recovered'
    ])
  })
})

describe('a token', () => {
  it('with no fee coin is given some first, once', async () => {
    const pool = await poolOf('base')
    const key = keyOf(pool, 'base', 0, { 'base-usdcId': 700 })
    const [result] = await recover(pool, folderOf(key))
    assert.equal(result.outcome, 'recovered')
    const [topUp] = topUps(pool)
    assert.deepEqual(
      [topUp.nativeAmount, topUp.address, topUp.run],
      [TOP_UP, key.address, RUN]
    )
    assert.match(topUp.key, /:base-usdcId$/)
    // What is left of the coin comes back too:
    assert.deepEqual(sentHome(pool), [
      ['base-usdc', '700'],
      ['base', String(Number(TOP_UP) - 2400)]
    ])

    // The same key and token once more: it had its one top-up.
    const chain = pool.fake.chain('base')
    chain.add(key.address, 'base-usdcId', BigInt(5))
    setTopUp(pool, 'base', '99999')
    assert.deepEqual(await ends(pool, key), ['failed: blocked: pool funds'])
    assert.equal(topUps(pool).length, 1)
    const [wallet] = imported(pool)
    assert.ok(!wallet.archived)
    assert.ok(
      pool.logs.some(
        line => line.includes(wallet.id) && line.includes('with fund')
      )
    )
    // A person sends it the coin:
    await pool.clock.run(pool.pay('base', { address: key.address }))
    assert.deepEqual(await ends(pool, key), ['recovered'])
  })

  it('and then its coin go by balances that show each payment', async () => {
    for (const plugin of ['ripple', 'solana', 'algorand', 'base']) {
      const pool = await poolOf(plugin)
      const tokenId = `${TOKENS[plugin]}Id`
      const key = keyOf(pool, plugin, 0, { [tokenId]: 700 })
      const work = pool.recoveries.recover(folderOf(key))
      // The balance is read again only a while after each payment:
      let holding = 0
      pool.fake.onCall = route => {
        const [wallet] = imported(pool)
        if (route !== 'saveTx' || wallet == null) return
        holding += 1
        wallet.held.add('balance')
        pool.clock.after(70 * SECONDS, () => {
          wallet.held.clear()
        })
      }
      assert.deepEqual(outcomes(await pool.clock.run(work)), ['recovered'])
      assert.equal(holding, 3, plugin)
      assert.equal(sentHome(pool).length, 2)
      assert.equal(topUps(pool).length, 1)
      assert.equal(pool.ledger.state.open.size, 0)
      assert.equal(pool.fake.chain(plugin).balance(key.address), BigInt(0))
      assert.ok(imported(pool)[0].archived)
    }
  })

  it('has its top-up refused at the caps, and not its coin', async () => {
    const pool = await poolOf('base')
    pool.ledger.append({
      kind: 'record',
      what: 'send',
      chain: 'base',
      pluginId: 'base',
      currency: 'base',
      tokenId: null,
      nativeAmount: '1',
      feeNative: '1',
      feeMicros: dayCap(DAY),
      spreadMicros: 0,
      received: null,
      run: null,
      txid: 'past'
    })
    const poor = keyOf(pool, 'base', 0, { 'base-usdcId': 700 })
    const rich = keyOf(pool, 'base', 9000, { 'base-usdcId': 700 })
    assert.deepEqual(await ends(pool, poor, rich), [
      'failed: blocked: pool budget',
      'recovered'
    ])
    assert.deepEqual(topUps(pool), [])
    // Tomorrow it goes on:
    await pool.clock.pass(DAYS)
    assert.deepEqual(await ends(pool, poor), ['recovered'])
  })

  it('needs the settings to say how much coin it is given', async () => {
    const pool = await poolOf('base')
    setTopUp(pool, 'base')
    const key = keyOf(pool, 'base', 0, { 'base-usdcId': 700 })
    assert.deepEqual(await ends(pool, key), ['failed: blocked: pool funds'])
  })

  it('is topped up once, also over a crash and before it shows', async () => {
    const pool = await poolOf('base')
    const key = keyOf(pool, 'base', 0, { 'base-usdcId': 700 })
    const folder = folderOf(key)
    const work = pool.recoveries.recover(folder)
    work.catch(() => {})
    while (pool.fake.count('saveTx') === 0) await pool.clock.pass(SECONDS)
    await pool.clock.idle()
    assert.equal(topUps(pool).length, 1)
    // The process ends here, and the chain makes no block for a while:
    const chain = pool.fake.chain('base')
    chain.stalled = true
    pool.stopping.begin()
    await pool.clock.idle()
    pool.restartService()
    assert.deepEqual(outcomes(await recover(pool, folder)), [
      'failed: wallets loading'
    ])
    chain.stalled = false
    assert.deepEqual(outcomes(await recover(pool, folder)), ['recovered'])
    assert.equal(topUps(pool).length, 1)
    assert.equal(imported(pool).length, 1)
  })

  it('that the pool has no name for comes home too', async () => {
    const pool = await poolOf('base', 'stellar')
    // It is known only once a synced wallet shows it, and has no balance yet:
    const none = keyOf(pool, 'stellar', 0, { rare: 6 })
    const both = keyOf(pool, 'base', 9000, { odd: 5, 'base-usdcId': 7 })
    const results = await recover(pool, folderOf(none, both))
    assert.deepEqual(outcomes(results), ['recovered', 'recovered'])
    assert.deepEqual(sentHome(pool)[0], ['stellar/rare', '6'])
    assert.deepEqual(
      new Set(sentHome(pool).slice(2, 4)),
      new Set([
        ['base-usdc', '7'],
        ['base/odd', '5']
      ])
    )
  })

  it('that leaves a rest has it told when the wallet stays', async () => {
    const pool = await poolOf('base')
    const chain = pool.fake.chain('base')
    const key = keyOf(pool, 'base', 1e6, { 'base-usdcId': 1e6 })
    let saved = 0
    pool.fake.onCall = route => {
      if (route !== 'saveTx') return
      if (++saved === 1) chain.add(key.address, 'base-usdcId', BigInt(1))
      // No block takes the coin's payment:
      else chain.stalled = true
    }
    const [result] = await recover(pool, folderOf(key))
    assert.equal(result.outcome, 'recovered')
    assert.equal(result.sent.length, 2)
    const dust = [{ currency: 'base-usdc', nativeAmount: '1' }]
    assert.deepEqual(result.dust, dust)
    assert.equal(entries(pool, 'dust').length, 1)
    assert.equal(imported(pool)[0].archived, false)
  })

  it('that arrives behind the last payment is sent, or fails the key', async () => {
    for (const canPay of [true, false]) {
      const pool = await poolOf('base')
      if (!canPay) setTopUp(pool, 'base')
      const key = keyOf(pool, 'base', 9000)
      let isLate = false
      pool.fake.onCall = route => {
        if (route !== 'saveTx' || isLate) return
        isLate = true
        pool.fake.chain('base').add(key.address, 'base-usdcId', BigInt(4))
      }
      const [result] = await recover(pool, folderOf(key))
      assert.equal(result.outcome, canPay ? 'recovered' : 'failed')
      assert.equal(sentHome(pool).length, canPay ? 3 : 1)
      if (!canPay) assert.ok(!imported(pool)[0].archived)
    }
  })

  it('and its coin have the right nonces on Base, read late', async () => {
    for (const hasSpent of [false, true]) {
      const pool = await poolOf('base')
      const chain = pool.fake.chain('base')
      const key = keyOf(pool, 'base', 99000, { 'base-usdcId': 700 })
      if (hasSpent) {
        for (let i = 0; i < 3; ++i) {
          chain.pay({ from: key.address, to: 'shop', amount: BigInt(1) })
        }
        chain.mine()
      }
      const work = pool.recoveries.recover(folderOf(key))
      const holdNumber = (): void => {
        const [wallet] = imported(pool)
        wallet.held.add('number')
        pool.clock.after(90 * SECONDS, () => {
          wallet.held.clear()
        })
      }
      pool.fake.onCall = route => {
        if (route === 'resync') pool.clock.after(0, holdNumber)
      }
      assert.deepEqual(outcomes(await pool.clock.run(work)), ['recovered'])
      const first = hasSpent ? 3 : 0
      assert.deepEqual(
        chain.txs
          .filter(({ from, to }) => from === key.address && to !== 'shop')
          .map(({ number }) => Number(number)),
        [first, first + 1]
      )
      assert.equal(pool.ledger.state.open.size, 0)
    }
  })
})

describe('the archive', () => {
  it('comes only after the money is seen to have left', async () => {
    const pool = await poolOf('ripple')
    const chain = pool.fake.chain('ripple')
    const key = keyOf(pool, 'ripple', 50000)
    pool.fake.onCall = route => {
      if (route === 'saveTx') chain.stalled = true
      if (route !== 'changeWalletStates') return
      assert.equal(chain.balance(key.address), BigInt(0))
      assert.ok(chain.txs.every(({ height }) => height > 0))
    }
    // It was sent, so the key is done with. Its wallet waits for a block:
    assert.deepEqual(await ends(pool, key), ['recovered'])
    const [wallet] = imported(pool)
    assert.equal(wallet.archived, false)
    assert.deepEqual(entries(pool, 'archived'), [])
    chain.stalled = false
    pool.startJobs()
    await pool.clock.pass(4 * DAYS + 5 * MINUTES)
    assert.equal(wallet.archived, true)
  })

  it('takes no wallet that still holds something to send', async () => {
    const pool = await poolOf('litecoin', 'base')
    const chain = pool.fake.chain('litecoin')
    const key = keyOf(pool, 'litecoin', 50000)
    pool.fake.onCall = route => {
      if (route === 'saveTx') chain.stalled = true
    }
    assert.deepEqual(await ends(pool, key), ['recovered'])
    pool.fake.onCall = () => {}
    const [wallet] = imported(pool)
    assert.equal(wallet.archived, false)
    const [{ txid }] = chain.txs
    // The chain drops the payment that the key was answered with:
    pool.refreshes = true
    chain.drop(txid)
    chain.stalled = false
    // And one gets a token that the settings do not name, days later:
    const other = keyOf(pool, 'base', 0)
    assert.deepEqual(await ends(pool, other), ['empty'])
    const second = imported(pool)[1]
    pool.fake.next('changeWalletStates', refuse('NETWORK_ERROR'))
    const late = keyOf(pool, 'base', 0)
    assert.deepEqual(await ends(pool, late), ['empty'])
    const third = imported(pool)[2]
    assert.deepEqual([second.archived, third.archived], [true, false])
    pool.fake.chain('base').add(late.address, 'odd', BigInt(7))

    pool.startJobs()
    await pool.clock.pass(4 * DAYS + 11 * MINUTES)
    assert.equal(chain.balance(key.address), BigInt(0))

    // With the same coins it is the same payment, with no other fee:
    assert.deepEqual(
      chain.txs.map(tx => tx.txid),
      [txid]
    )
    assert.deepEqual([wallet.archived, third.archived], [true, true])
    const byUpkeep = entries(pool, 'intent').filter(({ run }) => run == null)
    assert.deepEqual(
      new Set(
        byUpkeep.map(({ purpose, currency }) => [purpose, currency].join())
      ),
      new Set(['feeCoinTopUp,base', 'recovery,base/odd', 'recovery,base'])
    )
    assert.equal(pool.ledger.state.open.size, 0)
  })

  it('takes none that something comes in to as it is tested', async () => {
    const arrivals: Array<[string, (pool: Pool, address: string) => void]> = [
      // A payment that waits behind a slow one, which no entry shows yet:
      [
        'solana',
        (pool, address) => {
          pool.fake.next('broadcastTx', { how: 'slow', ms: 40 * SECONDS })
          pool.pay('solana').catch(() => {})
          pool.pay('solana', { address }).catch(() => {})
        }
      ],
      [
        'base',
        (pool, address) => {
          pool.fake.chain('base').add(address, 'base-usdcId', BigInt(700000))
          pool.fake.pollAll()
        }
      ]
    ]
    for (const [pluginId, arrive] of arrivals) {
      const pool = await poolOf(pluginId)
      const key = keyOf(pool, pluginId, 0)
      let readings = 0
      pool.fake.onCall = route => {
        if (route !== 'balanceMap') return
        readings += 1
        if (readings === 2) arrive(pool, key.address)
      }
      const loading = ['failed: wallets loading']
      assert.deepEqual(await ends(pool, key), loading, pluginId)
      assert.equal(imported(pool)[0].archived, false, pluginId)
      pool.fake.onCall = () => {}
      await pool.clock.pass(2 * MINUTES)
      assert.deepEqual(await ends(pool, key), ['recovered'], pluginId)
    }
  })

  it('takes none that something came in to after its key was emptied', async () => {
    const pool = await poolOf('ripple')
    const chain = pool.fake.chain('ripple')
    chain.reserve = BigInt(1e6)
    const keys = [1, 2, 3].map(() => keyOf(pool, 'ripple', 50e6))
    const [{ address }] = keys
    // The first one has had its second look, and the others have not:
    pool.clock.after(170 * SECONDS, () => {
      chain.add(address, null, BigInt(5e6))
    })
    const results = await recover(pool, folderOf(...keys))
    assert.deepEqual(outcomes(results), [
      'failed: wallets loading',
      'recovered',
      'recovered'
    ])
    // What it sent before is told all the same:
    assert.deepEqual(
      results.map(({ sent }) => sent.map(paid => paid.nativeAmount)),
      Array(3).fill(['49000000'])
    )
    assert.deepEqual(
      imported(pool).map(({ archived }) => archived),
      [false, true, true]
    )
    assert.deepEqual(await ends(pool, keys[0]), ['recovered'])
    assert.equal(chain.balance(address), BigInt(1e6 - 1000))
  })

  it('that comes too late leaves a key recovered', async () => {
    const pool = await poolOf('ripple')
    const chain = pool.fake.chain('ripple')
    chain.reserve = BigInt(5000)
    let maximums = 0
    pool.fake.onCall = route => {
      if (route !== 'getMaxSpendable' || ++maximums !== 2) return
      // The last look takes over a minute, and the nodes go away:
      chain.down = true
      pool.fake.next('getMaxSpendable', { how: 'slow', ms: 59 * SECONDS })
      pool.fake.next('wallet', { how: 'slow', ms: 29 * SECONDS })
    }
    const key = keyOf(pool, 'ripple', 50000)
    const [result] = await recover(pool, folderOf(key))
    assert.deepEqual([result.outcome, result.sent.length], ['recovered', 1])
    const [wallet] = imported(pool)
    assert.equal(wallet.archived, false)
    assert.deepEqual(entries(pool, 'archived'), [])
    const line = `Wallet ${wallet.id} is not archived: `
    assert.ok(pool.logs.some(log => log.startsWith(line)))
  })

  it('keeps one that shows nothing, and whose payment is in no block', async () => {
    const pool = await poolOf('cardano')
    const chain = pool.fake.chain('cardano')
    const key = keyOf(pool, 'cardano', 5000000)
    pool.fake.onCall = route => {
      if (route === 'saveTx') chain.stalled = true
    }
    assert.deepEqual(await ends(pool, key), ['recovered'])
    pool.fake.onCall = () => {}
    chain.drop(chain.txs[0].txid)
    chain.stalled = false
    const [wallet] = imported(pool)
    const [{ id }] = entries(pool, 'intent')
    pool.startJobs()
    await pool.clock.pass(4 * DAYS + 11 * MINUTES)
    assert.equal(wallet.archived, false)
    assert.ok(pool.logs.some(line => line.includes(`dropped ${id}`)))
    // Once the engine starts again, its plugin sees the coins:
    pool.fake.restart()
    await pool.clock.pass(130 * MINUTES)
    assert.equal(wallet.archived, true)
    assert.equal(chain.balance(key.address), BigInt(0))
  })

  it('keeps one whose dropped payment only a person can void', async () => {
    const pool = await poolOf('ripple')
    const chain = pool.fake.chain('ripple')
    const key = keyOf(pool, 'ripple', 50000)
    pool.fake.onCall = route => {
      if (route === 'saveTx') chain.stalled = true
    }
    assert.deepEqual(await ends(pool, key), ['recovered'])
    pool.fake.onCall = () => {}
    chain.drop(chain.txs[0].txid)
    chain.stalled = false
    const [wallet] = imported(pool)
    const [{ id }] = entries(pool, 'intent')
    pool.startJobs()
    await pool.clock.pass(4 * DAYS + 11 * MINUTES)
    assert.equal(wallet.archived, false)
    for (const named of [wallet.id, id]) {
      assert.ok(pool.logs.slice(1).some(line => line.includes(named)))
    }
    // As `settle --not-sent` does:
    pool.ledger.append({ kind: 'void', intent: id, reason: 'settled' })
    await pool.clock.pass(130 * MINUTES)
    assert.equal(wallet.archived, true)
    assert.equal(chain.balance(key.address), BigInt(0))
  })

  it('keeps a wallet that it cannot empty, and names it each hour', async () => {
    const pool = await poolOf('base')
    setTopUp(pool, 'base')
    const key = keyOf(pool, 'base', 0, { 'base-usdcId': 700 })
    assert.deepEqual(await ends(pool, key), ['failed: blocked: pool funds'])
    const [wallet] = imported(pool)
    pool.startJobs()
    await pool.clock.pass(4 * DAYS - 30 * MINUTES)
    const before = pool.logs.length
    await pool.clock.pass(5 * 60 * MINUTES)
    const lines = pool.logs.slice(before)
    assert.ok(lines.length >= 4 && lines.length <= 5, String(lines.length))
    assert.ok(lines.every(line => line.includes(wallet.id)))
    assert.equal(wallet.archived, false)

    setTopUp(pool, 'base', TOP_UP)
    await pool.clock.pass(130 * MINUTES)
    assert.equal(wallet.archived, true)
    assert.equal(sentHome(pool).length, 2)
  })

  it('keeps one on a chain that the settings no longer have', async () => {
    const pool = await poolOf('ripple', 'base')
    pool.fake.next('changeWalletStates', refuse('NETWORK_ERROR'))
    assert.deepEqual(await ends(pool, keyOf(pool, 'ripple', 0)), ['empty'])
    pool.chains.delete('ripple')
    pool.startJobs()
    await pool.clock.pass(4 * DAYS + 11 * MINUTES)
    assert.equal(imported(pool)[0].archived, false)
    assert.ok(pool.logs.some(line => line.includes('have no ripple')))
  })

  it('does not take a wallet whose payment is open', async () => {
    for (const fault of [[{ how: 'hang' }], [lost, lost, lost]] as Fault[][]) {
      const pool = await poolOf('ripple')
      const key = keyOf(pool, 'ripple', 50000)
      const work = pool.recoveries.recover(folderOf(key))
      await pool.clock.pass(SECONDS)
      const [wallet] = imported(pool)
      let route: FakeRoute = 'broadcastTx'
      if (fault.length === 1) route = 'saveTx'
      pool.fake.onCall = called => {
        if (called === 'signTx') wallet.held.add('balance')
      }
      pool.fake.next(route, ...fault)
      const [result] = await pool.clock.run(work)
      assert.equal(result.outcome, 'failed')
      const reason = fault.length === 1 ? 'wallet on hold' : 'unresolved'
      assert.equal(result.reason, reason)

      const wakes = pool.fake.count('changeWalletStates')
      assert.deepEqual(await ends(pool, key), ['failed: wallet on hold'])
      assert.equal(pool.fake.count('changeWalletStates'), wakes)

      // Not even after four days, until the payment is closed:
      wallet.held.add('balance')
      pool.startJobs()
      await pool.clock.pass(5 * DAYS)
      assert.equal(wallet.archived, false)
      wallet.held.clear()
      await pool.clock.pass(11 * MINUTES)
      assert.equal(pool.ledger.state.open.size, 0)
      assert.equal(wallet.archived, true)
    }
  })

  it('takes a failed key’s wallet once it is read, after four days', async () => {
    const pool = await poolOf('ripple', 'stellar')
    const { running } = pool.fake
    pool.startJobs()
    pool.fake.chain('stellar').down = true
    pool.fake.chain('ripple').down = true
    const keys = [keyOf(pool, 'stellar', 50000), keyOf(pool, 'ripple', 50000)]
    const loading = 'failed: wallets loading'
    assert.deepEqual(await ends(pool, ...keys), [loading, loading])
    assert.equal(pool.fake.running, running + 2)
    const since = Date.parse(entries(pool, 'imported')[0].at)
    const passed = pool.clock.now().getTime() - since
    await pool.clock.pass(4 * DAYS - passed - SECONDS)
    assert.equal(pool.fake.running, running + 2)
    // What it holds is not known while the nodes are down:
    await pool.clock.pass(20 * MINUTES)
    assert.equal(pool.fake.running, running + 2)

    for (const chain of pool.fake.chains.values()) chain.down = false
    await pool.clock.pass(65 * MINUTES)
    assert.equal(pool.fake.running, running)
    assert.equal(sentHome(pool).length, 2)
    // A later call has the same wallets back:
    assert.deepEqual(await ends(pool, ...keys), ['empty', 'empty'])
    assert.equal(imported(pool).length, 2)
    assert.equal(pool.fake.running, running)
    assert.equal(pool.fake.count('createCurrencyWallet'), 2)
  })

  it('is made as soon as a wallet is read, whatever holds up the others', async () => {
    const pool = await poolOf('ripple', 'stellar')
    const chain = pool.fake.chain('stellar')
    pool.fake.chain('ripple').down = true
    chain.down = true
    const xrp = keyOf(pool, 'ripple', 50000)
    const empty = keyOf(pool, 'stellar', 0)
    const slow = keyOf(pool, 'stellar', 50000)
    await ends(pool, xrp, empty, slow)
    // Its four days are over some minutes after the others':
    await ends(pool, keyOf(pool, 'ripple', 50000))
    pool.fake.chain('ripple').down = false
    chain.down = false
    const [xrpWallet, emptyWallet, slowWallet, laterWallet] = imported(pool)
    const resyncs: number[] = []
    pool.fake.onCall = route => {
      if (route !== 'resync') return
      const { body } = pool.fake.calls[pool.fake.calls.length - 1]
      if (body.walletId !== slowWallet.id) return
      resyncs.push(pool.clock.now().getTime())
      slowWallet.slowPolls = 1000
    }
    const isArchived = (): boolean[] =>
      [xrpWallet, emptyWallet, laterWallet, slowWallet].map(
        ({ archived }) => archived
      )
    const [{ at: importedAt }] = entries(pool, 'imported')
    const passed = pool.clock.now().getTime() - Date.parse(importedAt)
    await pool.clock.pass(4 * DAYS - passed + SECONDS)
    pool.startJobs()
    await pool.clock.pass(4 * MINUTES)
    assert.deepEqual(isArchived(), [true, true, false, false])
    assert.deepEqual(await ends(pool, xrp, slow), ['empty', 'failed: busy'])
    await pool.clock.pass(20 * MINUTES)
    assert.equal(resyncs.length, 1)
    assert.deepEqual(isArchived(), [true, true, true, false])

    // The hour until its next turn begins at the end of this one:
    await pool.clock.pass(5 * 60 * MINUTES)
    assert.ok(resyncs.length > 1)
    for (const [i, at] of resyncs.slice(1).entries()) {
      assert.ok(at - resyncs[i] >= 105 * MINUTES)
    }
  })

  /** Keys that the upkeep has to finish, all due now, by chain and coin. */
  const dueOn = async (
    ...held: Array<[pluginId: string, coins: number[]]>
  ): Promise<{ pool: Pool; wallets: FakeWallet[]; addresses: string[] }> => {
    const pool = await poolOf(...held.map(([pluginId]) => pluginId))
    const setDown = (down: boolean): void => {
      for (const chain of pool.fake.chains.values()) chain.down = down
    }
    setDown(true)
    const keys = held.flatMap(([pluginId, coins]) =>
      coins.map(coin => keyOf(pool, pluginId, coin))
    )
    await ends(pool, ...keys)
    setDown(false)
    await pool.clock.pass(4 * DAYS)
    const addresses = keys.map(({ address }) => address)
    return { pool, wallets: imported(pool), addresses }
  }
  const many = (count: number): number[] =>
    Array.from({ length: count }, () => 50000)

  it('is made in one pass for many wallets, and holds up no payment', async () => {
    const { pool, wallets } = await dueOn(['ripple', many(20)])
    assert.equal(wallets.length, 20)
    pool.startJobs()
    await pool.clock.pass(MINUTES)
    // It waits for one turn at most, and then has its own:
    const minutes = await pool.clock.minutes(pool.pay('ripple'))
    assert.ok(minutes <= 1, String(minutes))
    assert.ok(wallets.some(({ archived }) => !archived))
    await pool.clock.pass(30 * MINUTES)
    assert.ok(wallets.every(({ archived }) => archived))
    assert.equal(sentHome(pool).length, 20)
  })

  it('waits on one chain for no send on another', async () => {
    const { pool, wallets } = await dueOn(
      ['ripple', many(20)],
      ['stellar', many(3)]
    )
    pool.startJobs()
    await pool.clock.pass(3 * MINUTES)
    const left = (pluginId: string): number =>
      wallets.filter(wallet => wallet.pluginId === pluginId && !wallet.archived)
        .length
    assert.equal(left('stellar'), 0)
    assert.ok(left('ripple') > 10, String(left('ripple')))
  })

  it('has no call wait for the upkeep’s sends', async () => {
    const { pool, wallets } = await dueOn(['ripple', many(20)])
    const key = keyOf(pool, 'ripple', 50000)
    pool.startJobs()
    await pool.clock.pass(MINUTES)
    const work = ends(pool, key)
    const minutes = await pool.clock.minutes(work)
    assert.deepEqual(await work, ['recovered'])
    assert.ok(minutes <= 3, String(minutes))
    assert.ok(wallets.some(({ archived }) => !archived))
  })

  it('takes none for dust that was seen before its wait in line', async () => {
    // Its nodes are back when it is read again, or only after that:
    for (const isBack of [true, false]) {
      const { pool, wallets, addresses } = await dueOn([
        'litecoin',
        [50000, 500]
      ])
      // Its payment is late too, while the nodes are down:
      pool.refreshes = true
      const chain = pool.fake.chain('litecoin')
      pool.fake.next('broadcastTx', hang, hang)
      pool.startJobs()
      while (sentHome(pool).length === 0) await pool.clock.pass(SECONDS)
      chain.down = true
      chain.add(addresses[1], null, BigInt(5e6))
      // It hears that it has nothing to send before that:
      await pool.clock.pass(4 * MINUTES)
      assert.equal(sentHome(pool).length, 1)
      if (isBack) chain.down = false
      await pool.clock.pass(20 * MINUTES)
      assert.equal(wallets[1].archived, false)
      assert.deepEqual(entries(pool, 'dust'), [])
      chain.down = false
      await pool.clock.pass(90 * MINUTES)
      assert.equal(chain.balance(addresses[1]), BigInt(0))
      assert.equal(wallets[1].archived, true)
      assert.deepEqual(entries(pool, 'dust'), [])
    }
  })

  it('takes none for dust that was seen before a caller’s slow payment', async () => {
    const { pool, wallets, addresses } = await dueOn(['litecoin', [500]])
    const chain = pool.fake.chain('litecoin')
    pool.fake.next('broadcastTx', hang, hang, hang)
    const paid = codeOf(pool.pay('litecoin'))
    pool.startJobs()
    await pool.clock.pass(30 * SECONDS)
    assert.equal(pool.spender.isCurrent(wallets[0].id), true)
    chain.down = true
    chain.add(addresses[0], null, BigInt(5e6))
    await pool.clock.pass(20 * MINUTES)
    assert.equal(await paid, 'unresolved')
    assert.equal(wallets[0].archived, false)
    assert.deepEqual(entries(pool, 'dust'), [])
    chain.down = false
    await pool.clock.pass(3 * 60 * MINUTES)
    assert.equal(chain.balance(addresses[0]), BigInt(0))
    assert.equal(wallets[0].archived, true)
  })

  it('has never more than one send of the upkeep on a chain', async () => {
    const { pool, wallets } = await dueOn(['ripple', many(12)])
    pool.fake.onCall = route => {
      if (route !== 'resync') return
      const { body } = pool.fake.calls[pool.fake.calls.length - 1]
      const at = wallets.findIndex(({ id }) => id === body.walletId)
      // They come to the line while the first ones wait in it:
      if (at >= 4) wallets[at].slowPolls = at - 2
    }
    const sendHome = pool.spender.sendHome.bind(pool.spender)
    let now = 0
    let most = 0
    pool.spender.sendHome = async order => {
      most = Math.max(most, ++now)
      return await sendHome(order).finally(() => {
        now -= 1
      })
    }
    pool.startJobs()
    await pool.clock.pass(40 * MINUTES)
    assert.ok(wallets.every(({ archived }) => archived))
    assert.equal(sentHome(pool).length, 12)
    assert.equal(most, 1)
  })

  it('has each wallet read three times at most, however slowly', async () => {
    for (const [coin, reserve, most] of [
      [50e6, 1e6, 3],
      [1e6, 1e6, 2]
    ]) {
      for (const count of [5, 20]) {
        const { pool, wallets } = await dueOn([
          'ripple',
          Array.from({ length: count }, () => coin)
        ])
        pool.fake.chain('ripple').reserve = BigInt(reserve)
        const resyncs = new Map<string, number>()
        pool.fake.onCall = route => {
          if (route !== 'resync') return
          const { body } = pool.fake.calls[pool.fake.calls.length - 1]
          const id = String(body.walletId)
          resyncs.set(id, (resyncs.get(id) ?? 0) + 1)
          pool.fake.wallet(id).slowPolls = 3 * 4
        }
        pool.startJobs()
        await pool.clock.pass(60 * MINUTES)
        const what = `${count} with ${coin}`
        assert.ok(
          wallets.every(({ archived }) => archived),
          what
        )
        assert.ok(
          [...resyncs.values()].every(times => times <= most),
          `${what}: ${[...resyncs.values()].join()}`
        )
        assert.equal(sentHome(pool).length, coin > reserve ? count : 0)
      }
    }
  })

  it('takes one with dust that is still there after its wait', async () => {
    const { pool, wallets } = await dueOn(['litecoin', [50000, 500, 500]])
    pool.fake.next('broadcastTx', { how: 'slow', ms: 40 * SECONDS })
    pool.startJobs()
    await pool.clock.pass(10 * MINUTES)
    assert.ok(wallets.every(({ archived }) => archived))
    assert.equal(entries(pool, 'dust').length, 2)
  })

  it('leaves a wallet that is not read at its turn to the next look', async () => {
    const { pool, wallets } = await dueOn(['ripple', many(3)])
    pool.fake.next('broadcastTx', { how: 'slow', ms: 40 * SECONDS })
    pool.startJobs()
    while (sentHome(pool).length === 0) await pool.clock.pass(SECONDS)
    const second = wallets[1]
    second.ratio = 0
    second.slowPolls = 3 * 4
    const before = pool.logs.length
    const senders = (): string[] =>
      entries(pool, 'intent').map(({ source }) => source)
    // Nor does the third one wait for it to be read:
    await pool.clock.pass(2 * MINUTES)
    assert.deepEqual(senders(), [wallets[0].id, wallets[2].id])
    await pool.clock.pass(48 * MINUTES)
    assert.deepEqual(senders(), [wallets[0].id, wallets[2].id])
    const line = `A recovery on ripple failed for wallet ${second.id}: `
    const added = pool.logs.slice(before)
    assert.equal(
      added.filter(log => log.startsWith(line)).length,
      1,
      added.join('\n')
    )
    await pool.clock.pass(20 * MINUTES)
    assert.deepEqual(senders()[2], second.id)
    assert.ok(wallets.every(({ archived }) => archived))
  })

  it('has no wallet send when its time ran out in line', async () => {
    const { pool, wallets } = await dueOn(['ripple', many(3)])
    const sendHome = pool.spender.sendHome.bind(pool.spender)
    pool.spender.sendHome = async order => {
      const paid = await sendHome(order)
      await new Promise<void>(resolve => {
        pool.clock.after(61 * MINUTES, resolve)
      })
      return paid
    }
    pool.startJobs()
    await pool.clock.pass(130 * MINUTES)
    assert.equal(sentHome(pool).length, 2)
    const line = `failed for wallet ${wallets[2].id}: out of time`
    assert.ok(pool.logs.some(log => log.endsWith(line)))
    await pool.clock.pass(130 * MINUTES)
    assert.equal(sentHome(pool).length, 3)
  })

  it('has no wallet topped up when its time ran out in line', async () => {
    const { pool, wallets, addresses } = await dueOn([
      'base',
      [0, 50000, 50000]
    ])
    pool.fake.chain('base').add(addresses[0], 'base-usdcId', BigInt(700))
    const wait = async (ms: number): Promise<void> => {
      await new Promise<void>(resolve => {
        pool.clock.after(ms, resolve)
      })
    }
    const sendHome = pool.spender.sendHome.bind(pool.spender)
    pool.spender.sendHome = async order => {
      if (order.walletId === wallets[0].id) {
        // The others are in line by the time it hears that it needs a top-up:
        await wait(30 * SECONDS)
        return await sendHome(order)
      }
      const paid = await sendHome(order)
      await wait(61 * MINUTES)
      return paid
    }
    pool.startJobs()
    await pool.clock.pass(130 * MINUTES)
    assert.equal(topUps(pool).length, 0)
    const line = `failed for wallet ${wallets[0].id}: out of time`
    assert.ok(pool.logs.some(log => log.endsWith(line)))
    await pool.clock.pass(130 * MINUTES)
    assert.equal(topUps(pool).length, 1)
  })

  it('has those that wait to send end at a stop', async () => {
    const { pool, wallets } = await dueOn(['ripple', many(3)])
    pool.fake.next('broadcastTx', { how: 'slow', ms: 40 * SECONDS })
    pool.startJobs()
    while (sentHome(pool).length === 0) await pool.clock.pass(SECONDS)
    const before = pool.logs.length
    pool.stopping.begin()
    await pool.clock.idle()
    const left = (): string[] =>
      pool.logs.slice(before).filter(line => line.includes('is not finished'))
    // The one that is being sent goes on:
    assert.equal(left().length, 2)
    await pool.clock.pass(5 * MINUTES)
    assert.equal(left().length, 3)
    assert.deepEqual(
      [sentHome(pool).length, entries(pool, 'sent').length],
      [1, 1]
    )
    assert.ok(wallets.every(({ archived }) => !archived))
  })

  it('that a stop or the ledger ends is logged, and ends nothing else', async () => {
    for (const how of ['stop', 'ledger']) {
      const pool = await poolOf('stellar')
      const key = keyOf(pool, 'stellar', 0)
      pool.fake.next('changeWalletStates', refuse('NETWORK_ERROR'))
      assert.deepEqual(await ends(pool, key), ['empty'])
      pool.fake.chain('stellar').add(key.address, null, BigInt(5e6))
      await pool.clock.pass(4 * DAYS)
      const [wallet] = imported(pool)
      const before = pool.logs.length
      pool.fake.onCall = route => {
        if (how === 'stop' && route === 'resync') pool.stopping.begin()
        if (how === 'ledger' && route === 'signTx') {
          pool.ledger.append = () => {
            throw new LedgerUnavailable('The ledger cannot be written')
          }
        }
      }
      // An error that nobody takes would fail this test, and stop the service:
      pool.startJobs()
      await pool.clock.pass(4 * MINUTES)
      const lines = pool.logs
        .slice(before)
        .filter(line => line.includes(`Wallet ${wallet.id} is not finished`))
      assert.equal(lines.length, 1, how)
      assert.equal(wallet.archived, false)
    }
  })

  it('is entered once when the list of wallets is older', async () => {
    const pool = await poolOf('stellar')
    pool.fake.next('changeWalletStates', refuse('NETWORK_ERROR'))
    assert.deepEqual(await ends(pool, keyOf(pool, 'stellar', 0)), ['empty'])
    const [wallet] = imported(pool)
    await pool.clock.pass(4 * DAYS)
    pool.fake.onCall = route => {
      if (route === 'resync') wallet.slowPolls = 3 * 6
    }
    const list = pool.engine.currencyWallets.bind(pool.engine)
    pool.engine.currencyWallets = async () => {
      const wallets = await list()
      await new Promise<void>(resolve => {
        pool.clock.after(4 * MINUTES, resolve)
      })
      return wallets
    }
    pool.startJobs()
    await pool.clock.pass(20 * MINUTES)
    assert.equal(wallet.archived, true)
    assert.deepEqual(pool.kinds(), ['imported', 'archived'])
  })

  it('is made for every key of a call, and undoes no other change', async () => {
    const pool = await poolOf('stellar')
    const taken = keyOf(pool, 'stellar', 0)
    assert.deepEqual(await ends(pool, taken), ['empty'])
    pool.fake.chain('stellar').add(taken.address, null, BigInt(50000))
    const keys = Array.from({ length: 10 }, () => keyOf(pool, 'stellar', 0))
    // Another call takes that one's wallet back while these are archived:
    let back: Promise<string[]> | undefined
    pool.fake.onCall = route => {
      if (route !== 'changeWalletStates' || back != null) return
      back = ends(pool, taken)
    }
    assert.deepEqual(await ends(pool, ...keys), Array(10).fill('empty'))
    assert.ok(back != null)
    assert.deepEqual(await back, ['recovered'])
    assert.ok(imported(pool).every(({ archived }) => archived))
    assert.equal(entries(pool, 'archived').length, 12)
    // So the upkeep finds none that a crash could have left:
    pool.startJobs()
    await pool.clock.pass(11 * MINUTES)
    assert.equal(entries(pool, 'imported').length, 12)
  })

  it('is judged when its turn comes, by what came in and by a stop', async () => {
    for (const what of ['age', 'payment', 'stop']) {
      const pool = await poolOf('stellar')
      const chain = pool.fake.chain('stellar')
      const key = keyOf(pool, 'stellar', 0)
      const folder = folderOf(key)
      const [wallet] = await importAll(pool, folder)
      pool.addWallet('stellar', 'other', BigInt(0))
      const archive = pool.engine.setArchived.bind(pool.engine)
      let isFirst = true
      pool.engine.setArchived = async (walletId, archived, onTurn) => {
        if (!archived || !isFirst) {
          return await archive(walletId, archived, onTurn)
        }
        isFirst = false
        // Changes for others are before it in the line, and take it over its
        // minute only where that is what is tried:
        const ms = (what === 'age' ? 29 : 10) * SECONDS
        for (const on of [true, false]) {
          pool.fake.next('changeWalletStates', { how: 'slow', ms })
          archive('other', on).catch(() => {})
        }
        const turn = archive(walletId, archived, onTurn)
        if (what === 'age') {
          pool.clock.after(5 * SECONDS, () => {
            chain.down = true
            chain.add(key.address, null, BigInt(5e6))
          })
        } else if (what === 'payment') {
          // It waits behind a slow one, so that no entry shows it yet:
          pool.fake.next('broadcastTx', { how: 'slow', ms: 59 * SECONDS })
          pool.pay('stellar').catch(() => {})
          pool.pay('stellar', { address: key.address }).catch(() => {})
        } else {
          pool.stopping.begin()
        }
        return await turn
      }
      if (what === 'age') {
        pool.fake.next('balanceMap', ...Array(2).fill({ how: 'slow', ms: 5e3 }))
      }
      const work = ends(pool, key)
      if (what === 'stop') assert.equal(await codeOf(work), 'stopping')
      else assert.deepEqual(await work, ['failed: wallets loading'], what)
      assert.equal(wallet.archived, false, what)
      assert.deepEqual(entries(pool, 'archived'), [], what)
    }
  })

  it('that waits too long for its turn is made in another round', async () => {
    const pool = await poolOf('stellar')
    const folder = folderOf(keyOf(pool, 'stellar', 0))
    const [wallet] = await importAll(pool, folder)
    pool.addWallet('stellar', 'other', BigInt(0))
    const archive = pool.engine.setArchived.bind(pool.engine)
    pool.engine.setArchived = async (...args) => {
      pool.engine.setArchived = archive
      for (const on of [true, false, true]) {
        const ms = 29 * SECONDS
        pool.fake.next('changeWalletStates', { how: 'slow', ms })
        archive('other', on).catch(() => {})
      }
      return await archive(...args)
    }
    const before = pool.fake.count('resync')
    assert.deepEqual(outcomes(await recover(pool, folder)), ['empty'])
    // Once at its start, and once for the other round:
    assert.equal(pool.fake.count('resync'), before + 2)
    assert.equal(wallet.archived, true)
    assert.equal(entries(pool, 'archived').length, 1)
  })

  it('that a late change undid is not entered, and is named each day', async () => {
    for (const isDropped of [false, true]) {
      const pool = await poolOf('stellar')
      const chain = pool.fake.chain('stellar')
      const key = keyOf(pool, 'stellar', 0)
      assert.deepEqual(await ends(pool, key), ['empty'])
      const [wallet] = imported(pool)
      chain.add(key.address, null, BigInt(5e6))
      // Another wallet's change passes its limit, and core ends it after this
      // wallet was taken back:
      pool.fake.writes.push((isDropped ? 60 : 35) * SECONDS)
      let back: Promise<string[]> | undefined
      pool.fake.onCall = route => {
        if (route === 'changeWalletStates') back ??= ends(pool, key)
        if (route === 'saveTx') chain.stalled = isDropped
      }
      assert.deepEqual(await ends(pool, keyOf(pool, 'stellar', 0)), ['empty'])
      assert.deepEqual(await back, [
        isDropped ? 'recovered' : 'failed: wallets loading'
      ])
      pool.fake.onCall = () => {}
      if (isDropped) chain.drop(chain.txs[0].txid)
      chain.stalled = false
      assert.equal(wallet.archived, true)
      const kinds = (): string[] =>
        pool
          .lines()
          .filter(({ walletId }) => walletId === wallet.id)
          .map(({ kind }) => kind)
          .filter(kind => kind !== 'intent')
      const known = ['imported', 'archived', 'imported']
      assert.deepEqual(kinds(), known)

      pool.startJobs()
      await pool.clock.pass(7 * DAYS)
      assert.deepEqual(kinds(), known)
      assert.equal(chain.balance(key.address), BigInt(5e6))
      const line = `Wallet ${wallet.id} is in the archive, and may hold money: the ledger does not say that it was found empty`
      const named = pool.logs.filter(log => log === line).length
      assert.ok(named >= 3 && named <= 4, String(named))

      // As a person does it. The service goes on with it by itself:
      await pool.clock.run(pool.engine.setArchived(wallet.id, false))
      if (isDropped) {
        // As `settle --not-sent` does:
        const [{ id }] = entries(pool, 'intent')
        pool.ledger.append({ kind: 'void', intent: id, reason: 'settled' })
      }
      await pool.clock.pass(DAYS + 130 * MINUTES)
      assert.equal(chain.balance(key.address), BigInt(0))
      assert.deepEqual(kinds(), [...known, 'archived'])
    }
  })

  it('is not taken back at a turn that comes after a stop', async () => {
    const pool = await poolOf('stellar')
    const key = keyOf(pool, 'stellar', 0)
    assert.deepEqual(await ends(pool, key), ['empty'])
    pool.addWallet('stellar', 'other', BigInt(0))
    pool.fake.next('changeWalletStates', { how: 'slow', ms: 20 * SECONDS })
    const before = pool.engine.setArchived('other', true)
    const work = codeOf(pool.recoveries.recover(folderOf(key)))
    await pool.clock.pass(5 * SECONDS)
    pool.stopping.begin()
    assert.equal(await pool.clock.run(work), 'stopping')
    await pool.clock.run(before)
    await pool.clock.pass(MINUTES)
    assert.equal(imported(pool)[0].archived, true)
    assert.equal(pool.fake.count('changeWalletStates'), 2)
  })

  it('that has no entry leaves a key that was decided as it is', async () => {
    for (const [pluginId, coin, end] of [
      ['stellar', 0, 'empty'],
      ['ripple', 500, 'dust']
    ] as const) {
      const pool = await poolOf(pluginId)
      pool.fake.onCall = route => {
        if (route === 'changeWalletStates') pool.ledger.close()
      }
      assert.deepEqual(await ends(pool, keyOf(pool, pluginId, coin)), [end])
      const [{ id, archived }] = imported(pool)
      assert.equal(archived, true)
      const line = `Wallet ${id} is not archived: `
      assert.ok(pool.logs.some(log => log.startsWith(line)))
    }
  })

  it('goes on with the other keys when one of them ends the call', async () => {
    const pool = await poolOf('ripple', 'stellar', 'litecoin')
    const dust = keyOf(pool, 'ripple', 500)
    const empty = keyOf(pool, 'stellar', 0)
    const wif = wifOf(pool, 50000)
    const wallets = await importAll(pool, folderOf(dust, empty))
    // The sweep makes both views too old, and the second one is read for long:
    pool.fake.next('sweepPrivateKeys', { how: 'slow', ms: 100 * SECONDS })
    readFor(pool, id => {
      if (pool.fake.count('sweepPrivateKeys') === 0) return 0
      pool.ledger.close()
      return id === wallets[1].id ? 2 : 0
    })
    assert.deepEqual(await ends(pool, dust, empty, wif), [
      'failed: ledger unavailable',
      'empty',
      SENT
    ])
  })

  it('that fails is made by the upkeep', async () => {
    const pool = await poolOf('ripple')
    pool.fake.next('changeWalletStates', refuse('NETWORK_ERROR'))
    assert.deepEqual(await ends(pool, keyOf(pool, 'ripple', 0)), ['empty'])
    assert.deepEqual(entries(pool, 'archived'), [])
    assert.ok(pool.logs.some(line => line.includes('is not archived')))
    pool.startJobs()
    pool.clock.after(4 * DAYS - MINUTES, () => {
      pool.fake.next('changeWalletStates', refuse('NETWORK_ERROR'))
    })
    await pool.clock.pass(4 * DAYS + 70 * MINUTES)
    assert.equal(entries(pool, 'archived').length, 1)
  })

  it('leaves the pool’s other wallets alone', async () => {
    const pool = await poolOf('ripple')
    pool.addWallet('ripple', 'mine', BigInt(5)).name = 'recover-me'
    pool.addWallet('ripple', 'other', BigInt(5)).name = 'my own'
    const strange = pool.addWallet('ripple', 'strange', BigInt(5))
    strange.name = `recover-${'0'.repeat(64)}`
    strange.type = 'wallet:monero'
    pool.startJobs()
    await pool.clock.pass(5 * DAYS)
    assert.deepEqual(pool.kinds(), [])
    assert.equal(pool.fake.count('changeWalletStates'), 0)
  })
})

describe('a crash', () => {
  /** Stops the service at a call, and starts it again. Answers how it ended. */
  async function crashAt(
    pool: Pool,
    folder: Folder,
    route: FakeRoute,
    nth = 1
  ): Promise<string> {
    let count = 0
    pool.fake.onCall = called => {
      if (called !== route || ++count !== nth) return
      // The engine does its work, and nobody hears of it:
      pool.ledger.close()
    }
    let end = ''
    const work = pool.recoveries.recover(folder).then(
      ([{ outcome, reason = '', sent }]) => {
        end = [outcome, reason, ...sent.map(paid => paid.currency)].join()
      },
      (error: unknown) => {
        end = (error as { code: string }).code
      }
    )
    await pool.clock.run(work)
    pool.fake.onCall = () => {}
    pool.restartService()
    return end
  }

  it('at any step leaves one wallet, and each payment made once', async () => {
    // What was sent home before the crash is told, whatever the ledger has:
    const steps: Array<[FakeRoute, number, string]> = [
      ['createCurrencyWallet', 1, 'ledger unavailable'],
      // Before the entry of the top-up, the token and the coin:
      ['signTx', 1, 'ledger unavailable'],
      ['signTx', 2, 'failed,ledger unavailable'],
      ['signTx', 3, 'failed,ledger unavailable,base-usdc'],
      ['broadcastTx', 1, 'failed,unresolved'],
      ['broadcastTx', 2, 'failed,unresolved,base-usdc'],
      ['broadcastTx', 3, 'failed,unresolved,base-usdc,base'],
      ['saveTx', 1, 'failed,wallets loading'],
      ['saveTx', 2, 'failed,wallet on hold,base-usdc'],
      ['saveTx', 3, 'failed,wallet on hold,base-usdc,base'],
      // An archive that is not entered takes nothing from the answer:
      ['changeWalletStates', 1, 'recovered,,base-usdc,base']
    ]
    for (const [route, nth, told] of steps) {
      const pool = await poolOf('base')
      const key = keyOf(pool, 'base', 0, { 'base-usdcId': 700 })
      const folder = folderOf(key)
      assert.equal(await crashAt(pool, folder, route, nth), told, route)
      await pool.clock.pass(MINUTES)
      await pool.clock.run(pool.spender.reconcile())
      const [end] = outcomes(await recover(pool, folder))
      assert.equal(
        end,
        told.endsWith(',base') ? 'empty' : 'recovered',
        `${route} ${nth}`
      )
      assert.equal(imported(pool).length, 1)
      assert.ok(imported(pool)[0].archived)
      assert.equal(topUps(pool).length, 1)
      assert.equal(sentHome(pool).length, 2)
      const chain = pool.fake.chain('base')
      assert.equal(chain.balance(key.address), BigInt(0))
      assert.equal(chain.balance(key.address, 'base-usdcId'), BigInt(0))
    }
  })

  it('between a broadcast and its entry is on hold until it is seen', async () => {
    const pool = await poolOf('ripple', 'litecoin')
    const folders = [
      folderOf(keyOf(pool, 'ripple', 50000)),
      folderOf(wifOf(pool, 50000))
    ]
    for (const [i, folder] of folders.entries()) {
      let isDown = false
      pool.fake.onCall = route => {
        if (route !== 'broadcastTx' || isDown) return
        isDown = true
        pool.ledger.close()
      }
      const work = pool.recoveries.recover(folder)
      assert.equal(
        outcomes(await pool.clock.run(work))[0],
        'failed: unresolved'
      )
      pool.restartService()
      const held = ['failed: wallet on hold']
      assert.deepEqual(outcomes(await recover(pool, folder)), held)
      await pool.clock.pass(MINUTES)
      await pool.clock.run(pool.spender.reconcile())
      assert.deepEqual(outcomes(await recover(pool, folder)), [
        i === 0 ? 'empty' : 'recovered'
      ])
      assert.equal(sentHome(pool).length, i + 1)
    }
  })

  it('after the wallet and before its entry is mended by the upkeep', async () => {
    const pool = await poolOf('ripple')
    const { running } = pool.fake
    const folder = folderOf(keyOf(pool, 'ripple', 50000))
    await crashAt(pool, folder, 'createCurrencyWallet')
    assert.deepEqual(pool.kinds(), [])
    pool.startJobs()
    await pool.clock.pass(MINUTES)
    const [wallet] = imported(pool)
    assert.deepEqual(
      entries(pool, 'imported').map(({ walletId, chain }) => [walletId, chain]),
      [[wallet.id, 'ripple']]
    )
    await pool.clock.pass(4 * DAYS + 5 * MINUTES)
    assert.equal(pool.fake.running, running)
    assert.equal(sentHome(pool).length, 1)
    assert.deepEqual(outcomes(await recover(pool, folder)), ['empty'])

    // The same for one that was taken out of the archive:
    const again = pool.recoveries.recover(folder)
    pool.fake.onCall = route => {
      if (route === 'changeWalletStates') pool.ledger.close()
    }
    assert.equal(await pool.clock.run(codeOf(again)), 'ledger unavailable')
    pool.fake.onCall = () => {}
    pool.restartService()
    assert.equal(wallet.archived, false)
    assert.ok(pool.ledger.state.archived.has(wallet.id))
    pool.startJobs()
    await pool.clock.pass(4 * DAYS + 11 * MINUTES)
    assert.equal(wallet.archived, true)
  })

  it('or a failure after a wallet was made makes no second one', async () => {
    const pool = await poolOf('ripple', 'litecoin')
    pool.fake.next('createCurrencyWallet', lost)
    const keys = [keyOf(pool, 'ripple', 50000), keyOf(pool, 'litecoin', 50000)]
    pool.fake.onCall = route => {
      // It can fail before the wallet has its name:
      if (route !== 'currencyWallets') return
      for (const wallet of imported(pool)) {
        if (wallet.pluginId === 'ripple') wallet.name = ''
      }
    }
    assert.deepEqual(await ends(pool, ...keys), ['recovered', 'recovered'])
    assert.equal(pool.fake.count('createCurrencyWallet'), 2)
    assert.equal(pool.fake.wallets.size, 4)
  })

  it('takes no wallet for the key’s own that has another key', async () => {
    for (const [name, code] of [
      ['', 'engine unavailable'],
      ['my own', 'refused by the engine']
    ]) {
      const pool = await poolOf('ripple')
      pool.fake.next('createCurrencyWallet', refuse('NETWORK_ERROR'))
      pool.fake.onCall = route => {
        // Somebody makes one in the very same moment:
        if (route === 'createCurrencyWallet') {
          pool.addWallet('ripple', 'stranger', BigInt(77)).name = name
        }
      }
      const key = keyOf(pool, 'ripple', 50000)
      assert.deepEqual(await ends(pool, key), [`failed: ${code}`])
      pool.fake.onCall = () => {}
      assert.deepEqual(pool.kinds(), [])
      assert.deepEqual(await ends(pool, key), ['recovered'])
      const stranger = pool.fake.wallet('stranger')
      assert.deepEqual([stranger.archived, stranger.name], [false, name])
    }
  })
})

describe('a call', () => {
  it('is joined by a repeat, with the same keys only', async () => {
    const pool = await poolOf('ripple')
    const folder = folderOf(keyOf(pool, 'ripple', 50000))
    const other = folderOf(keyOf(pool, 'ripple', 50000))
    const [one, two, code, busy] = await pool.clock.run(
      Promise.all([
        pool.recoveries.recover(folder),
        pool.recoveries.recover({ ...folder, run: { ...RUN, runId: 'later' } }),
        codeOf(pool.recoveries.recover({ ...folder, keys: other.keys })),
        // The same key by another folder's name:
        pool.recoveries.recover({ ...folder, folder: 'another' })
      ])
    )
    assert.deepEqual(two, one)
    assert.deepEqual(outcomes(one), ['recovered'])
    assert.equal(code, 'request id reused')
    assert.deepEqual(outcomes(busy), ['failed: busy'])
    assert.equal(sentHome(pool).length, 1)
  })

  it('goes on with the other keys when one fails', async () => {
    const pool = await poolOf('ripple', 'litecoin')
    pool.fake.next('createCurrencyWallet', refuse('BAD_REQUEST'))
    pool.fake.next('sweepPrivateKeys', refuse('INTERNAL_ERROR'))
    const keys = [
      keyOf(pool, 'ripple', 50000),
      keyOf(pool, 'ripple', 60000),
      wifOf(pool, 50000),
      wifOf(pool, 60000)
    ]
    assert.deepEqual(await ends(pool, ...keys), [
      'failed: refused by the engine',
      'recovered',
      'failed: refused by the engine',
      SENT
    ])
    await pool.clock.pass(MINUTES)
    assert.deepEqual(await ends(pool, ...keys), [
      ...['recovered', 'empty', SENT, 'recovered']
    ])
  })

  it('starts nothing after thirty minutes, and the next goes on', async () => {
    const pool = await poolOf('litecoin')
    const slow: Fault = { how: 'slow', ms: 170 * SECONDS }
    const keys = Array.from({ length: 14 }, () => wifOf(pool, 50000))
    pool.fake.next('sweepPrivateKeys', ...keys.map(() => slow))
    let last = 0
    pool.fake.onCall = route => {
      if (route === 'sweepPrivateKeys') last = pool.clock.now().getTime()
    }
    const start = pool.clock.now().getTime()
    const first = await ends(pool, ...keys)
    assert.ok(last - start <= 30 * MINUTES)
    assert.equal(first.filter(end => end === SENT).length, 11)
    assert.deepEqual(first.slice(11), Array(3).fill('failed: out of time'))
    pool.fake.clearFaults()
    await pool.clock.pass(MINUTES)
    const second = await ends(pool, ...keys)
    assert.deepEqual(second.slice(0, 11), Array(11).fill('recovered'))
    assert.deepEqual(second.slice(11), Array(3).fill(SENT))
  })

  it('closes no wallet after thirty minutes, and fails no key for that', async () => {
    for (const [coin, end] of [
      [0, 'failed: out of time'],
      [50000, 'recovered']
    ] as const) {
      const pool = await poolOf('litecoin', 'stellar')
      const slow: Fault = { how: 'slow', ms: 174 * SECONDS }
      const keys = Array.from({ length: 11 }, () => wifOf(pool, 50000))
      pool.fake.next('sweepPrivateKeys', ...keys.map(() => slow))
      const start = pool.clock.now().getTime()
      let last = 0
      pool.fake.onCall = route => {
        if (route === 'resync') last = pool.clock.now().getTime()
      }
      const key = keyOf(pool, 'stellar', coin)
      const [first] = await ends(pool, key, ...keys)
      assert.equal(first, end)
      assert.ok(pool.clock.now().getTime() - start > 30 * MINUTES)
      assert.ok(last - start <= 30 * MINUTES)
      assert.equal(imported(pool)[0].archived, false)
    }
  })

  it('waits three minutes for what it sent to be in a block', async () => {
    const pool = await poolOf('stellar')
    const chain = pool.fake.chain('stellar')
    pool.fake.onCall = route => {
      if (route === 'saveTx') chain.stalled = true
    }
    const work = ends(pool, keyOf(pool, 'stellar', 50000))
    const minutes = await pool.clock.minutes(work)
    assert.deepEqual(await work, ['recovered'])
    assert.ok(minutes >= 3 && minutes < 5, String(minutes))
  })

  it('sends no token after a top-up that ends too late', async () => {
    const pool = await poolOf('litecoin', 'base')
    // These take up the time before it:
    const early = Array.from({ length: 10 }, () => wifOf(pool, 50000))
    const slow: Fault = { how: 'slow', ms: 174 * SECONDS }
    pool.fake.next('sweepPrivateKeys', ...early.map(() => slow))
    const token = keyOf(pool, 'base', 0, { 'base-usdcId': 700 })
    const work = pool.recoveries.recover(folderOf(...early, token))
    pool.fake.onCall = route => {
      if (route !== 'makeSpend') return
      pool.fake.next('signTx', { how: 'slow', ms: 29 * SECONDS })
      pool.fake.next('broadcastTx', { how: 'slow', ms: 59 * SECONDS })
    }
    const ended = outcomes(await pool.clock.run(work))
    assert.equal(ended[10], 'failed: out of time')
    assert.equal(topUps(pool).length, 1)
    assert.deepEqual(
      sentHome(pool).filter(([currency]) => currency !== 'litecoin'),
      []
    )
    pool.fake.onCall = () => {}
    pool.fake.clearFaults()
    assert.deepEqual(await ends(pool, token), ['recovered'])
    assert.equal(topUps(pool).length, 1)
  })

  it('is over within fifty minutes with every limit met', async () => {
    const pool = await poolOf('ripple', 'base')
    const keys = [
      ...Array.from({ length: 4 }, () => keyOf(pool, 'ripple', 50000)),
      ...Array.from({ length: 6 }, () =>
        keyOf(pool, 'base', 50000, { 'base-usdcId': 700 })
      ),
      keyOf(pool, 'ripple', 0)
    ]
    const limits: Array<[FakeRoute, number]> = [
      ['createCurrencyWallet', 119],
      ['currencyWallets', 29],
      ['getRawPrivateKey', 29],
      ['changeEnabledTokenIds', 29],
      ['getAddresses', 29],
      ['resync', 59],
      ['wallet', 29],
      ['balanceMap', 29],
      ['getMaxSpendable', 59],
      ['makeSpend', 59],
      ['ratesQuery', 29],
      ['signTx', 29],
      ['broadcastTx', 59],
      ['saveTx', 29],
      ['changeWalletStates', 29]
    ]
    for (const [route, seconds] of limits) {
      const fault: Fault = { how: 'slow', ms: seconds * SECONDS }
      pool.fake.next(route, ...Array(500).fill(fault))
    }
    const work = pool.recoveries.recover(folderOf(...keys))
    const took = await pool.clock.minutes(work)
    assert.ok(took > 30 && took <= 50, String(took))
    pool.fake.clearFaults()
    assert.equal(pool.ledger.state.open.size, 0)
    const ended = await ends(pool, ...keys)
    assert.ok(ended.every(end => ['recovered', 'empty'].includes(end)))
    assert.equal(imported(pool).length, keys.length)
  })

  it('that waits too long for another one’s wallet makes none', async () => {
    const pool = await poolOf('ripple')
    const slow: Fault = { how: 'slow', ms: 119 * SECONDS }
    pool.fake.next('createCurrencyWallet', ...Array(20).fill(slow))
    const folders = [1, 2].map(() =>
      folderOf(...Array.from({ length: 10 }, () => keyOf(pool, 'ripple', 0)))
    )
    const start = pool.clock.now().getTime()
    let last = 0
    pool.fake.onCall = route => {
      if (route === 'createCurrencyWallet') last = pool.clock.now().getTime()
    }
    const results = await pool.clock.run(
      Promise.all(
        folders.map(async folder => await pool.recoveries.recover(folder))
      )
    )
    assert.ok(last - start <= 30 * MINUTES)
    const ended = results.flatMap(outcomes)
    assert.ok(ended.includes('failed: out of time'))
  })

  it('ends at a stop, and the next one goes on', async () => {
    const pool = await poolOf('ripple')
    const folder = folderOf(
      keyOf(pool, 'ripple', 50000),
      keyOf(pool, 'ripple', 50000)
    )
    // The last stop comes after a payment, which its answer has to tell:
    for (const [seconds, sent] of [
      [1, 0],
      [10, 0],
      [40, 1]
    ]) {
      let results: KeyResult[] = []
      const work = codeOf(
        pool.recoveries.recover(folder).then(ended => {
          results = ended
        })
      )
      await pool.clock.pass(seconds * SECONDS)
      pool.stopping.begin()
      assert.equal(await pool.clock.run(work), sent > 0 ? 'done' : 'stopping')
      assert.equal(sentHome(pool).length, sent)
      assert.equal(results.flatMap(result => result.sent).length, sent)
      await pool.clock.run(pool.spender.finish())
      pool.restartService()
    }
    const ended = outcomes(await recover(pool, folder))
    assert.ok(ended.every(end => ['recovered', 'empty'].includes(end)))
    assert.equal(sentHome(pool).length, 2)
    assert.equal(imported(pool).length, 2)
  })
})

describe('a stop', () => {
  it('after a payment tells of it, and of what is not finished', async () => {
    const pool = await poolOf('litecoin')
    const folder = folderOf(wifOf(pool, 50000), wifOf(pool, 60000))
    pool.fake.next('broadcastTx', { how: 'slow', ms: 20 * SECONDS })
    const work = pool.recoveries.recover(folder)
    await pool.clock.idle()
    assert.deepEqual(pool.kinds(), ['intent'])
    pool.stopping.begin()
    const results = await pool.clock.run(work)
    assert.deepEqual(outcomes(results), [
      'failed: stopping',
      'failed: stopping'
    ])
    const [{ txid }] = entries(pool, 'intent')
    assert.deepEqual(
      results.map(({ sent }) => sent.map(paid => paid.txid)),
      [[txid], []]
    )
    assert.deepEqual(pool.kinds(), ['intent', 'sent', 'saved'])
  })

  it('after a payment that may have been sent tells of that', async () => {
    for (const reason of ['stopping', 'ledger unavailable']) {
      const pool = await poolOf('litecoin')
      const folder = folderOf(wifOf(pool, 50000), wifOf(pool, 60000))
      pool.fake.next('broadcastTx', lost, lost, lost)
      pool.funding('litecoin').held.add('balance')
      let sweeps = 0
      pool.fake.onCall = route => {
        if (route !== 'sweepPrivateKeys' || ++sweeps !== 2) return
        if (reason === 'stopping') pool.stopping.begin()
        else pool.ledger.close()
      }
      assert.deepEqual(outcomes(await recover(pool, folder)), [
        'failed: unresolved',
        `failed: ${reason}`
      ])
      assert.equal(pool.fake.chain('litecoin').txs.length, 1)
      pool.fake.onCall = () => {}
      if (reason !== 'stopping') pool.startService()
    }
  })

  it('at the second look at a wallet fails its key', async () => {
    const pool = await poolOf('ripple')
    const key = keyOf(pool, 'ripple', 50000)
    const folder = folderOf(key)
    let paid = 0
    pool.fake.onCall = route => {
      if (route === 'broadcastTx') {
        pool.clock.after(SECONDS, () => {
          if (++paid === 1)
            pool.fake.chain('ripple').add(key.address, null, BigInt(777000))
        })
      } else if (route === 'getMaxSpendable' && paid === 1) {
        pool.stopping.begin()
      }
    }
    const [result] = await recover(pool, folder)
    assert.deepEqual([result.outcome, result.reason], ['failed', 'stopping'])
    assert.equal(result.sent.length, 1)
    pool.fake.onCall = () => {}
    pool.restartService()
    assert.deepEqual(outcomes(await recover(pool, folder)), ['recovered'])
    assert.equal(pool.fake.chain('ripple').balance(key.address), BigInt(0))
  })

  it('in the second wait fails a key whose view is older than the call', async () => {
    const pool = await poolOf('stellar', 'litecoin')
    const chain = pool.fake.chain('stellar')
    const key = keyOf(pool, 'stellar', 0)
    chain.down = true
    assert.deepEqual(await ends(pool, key), ['failed: wallets loading'])
    chain.down = false
    await pool.clock.pass(2 * MINUTES)
    const [wallet] = imported(pool)
    // The wallet does not see what comes in:
    wallet.held.add('balance')
    chain.add(key.address, null, BigInt(5e6))
    pool.fake.onCall = route => {
      if (route !== 'resync') return
      const { body } = pool.fake.calls[pool.fake.calls.length - 1]
      if (body.walletId === wallet.id) pool.stopping.begin()
    }
    const other = keyOf(pool, 'litecoin', 50000)
    assert.deepEqual(await ends(pool, key, other), [
      'failed: stopping',
      'recovered'
    ])
    assert.equal(chain.balance(key.address), BigInt(5e6))
  })

  it('leaves a key that was done with as it was', async () => {
    const pool = await poolOf('litecoin')
    const done = wifOf(pool, 50000)
    await sweepAll(pool, done)
    const folder = folderOf(done, wifOf(pool, 60000))
    pool.fake.next('broadcastTx', { how: 'slow', ms: 20 * SECONDS })
    const work = pool.recoveries.recover(folder)
    while (pool.fake.count('broadcastTx') < 2) await pool.clock.pass(SECONDS)
    pool.stopping.begin()
    assert.deepEqual(outcomes(await pool.clock.run(work)), [
      'recovered',
      'failed: stopping'
    ])
  })
})

describe('POST /recover', () => {
  async function serve(...plugins: string[]): Promise<Service> {
    return await openService(await poolOf(...plugins))
  }
  const bodyOf = ({ folder, keys, run }: Folder): any => ({
    folder,
    keys,
    ...run
  })

  it('answers each key’s end, and remembers what to hide', async () => {
    const service = await serve('ripple', 'litecoin')
    const { pool } = service
    pool.fake.chain('ripple').down = true
    const keys = [
      wifOf(pool, 50000),
      wifOf(pool, 900),
      keyOf(pool, 'ripple', 50000)
    ]
    const body = bodyOf(folderOf(...keys))
    const { status, body: answer } = await service.run('POST /recover', body)
    assert.equal(status, 200)
    const [intent] = entries(pool, 'intent')
    assert.deepEqual(answer, {
      recovered: false,
      results: [
        {
          name: keys[0].name,
          outcome: 'failed',
          reason: 'sent, not confirmed',
          sent: [
            {
              currency: 'litecoin',
              nativeAmount: '49000',
              txid: intent.txid,
              feeNative: '1000',
              feeUsd: 0.00001
            }
          ],
          dust: []
        },
        {
          name: keys[1].name,
          outcome: 'dust',
          sent: [],
          dust: [{ currency: 'litecoin', nativeAmount: null }]
        },
        {
          name: keys[2].name,
          outcome: 'failed',
          reason: 'wallets loading',
          sent: [],
          dust: []
        }
      ]
    })
    for (const { secret } of keys) {
      assert.ok(isRemembered(secret))
      assert.ok(!service.logs.join().includes(secret))
    }
    pool.fake.chain('ripple').down = false
    await pool.clock.pass(MINUTES)
    const { body: next } = await service.run('POST /recover', body)
    assert.equal(next.recovered, true)
  })

  it('takes fifty keys and no more', async () => {
    const service = await serve('litecoin')
    const keys = Array.from({ length: 51 }, () => wifOf(service.pool, 0))
    const body = bodyOf(folderOf(...keys))
    const tooMany = await service.run('POST /recover', body)
    assert.equal(tooMany.status, 400)
    assert.match(tooMany.body.error, /Expected 1 to 50 keys at \.keys$/)
    body.keys.pop()
    const { status, body: answer } = await service.run('POST /recover', body)
    assert.equal(status, 200)
    assert.equal(answer.results.length, 50)
    assert.equal(answer.recovered, true)
  })

  it('refuses each field that does not fit, by its name', async () => {
    const service = await serve('litecoin')
    const good = bodyOf(folderOf(wifOf(service.pool, 0)))
    const [key] = good.keys
    const secret = 'neverShownSecret'
    const cases: Array<[object, RegExp]> = [
      [{ folder: '' }, /at \.folder$/],
      [{ runId: undefined }, /at \.runId$/],
      [{ keys: [] }, /Expected 1 to 50 keys at \.keys$/],
      [{ keys: {} }, /Expected a list at \.keys$/],
      [{ keys: [{ ...key, wif: undefined }] }, /privateKeys or wif at/],
      [
        { keys: [{ ...key, privateKeys: { litecoinKey: secret } }] },
        /Expected privateKeys or wif at \.keys\[0\]$/
      ],
      [{ keys: [{ ...key, wif: `${secret}?` }] }, /at \.keys\[0\]\.wif$/],
      [
        { keys: [{ ...key, wif: undefined, privateKeys: secret }] },
        /at \.keys\[0\]\.privateKeys$/
      ],
      [{ keys: [{ ...key, name: '' }] }, /at \.keys\[0\]\.name$/],
      [{ keys: [key, key] }, /a name of its own for each key at \.keys$/],
      [{ more: 1 }, /Unknown field "more"$/]
    ]
    for (const [over, words] of cases) {
      const reply = await service.run('POST /recover', { ...good, ...over })
      assert.equal(reply.status, 400)
      assert.equal(reply.body.code, 'bad request')
      assert.match(reply.body.error, words)
      assert.equal(reply.body.error.includes(secret), false)
    }
    assert.equal(service.pool.fake.count('sweepPrivateKeys'), 0)
  })

  it('is 503 when the ledger cannot be written', async () => {
    const service = await serve('ripple')
    const { pool } = service
    const body = bodyOf(folderOf(keyOf(pool, 'ripple', 50000)))
    pool.fake.onCall = () => {
      pool.ledger.close()
    }
    const { status, body: answer } = await service.run('POST /recover', body)
    assert.deepEqual([status, answer.code], [503, 'ledger unavailable'])
  })
})
