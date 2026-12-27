// The rule for reading a wallet, which `Spender.awaitViews` states, as a table:
// how often a wallet is told to read its whole history again, by how long one
// read of it takes, for everybody who has a wallet read.

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { Folder } from './recover'
import type { FakeWallet } from './test/fakeEngine'
import {
  broadcastFailed,
  closingPools,
  codeOf,
  NOON,
  type Pool,
  RUN
} from './test/helpers'

const MINUTES = 60 * 1000
const HOURS = 60 * MINUTES
const DAYS = 24 * HOURS
/** Until somebody who has a wallet read gives up. */
const MOST_HOURS = 12

const openPool = closingPools()

/**
 * Has each read of a wallet's history take this long, from now on, and one look
 * in the middle of the first one get no answer. Answers how to count them.
 */
function readFor(
  pool: Pool,
  minutes: number,
  wallet: FakeWallet,
  failsOnce: boolean
): () => number {
  let resyncs = 0
  pool.fake.onCall = route => {
    const { body } = pool.fake.calls[pool.fake.calls.length - 1]
    if (route !== 'resync' || body.walletId !== wallet.id) return
    resyncs += 1
    // It is polled three times a minute:
    wallet.slowPolls = 3 * minutes
    if (failsOnce && resyncs === 1) {
      pool.clock.after((minutes / 2) * MINUTES, () => {
        pool.fake.next('wallet', { how: 'hang' })
      })
    }
  }
  return () => resyncs
}

/** Lets time pass until something is so. Answers whether it came. */
async function until(pool: Pool, isSo: () => boolean): Promise<boolean> {
  for (let i = 0; !isSo() && i < MOST_HOURS * 60; ++i) {
    await pool.clock.pass(MINUTES)
  }
  return isSo()
}

function importedIn(pool: Pool): FakeWallet {
  const wallet = [...pool.fake.wallets.values()].find(
    ({ name }) => name?.startsWith('recover-') === true
  )
  assert.ok(wallet != null)
  return wallet
}

const folderOf = (): Folder => ({
  folder: 'folder',
  keys: [
    {
      name: 'key',
      walletType: 'wallet:stellar',
      privateKeys: { stellarMnemonic: 'made up seed words' },
      wif: undefined
    }
  ],
  run: RUN
})

async function withSpendWallet(inServiceSince: string): Promise<Pool> {
  const pool = await openPool(NOON, ['stellar'])
  const chain = pool.chains.get('stellar')
  assert.ok(chain != null)
  chain.activation = '500000'
  chain.spendWallets = [{ walletId: 'spend', inServiceSince }]
  pool.addWallet('stellar', 'spend', BigInt(1e6))
  pool.fake.pollAll()
  return pool
}

/** Everybody who has a wallet read. Each answers whether it came to its end. */
const READERS: Record<
  string,
  (
    minutes: number,
    failsOnce: boolean
  ) => Promise<{ pool: Pool; isDone: boolean; resyncs: number }>
> = {
  async 'a return'(minutes, failsOnce) {
    const pool = await withSpendWallet('2026-12-03')
    const { leaseId } = await pool.clock.run(
      pool.leases.lease({
        ...RUN,
        requestId: 'lease',
        chain: 'stellar',
        ttlMinutes: 60,
        currency: null,
        nativeAmount: null
      })
    )
    const wallet = pool.fake.wallet('spend')
    const resyncs = readFor(pool, minutes, wallet, failsOnce)
    await pool.clock.run(codeOf(pool.leases.release(leaseId)))
    pool.startJobs()
    const isDone = await until(pool, () => pool.kinds().includes('released'))
    return { pool, isDone, resyncs: resyncs() }
  },
  async 'a retirement'(minutes, failsOnce) {
    const pool = await withSpendWallet('2026-09-01')
    const wallet = pool.fake.wallet('spend')
    const resyncs = readFor(pool, minutes, wallet, failsOnce)
    pool.startJobs()
    const isDone = await until(pool, () => wallet.archived)
    return { pool, isDone, resyncs: resyncs() }
  },
  async 'a recovery that is called again'(minutes, failsOnce) {
    const pool = await withKey()
    const resyncs = readFor(pool, minutes, importedIn(pool), failsOnce)
    let isDone = false
    for (let i = 0; !isDone && i < MOST_HOURS * 2; ++i) {
      const [{ outcome }] = await pool.clock.run(
        pool.recoveries.recover(folderOf())
      )
      isDone = outcome === 'recovered'
      if (!isDone) await pool.clock.pass(20 * MINUTES)
    }
    return { pool, isDone, resyncs: resyncs() }
  },
  async 'the upkeep'(minutes, failsOnce) {
    const pool = await withKey()
    pool.fake.chain('stellar').down = true
    await pool.clock.run(pool.recoveries.recover(folderOf()))
    pool.fake.chain('stellar').down = false
    pool.startJobs()
    await pool.clock.pass(4 * DAYS - HOURS)
    const wallet = importedIn(pool)
    const resyncs = readFor(pool, minutes, wallet, failsOnce)
    const isDone = await until(pool, () => wallet.archived)
    return { pool, isDone, resyncs: resyncs() }
  }
}

/** A key with money, whose wallet was made in an earlier call. */
async function withKey(): Promise<Pool> {
  const pool = await openPool(NOON, ['stellar'])
  pool.fake.next('getRawPrivateKey', broadcastFailed())
  await pool.clock.run(pool.recoveries.recover(folderOf()))
  const { address } = importedIn(pool)
  pool.fake.chain('stellar').add(address, null, BigInt(2e6))
  return pool
}

/** One for each time that the wallet's payments have to be seen. */
const RESYNCS: Record<string, number | ((minutes: number) => number)> = {
  // Before the coin goes, and after it:
  'a return': 2,
  // And once more before the archive:
  'a retirement': 3,
  'a recovery that is called again': 2,
  // The archive needs one that its own pass began, and waits for it only there:
  'the upkeep': minutes => (minutes <= 2 ? 2 : 3)
}

describe('a wallet that reads the chain slowly', () => {
  for (const [name, read] of Object.entries(READERS)) {
    it(`is read to its end for ${name}, and no more often`, async () => {
      for (const minutes of [2, 4, 11, 15, 30]) {
        for (const failsOnce of [false, true]) {
          const { isDone, resyncs } = await read(minutes, failsOnce)
          const wanted = RESYNCS[name]
          assert.deepEqual(
            [isDone, resyncs],
            [true, typeof wanted === 'number' ? wanted : wanted(minutes)],
            `${minutes} minutes, ${failsOnce ? 'one' : 'no'} look failed`
          )
        }
      }
    })

    it(`begins again once in 45 minutes at most for ${name}`, async () => {
      for (const failsOnce of [false, true]) {
        const { pool, isDone, resyncs } = await read(50, failsOnce)
        assert.equal(isDone, false)
        assert.ok(resyncs > 1 && resyncs <= 1 + (MOST_HOURS * 60) / 45)
        const words = 'The wallet did not read the chain in 45 minutes'
        assert.ok(pool.logs.some(line => line.endsWith(`not read: ${words}`)))
        // Who asks next is told, and logs it as the end of its own work:
        assert.ok(
          pool.logs.some(
            line => line.endsWith(words) && !line.includes('is not read')
          )
        )
      }
    })
  }
})
