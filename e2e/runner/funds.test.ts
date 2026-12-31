import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import { BlockedError } from '../core/result'
import { Blocked } from './errors'
import type { RunNote } from './escrow'
import {
  LEASE_SYNC_MS,
  makeScenarioFunds,
  NO_LANE,
  openLaneFunds,
  READ_MS,
  type RunnerFunds,
  SIGN_IN_MS,
  usdOf,
  WAY_HOME_MS
} from './funds'
import { ESCROW_LIMIT_MS, openFunds } from './fundsAccess'
import { type PoolBudget, PoolFault } from './pool'
import { forgetAll, rememberedRunKeys } from './redact'
import { holdOf, settleFolders } from './settle'
import { failed, HOURS, refusal } from './test/escrowBench'
import {
  checkNoKeys,
  currency,
  type FundedBench,
  fundedBench
} from './test/fakeFundedPeer'
import { fakeSpaces, TESTING_SPACE } from './test/fakes'

afterEach(() => {
  forgetAll()
})

const LTC = 'wallet:litecoin'
const BTC = 'wallet:bitcoin'
const UNREAD =
  /^funds: not all wallets were read \((.*)\): what they sent or swapped is not in the ledger$/

/** What the escrow has of the scenario's folder. */
const noteOf = (bench: FundedBench, scenario: RunnerFunds): RunNote =>
  bench.runOf(scenario.folder() ?? '')
const said = (bench: FundedBench, text: string): boolean =>
  bench.lines.some(line => line.includes(text))
const commands = (bench: FundedBench): string[] =>
  bench.peer.calls.map(({ args }) => args[0])

/** What the phone saves of a swap. */
const swapOf = (
  from: string,
  to: string,
  payoutWalletId: string,
  received = '900'
): { savedAction: object } => {
  const asset = (name: string, nativeAmount: string): object => {
    const { pluginId, tokenId } = currency(name)
    return { pluginId, tokenId, nativeAmount }
  }
  return {
    savedAction: {
      ...{ actionType: 'swap', payoutWalletId, payoutAddress: 'x' },
      fromAsset: asset(from, '1000'),
      toAsset: asset(to, received)
    }
  }
}
const saved = (actionType: string): { savedAction: object } => ({
  savedAction: { actionType }
})

/** An account with a Litecoin and a Bitcoin wallet, the first one funded. */
const started = async (): Promise<{
  bench: FundedBench
  scenario: RunnerFunds
  ltc: string
  btc: string
}> => {
  const bench = fundedBench()
  const ltc = bench.peer.addWallet(LTC)
  const btc = bench.peer.addWallet(BTC)
  const scenario = bench.scenario()
  await bench.run(scenario.live.fund('litecoin', '100000', { walletId: ltc }))
  return { bench, scenario, ltc, btc }
}

describe('the check before a build', () => {
  const total = { remaining: 2 }
  const budget = (change: Partial<PoolBudget> = {}): PoolBudget => ({
    ...{ day: total, month: total, ranToday: [], unresolved: [] },
    balances: [
      { currency: 'litecoin', belowFloor: true },
      { currency: 'unheard-of', belowFloor: null }
    ],
    engine: { state: 'ready' },
    ...change
  })
  const check = async (
    answer: () => Promise<PoolBudget>,
    lane?: { name: string; surface: string; releaseCandidate: boolean }
  ): Promise<{ lines: string[]; funds: any }> => {
    const lines: string[] = []
    const access: any = { pool: { budget: answer }, escrow: {} }
    const funds = await openLaneFunds(
      async () => access,
      line => lines.push(line),
      lane
    )
    return { lines, funds }
  }
  const lane = { name: 'swaps', surface: 'ios-app', releaseCandidate: false }

  it('answers what the pool holds, and says what is below its floor', async () => {
    const { lines, funds } = await check(async () => budget())
    assert.deepEqual(lines, ["funds: the pool's litecoin is below its floor"])
    assert.deepEqual(
      funds.currencies.map((item: any) => item.currency),
      ['litecoin']
    )
    assert.equal(funds.lane, NO_LANE)
  })

  it('blocks a lane that ran on the surface today, but for a release candidate', async () => {
    const ran = budget({ ranToday: [{ lane: 'swaps', surface: 'ios-app' }] })
    await assert.rejects(
      check(async () => ran, lane),
      new Blocked(
        'swaps already ran on ios-app today (UTC). The return of a lease from the day before counts too. --release-candidate runs it all the same'
      )
    )
    await check(async () => ran, { ...lane, surface: 'android-app' })
    await check(async () => ran, { ...lane, name: 'sends' })
    await check(async () => ran, { ...lane, releaseCandidate: true })
    // A scenario on its own may be tried again:
    await check(async () => ran)
  })

  it('blocks when the pool cannot pay, or says nothing that fits', async () => {
    const none = { ...total, remaining: 0 }
    for (const [change, why] of [
      [{ day: none }, /nothing left to spend this day/],
      [{ month: none }, /nothing left to spend this month/],
      [{ engine: { state: 'loading' } }, /engine is loading/]
    ] as Array<[Partial<PoolBudget>, RegExp]>) {
      await assert.rejects(
        check(async () => budget(change)),
        why
      )
    }
    for (const error of [
      refusal('engine unavailable', true),
      new PoolFault('something that does not fit', {
        ...{ route: 'budget', isDown: false, mayHavePaid: false }
      })
    ]) {
      await assert.rejects(
        check(async () => {
          throw error
        }),
        { name: 'Blocked', message: error.message }
      )
    }
  })

  it('reads the three secrets, and blocks on a malformed one', async () => {
    const pin = `sha256//${Buffer.alloc(32, 7).toString('base64')}`
    const values: Record<string, string> = {
      E2E_POOL_URL: JSON.stringify({ url: 'https://pool.example.test', pin }),
      E2E_POOL_KEY: 'test-pool-client-key-0001'
    }
    const open = async (): Promise<object> =>
      await openFunds({
        secrets: {
          get: async (names: string[]) => {
            assert.equal(names.length, 3)
            return values
          },
          space: async () => TESTING_SPACE
        } as any,
        s3For: (_space, limitMs) => {
          assert.equal(limitMs, ESCROW_LIMIT_MS)
          return fakeSpaces()
        }
      })
    assert.deepEqual(Object.keys(await open()), ['pool', 'escrow'])
    values.E2E_POOL_URL = '{}'
    await assert.rejects(open(), { name: 'Blocked' })
  })
})

describe('ctx.fund', () => {
  it('escrows every wallet of the pool, and only then pays one', async () => {
    const bench = fundedBench()
    const eth = bench.peer.addWallet('wallet:ethereum')
    bench.peer.addWallet(BTC, { name: null })
    const scenario = bench.scenario()
    const { walletId, address, txid } = await bench.run(
      scenario.live.fund('litecoin', '100000')
    )
    assert.equal(bench.peer.walletOf(walletId ?? '').address, address)
    const [ask] = bench.asked.funds
    assert.deepEqual(
      { ...ask, requestId: '' },
      {
        ...{ requestId: '', currency: 'litecoin', nativeAmount: '100000' },
        ...{ address, runId: 'run-1', lane: 'funds-a' },
        ...{ scenario: 'send/coins#plain', surface: 'ios-app' }
      }
    )
    const { keys, funds } = noteOf(bench, scenario)
    assert.deepEqual(keys.map(({ walletType }) => walletType).sort(), [
      BTC,
      LTC
    ])
    assert.equal(funds[0].state, 'paid')
    assert.equal(funds[0].txid, txid)
    assert.equal(keys.find(({ n }) => n === funds[0].key)?.walletType, LTC)

    // A second one pays the same wallet, and escrows only what is new:
    bench.peer.addWallet('wallet:dogecoin')
    const again = await bench.run(scenario.live.fund('litecoin', '5000'))
    assert.equal(again.walletId, walletId)
    assert.equal(noteOf(bench, scenario).keys.length, 3)
    assert.equal(bench.keysOf(scenario.folder() ?? '').length, 3)
    assert.notEqual(bench.asked.funds[1].requestId, ask.requestId)
    assert.ok(!bench.lines.some(line => line.includes(eth)))
    checkNoKeys(bench)
  })

  it('asks for no money when the escrow does not take a key', async () => {
    const fail = (method: string, part: string) => (bench: FundedBench) => {
      const inner = bench.s3.onCall
      bench.s3.onCall = (called, name) => {
        inner(called, name)
        if (called === method && name.includes(part)) {
          throw new Error('The Space is away')
        }
      }
    }
    for (const breakIt of [
      fail('LIST', 'open/'),
      fail('PUT', 'run.json'),
      fail('PUT', 'litecoin/'),
      fail('GET', 'litecoin/')
    ]) {
      const bench = fundedBench()
      breakIt(bench)
      const scenario = bench.scenario()
      const calls: Array<() => Promise<unknown>> = [
        async () => await scenario.live.fund('litecoin', '100000'),
        async () => await scenario.live.oneRunKey('litecoin')
      ]
      for (const work of calls) {
        await assert.rejects(bench.run(work()), BlockedError)
      }
      assert.equal(bench.asked.funds.length, 0)
    }
    // A later payment, whose new wallet is not taken:
    const { bench, scenario } = await started()
    bench.peer.addWallet('wallet:dogecoin')
    fail('PUT', 'dogecoin/')(bench)
    await assert.rejects(
      bench.run(scenario.live.fund('litecoin', '1000')),
      BlockedError
    )
    await assert.rejects(
      bench.run(scenario.live.lease('litecoin')),
      BlockedError
    )
    assert.equal(bench.asked.funds.length, 1)
    assert.equal(bench.asked.leases.length, 0)
  })

  it('turns a token on first, and escrows its wallet before it is paid', async () => {
    const bench = fundedBench()
    const scenario = bench.scenario()
    bench.answers.fund = async () => {
      assert.ok(commands(bench).includes('change-enabled-token-ids'))
      assert.equal(bench.keysOf(scenario.folder() ?? '').length, 1)
      return { id: 'id', txid: 'token1', feeNative: '1', feeUsd: 0.5 }
    }
    const { walletId } = await bench.run(
      scenario.live.fund('base-usdc', '2000000')
    )
    assert.deepEqual(
      [...bench.peer.walletOf(walletId ?? '').tokens],
      [currency('base-usdc').tokenId]
    )
    assert.equal(scenario.costUsd(), 0.5)
  })

  it('needs an account of its own, which the first call fixes', async () => {
    for (const how of ['none', 'shared'] as const) {
      const bench = fundedBench()
      const { live, endScenario, folder, fault } = bench.scenario(how)
      const calls: Array<() => Promise<unknown>> = [
        async () => await live.fund('litecoin', '1'),
        async () => await live.lease('litecoin'),
        async () => {
          await live.release()
        },
        async () => await live.oneRunKey('litecoin')
      ]
      for (const work of calls) {
        await assert.rejects(bench.run(work()), /account of the scenario's own/)
      }
      await bench.run(endScenario(true))
      assert.equal(folder(), undefined)
      assert.equal(fault(), undefined)
      assert.equal(bench.objects().length, 0)
    }

    const { bench, scenario } = await started()
    const { sessionId } = { sessionId: bench.peer.signIn() }
    scenario.onAccount({ sessionId, username: 'other' } as any, false)
    await bench.run(scenario.live.fund('litecoin', '1000'))
    const used = bench.peer.calls.map(({ env }) => env.EDGE_CLI_SESSION)
    assert.ok(!used.includes(sessionId))
  })

  it('refuses what it cannot pay safely', async () => {
    const bench = fundedBench()
    const scenario = bench.scenario()
    const own = bench.peer.addWallet(LTC)
    const eth = bench.peer.addWallet('wallet:ethereum')
    const { walletId: leased } = await bench.run(
      scenario.live.lease('litecoin')
    )
    const { fund } = scenario.live
    for (const [work, why] of [
      [async () => await fund('monero', '1'), /holds no monero/],
      [async () => await fund('tron', '1'), /holds no tron/],
      [async () => await fund('xrp', '1'), /strands a reserve/],
      [async () => await fund('litecoin', '0'), /whole number above 0/],
      [
        async () => await fund('bitcoin', '1', { walletId: own }),
        /takes no bitcoin/
      ],
      [
        async () => await fund('litecoin', '1', { walletId: leased }),
        /no leased one/
      ],
      [
        async () => await fund('litecoin', '1', { walletId: eth }),
        /active wallet of the account's own/
      ],
      [
        async () =>
          await fund('litecoin', '1', { wif: 'made up', address: 'a' } as any),
        /one of this ctx.oneRunKey/
      ],
      [async () => await scenario.live.lease('tron'), /holds no tron/],
      [
        async () =>
          await scenario.live.lease('litecoin', {
            ...{ currency: 'bitcoin', nativeAmount: '1' }
          }),
        /no currency of litecoin/
      ],
      [
        async () => await scenario.live.oneRunKey('bitcoin'),
        /only for litecoin/
      ]
    ] as Array<[() => Promise<unknown>, RegExp]>) {
      await assert.rejects(bench.run(work()), why)
    }
    assert.equal(bench.asked.funds.length, 0)
  })

  it('blocks while a wallet of the pool has not loaded', async () => {
    const { bench, scenario, btc } = await started()
    // An escrowed one may be loading:
    bench.peer.walletOf(btc).isLoaded = false
    await bench.run(scenario.live.fund('litecoin', '1000'))
    const late = bench.peer.addWallet('wallet:dogecoin')
    bench.peer.walletOf(late).isLoaded = false
    await assert.rejects(
      bench.run(scenario.live.fund('litecoin', '1000')),
      /not loaded each wallet of the account.*wallet:dogecoin/
    )
    assert.equal(bench.asked.funds.length, 2)
  })

  it('notes a payment as refused only when nothing can have moved', async () => {
    const bench = fundedBench()
    const scenario = bench.scenario()
    const refused = refusal('blocked: pool budget')
    refused.failure.mayHavePaid = false
    bench.answers.fund = async () => {
      throw refused
    }
    await assert.rejects(
      bench.run(scenario.live.fund('litecoin', '1000')),
      BlockedError
    )
    const lost = refusal('unresolved')
    lost.failure.id = 'id-9'
    bench.answers.fund = async () => {
      // It was noted before it was asked for:
      assert.equal(noteOf(bench, scenario).funds[1].state, 'asked')
      throw lost
    }
    await assert.rejects(
      bench.run(scenario.live.fund('litecoin', '1000')),
      BlockedError
    )
    assert.deepEqual(
      noteOf(bench, scenario).funds.map(({ state, id }) => [state, id]),
      [
        ['refused', undefined],
        ['asked', 'id-9']
      ]
    )
  })

  it("tells the pool's own error when the note of it fails as well", async () => {
    const { bench, scenario, ltc } = await started()
    const inner = bench.s3.onCall
    bench.answers.fund = async () => {
      bench.s3.onCall = (method, name) => {
        inner(method, name)
        if (method === 'PUT') throw new Error('The Space is away')
      }
      throw refusal('unresolved')
    }
    await assert.rejects(
      bench.run(scenario.live.fund('litecoin', '5', { walletId: ltc })),
      /the fund pool answered: unresolved/
    )
    assert.ok(said(bench, 'funds: the escrow did not take open/'))
  })

  it('takes a payment that was never asked for as none', async () => {
    const bench = fundedBench()
    const scenario = bench.scenario()
    const key = await bench.run(scenario.live.oneRunKey('litecoin'))
    const inner = bench.s3.onCall
    let puts = 0
    bench.s3.onCall = (method, name) => {
      inner(method, name)
      if (method === 'PUT' && ++puts === 1) throw new Error('away')
    }
    await assert.rejects(
      bench.run(scenario.live.fund('litecoin', '9000', key)),
      /not take/
    )
    assert.deepEqual(bench.asked.funds, [])
    assert.equal(noteOf(bench, scenario).funds[0].state, 'refused')
    // So the key can still take its one payment:
    await bench.run(scenario.live.fund('litecoin', '9000', key))
    assert.equal(bench.asked.funds.length, 1)
  })

  it('is asked for in a name that the pool takes', async () => {
    const bench = fundedBench()
    const run = makeScenarioFunds({
      ...{ cli: bench.peer as any, funds: bench.funds, runId: 'run-1' },
      ...{
        scenario: `${'x'.repeat(199)}\u{1F468}x`,
        surface: 'ios-app'
      },
      ...{ say: bench.deps.say, now: bench.clock.now, sleep: bench.deps.sleep }
    })
    run.onAccount({ sessionId: bench.peer.signIn() } as any, false)
    await bench.run(run.live.fund('litecoin', '1000'))
    assert.equal(bench.asked.funds[0].scenario, `${'x'.repeat(199)}\u{1F468}`)
  })

  it('takes no call once the scenario has ended, and keeps a late answer out', async () => {
    const { bench, scenario } = await started()
    let pay = (): void => {}
    bench.answers.fund = async () => {
      await new Promise<void>(resolve => {
        pay = resolve
      })
      return { id: 'late', txid: 'late1', feeNative: '1', feeUsd: 1 }
    }
    const late = scenario.live.fund('litecoin', '1000')
    late.catch(() => {})
    await bench.clock.idle()
    await bench.run(scenario.endScenario(true))
    pay()
    await bench.run(late)
    assert.equal(noteOf(bench, scenario).funds[1].state, 'asked')
    await assert.rejects(
      bench.run(scenario.live.oneRunKey('litecoin')),
      /has ended/
    )
  })
})

describe('ctx.lease and ctx.release', () => {
  it('borrows a wallet, imports it by its key, and escrows only the others', async () => {
    const bench = fundedBench()
    bench.peer.addWallet(BTC)
    const scenario = bench.scenario()
    bench.answers.lease = async ask => {
      assert.equal(bench.keysOf(scenario.folder() ?? '').length, 1)
      return {
        ...{ leaseId: 'lease-1', walletType: 'wallet:base' },
        ...{ address: '0xAbC', importText: 'made up leased key 1 end' },
        expiresAt: '2026-12-10T13:00:00.000Z',
        topUp: { id: 'i', txid: 'top1', feeNative: '1', feeUsd: 0.25 }
      }
    }
    const topUp = { currency: 'base-usdc', nativeAmount: '500' }
    const { walletId, address } = await bench.run(
      scenario.live.lease('base', topUp)
    )
    assert.equal(address, '0xAbC')
    const [ask] = bench.asked.leases
    assert.equal(ask.ttlMinutes, 60)
    assert.equal(ask.currency, 'base-usdc')
    assert.ok(rememberedRunKeys().includes('made up leased key 1 end'))
    const imported = bench.peer.calls.find(({ args }) =>
      args.includes('--import-text=@env')
    )
    assert.ok(imported != null)
    assert.ok(!imported.args.join(' ').includes('made up leased key'))
    assert.equal(bench.peer.walletOf(walletId).tokens.size, 1)

    bench.answers.release = async () => [{ txid: 'back1', feeUsd: 0.5 }]
    await bench.run(scenario.live.release())
    await bench.run(scenario.live.release())
    assert.deepEqual(bench.asked.released, ['lease-1'])
    await bench.run(scenario.live.fund('bitcoin', '1000'))
    const { keys, leases } = noteOf(bench, scenario)
    // Bitcoin's own, which the account has twice now:
    assert.ok(keys.every(({ walletType }) => walletType === BTC))
    assert.deepEqual(leases, [
      { leaseId: 'lease-1', chain: 'base', isBack: true }
    ])
    assert.equal(scenario.costUsd(), 0.76)
    await bench.run(scenario.endScenario(true))
    assert.deepEqual(bench.asked.begun, [])
  })

  it('never escrows a leased wallet whose import gave no answer', async () => {
    const bench = fundedBench()
    const scenario = bench.scenario()
    bench.peer.onCall = async (command, args) => {
      if (!args.includes('--import-text=@env')) return
      bench.peer.addWallet(LTC, { importText: 'made up leased key 1 end' })
      throw new Error('killed')
    }
    await assert.rejects(
      bench.run(scenario.live.lease('litecoin')),
      /did not run/
    )
    bench.peer.onCall = async () => {}
    await bench.run(scenario.live.fund('bitcoin', '1000'))
    assert.deepEqual(
      noteOf(bench, scenario).keys.map(({ walletType }) => walletType),
      [BTC]
    )
    await bench.run(scenario.endScenario(false))
    assert.deepEqual(bench.asked.begun, ['lease-1'])
  })

  it('begins the return as the scenario ends, however it ended', async () => {
    for (const how of ['passed', 'failed', 'too late'] as const) {
      const bench = fundedBench()
      const scenario = bench.scenario()
      await bench.run(scenario.live.lease('litecoin'))
      const before = commands(bench).length
      bench.answers.beginRelease = async () => {
        const read = commands(bench).slice(before).includes('get-transactions')
        assert.equal(read, how !== 'too late')
      }
      if (how === 'too late') {
        bench.peer.onCall = async () => {
          await new Promise(() => {})
        }
      }
      await bench.run(scenario.endScenario(how === 'passed'))
      assert.deepEqual(bench.asked.begun, ['lease-1'])
      assert.deepEqual(bench.asked.released, [])
    }
  })

  it('waits for no pool that does not take the release', async () => {
    const bench = fundedBench()
    const scenario = bench.scenario()
    await bench.run(scenario.live.lease('litecoin'))
    bench.answers.beginRelease = async () => {
      throw refusal('busy')
    }
    await bench.run(scenario.endScenario(true))
    assert.ok(said(bench, 'a lease is still out'))
    bench.answers.beginRelease = async () => {
      await new Promise(() => {})
    }
    const other = bench.scenario()
    await bench.run(other.live.lease('litecoin'))
    assert.ok((await bench.clock.minutes(other.endScenario(true))) < 1)
    assert.ok(said(bench, 'was not sent yet'))
  })

  /** A scenario that has an own wallet and a leased one. */
  const leasing = async (): Promise<
    Awaited<ReturnType<typeof started>> & {
      send: { from: string; currency: string; amount: string }
      entries: () => Array<[string, string]>
    }
  > => {
    const start = await started()
    const { bench, scenario } = start
    // What an earlier holder sent, which the wallet shows from the start:
    let isNew = true
    bench.peer.onCall = async (command, args) => {
      const id = args.find(arg => arg.startsWith('--wallet-id='))?.slice(12)
      if (command !== 'get-transactions' || id == null || !isNew) return
      isNew = false
      const old = { from: id, currency: 'litecoin', amount: '5' }
      bench.peer.send({ ...old, txid: 'before', at: -HOURS / 60 })
    }
    const { walletId: from } = await bench.run(scenario.live.lease('litecoin'))
    return {
      ...start,
      send: { from, currency: 'litecoin', amount: '5' },
      entries: () =>
        noteOf(bench, scenario)
          .entries.map(({ txid, state }): [string, string] => [txid, state])
          .sort(([x], [y]) => (x < y ? -1 : 1))
    }
  }

  it('enters what it sent from the wallet, and nothing of another holder', async () => {
    const { bench, scenario, send, entries } = await leasing()
    bench.peer.send({ ...send, txid: 'older', at: -3 * HOURS })
    await bench.clock.pass(HOURS / 60)
    bench.peer.send({ ...send, txid: 'ours' })
    bench.peer.send({ ...send, txid: 'returned' })
    bench.answers.release = async () => [{ txid: 'returned', feeUsd: 1 }]
    await bench.run(scenario.live.release())
    bench.peer.send({ ...send, txid: 'next', at: 3 * HOURS })
    await bench.run(scenario.endScenario(true))
    assert.deepEqual(entries(), [['ours', 'waiting']])
  })

  it('holds the keys for what only a date tells from another holder', async () => {
    // A block's date, which a miner sets, is before the lease or after it:
    for (const at of [-5 * 60_000, 2 * HOURS]) {
      const { bench, scenario, send, entries } = await leasing()
      bench.peer.send({ ...send, txid: 'odd1', at })
      const minutes = await bench.clock.minutes(scenario.endScenario(true))
      // The phone's file could have told, so it was looked for:
      assert.ok(minutes > 1 && minutes <= SIGN_IN_MS / 60_000)
      assert.deepEqual(entries(), [['odd1', 'unclear']])
      assert.equal(scenario.fault(), undefined)
      assert.ok(
        said(bench, 'odd1: this litecoin transaction of a leased wallet')
      )
      const { length } = bench.pool.records
      bench.pool.otherwise = { outcome: 'recovered' }
      await bench.home(scenario.folder() ?? '')
      // The ledger never gets it, and the keys stay for 72 hours:
      assert.equal(bench.pool.records.length, length)
      assert.equal(bench.keysOf(scenario.folder() ?? '').length, 2)
      assert.ok(said(bench, 'stays under open/: its keys are held until'))
    }
  })

  /** Has an earlier holder's transactions come as the wallet syncs. */
  const withHistory = (bench: FundedBench): void => {
    bench.peer.onCall = async () => {
      const wallet = [...bench.peer.wallets.values()].find(
        ({ name, rows }) => name === 'Leased' && rows.size === 0
      )
      if (wallet == null) return
      const old = { from: wallet.walletId, currency: 'litecoin', amount: '5' }
      bench.peer.send({ ...old, txid: 'block1', at: -HOURS / 2 })
      bench.peer.send({ ...old, txid: 'pending1', at: 10, inBlock: false })
    }
  }

  it('hands a wallet over once it has synced, and knows all that it had before', async () => {
    const { bench, scenario } = await started()
    withHistory(bench)
    bench.peer.syncMs = 60_000
    const lease = scenario.live.lease('litecoin')
    const took = await bench.clock.minutes(lease)
    assert.ok(took >= 1 && took < 1.1, String(took))
    const { walletId: from } = await lease
    bench.peer.send({ from, currency: 'litecoin', amount: '5', txid: 'ours' })
    assert.ok((await bench.clock.minutes(scenario.endScenario(true))) < 2.1)
    assert.deepEqual(
      noteOf(bench, scenario).entries.map(({ txid }) => txid),
      ['ours']
    )
    assert.equal(scenario.fault(), undefined)
  })

  it('blocks when a wallet does not sync, and takes nothing in it for its own', async () => {
    const { bench, scenario } = await started()
    withHistory(bench)
    bench.peer.syncMs = Infinity
    const from = bench.clock.now().getTime()
    await assert.rejects(
      bench.run(scenario.live.lease('litecoin')),
      (error: Error) =>
        error instanceof BlockedError &&
        error.message.startsWith(
          'the peer did not sync the leased litecoin wallet in 5 minutes'
        )
    )
    assert.ok(bench.clock.now().getTime() - from < LEASE_SYNC_MS + 5000)
    // It syncs only now:
    for (const wallet of bench.peer.wallets.values()) wallet.syncsAt = 0
    await bench.run(scenario.endScenario(false))
    assert.deepEqual(
      noteOf(bench, scenario).entries.map(({ txid, state }) => [txid, state]),
      [
        ['block1', 'unclear'],
        ['pending1', 'unclear']
      ]
    )
    assert.deepEqual(bench.asked.begun, ['lease-1'])
  })

  it('keeps a transaction of its own when a block dates it before the lease', async () => {
    const { bench, scenario, send, entries } = await leasing()
    bench.peer.send({ ...send, txid: 'ours', inBlock: false })
    const row = bench.peer
      .walletOf(send.from)
      .rows.get('')!
      .find(({ txid }) => txid === 'ours')!
    bench.peer.onCall = async command => {
      if (command !== 'login-with-password') return
      row.date = bench.clock.now().getTime() / 1000 - 1800
      row.blockHeight = 100
    }
    await bench.run(scenario.endScenario(true))
    assert.ok(commands(bench).includes('login-with-password'))
    assert.deepEqual(entries(), [['ours', 'waiting']])
  })

  it('gives a wallet back that is lent after the scenario was stopped', async () => {
    const { bench, scenario } = await started()
    await bench.run(scenario.live.lease('litecoin'))
    let answer = (): void => {}
    const inner = bench.client.lease
    bench.client.lease = async ask => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return await inner(ask)
    }
    const late = scenario.live.lease('litecoin')
    const refused = assert.rejects(late, /the scenario has ended/)
    await bench.clock.idle()
    scenario.stop()
    answer()
    await bench.run(refused)
    // The one before it stays until its wallet was read:
    assert.deepEqual(bench.asked.begun, ['lease-2'])
    // And the way home asks for both:
    assert.deepEqual(
      noteOf(bench, scenario).leases.map(({ leaseId }) => leaseId),
      ['lease-1', 'lease-2']
    )
    await bench.run(scenario.endScenario(false))
    assert.deepEqual(bench.asked.begun, ['lease-2', 'lease-1'])
  })

  it('gives such a wallet back also while the Space does not answer', async () => {
    const { bench, scenario } = await started()
    bench.answers.lease = async () => {
      await bench.deps.sleep(60_000)
      return undefined as any
    }
    scenario.live.lease('litecoin').catch(() => {})
    await bench.clock.pass(50_000)
    scenario.stop()
    bench.s3.putObject = async () => {
      await new Promise(() => {})
    }
    await bench.clock.pass(11_000)
    assert.deepEqual(bench.asked.begun, ['lease-1'])
  })

  it('gives the wallets back also when run.json cannot be written', async () => {
    // With no new sign-in, and with one:
    for (const isAnew of [false, true]) {
      const { bench, scenario, ltc } = await started()
      await bench.run(scenario.live.lease('litecoin'))
      if (isAnew) {
        bench.peer.send({
          ...{ from: ltc, currency: 'litecoin', amount: '5', txid: 'odd1' }
        })
      }
      bench.s3.putObject = async () => {
        await new Promise(() => {})
      }
      scenario.endScenario(true).catch(() => {})
      await bench.clock.pass(isAnew ? SIGN_IN_MS + 1000 : 1000)
      assert.deepEqual(bench.asked.begun, ['lease-1'])
    }
  })

  it('leaves the cost of a return that is answered after the end to the way home', async () => {
    const { bench, scenario } = await started()
    await bench.run(scenario.live.lease('litecoin'))
    const before = scenario.costUsd()
    let answer = (): void => {}
    bench.answers.release = async () => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return [{ txid: 'back1', feeUsd: 0.5 }]
    }
    const late = scenario.live.release()
    await bench.clock.idle()
    await bench.run(scenario.endScenario(true))
    answer()
    await bench.run(late)
    assert.equal(scenario.costUsd(), before)
    bench.answers.release = async () => [{ txid: 'back1', feeUsd: 0.5 }]
    const costs = await bench.home(scenario.folder() ?? '')
    assert.equal(costs.get(scenario.folder() ?? '')?.costUsd, 0.5)
  })

  it('takes what the phone saved as its own, whatever date it has', async () => {
    const { bench, scenario, btc, send, entries } = await leasing()
    bench.peer.send({
      ...{ ...send, txid: 'swap1', at: -5 * 60_000, pushed: 0 },
      file: swapOf('litecoin', 'bitcoin', btc)
    })
    await bench.run(scenario.endScenario(true))
    assert.deepEqual(entries(), [['swap1', 'waiting']])
    assert.equal(noteOf(bench, scenario).entries[0].kind, 'swap')

    const plain = await leasing()
    const [own] = plain.bench.peer.wallets.values()
    plain.bench.peer.send({
      ...{ ...plain.send, txid: 'send1', at: -5 * 60_000 },
      file: { spendTargets: [{ publicAddress: own.address }] }
    })
    await plain.bench.run(plain.scenario.endScenario(true))
    assert.deepEqual(plain.entries(), [['send1', 'waiting']])
    assert.equal(noteOf(plain.bench, plain.scenario).entries[0].explained, true)
  })

  it('goes by the end of the lease when nobody gave the wallet back', async () => {
    const { bench, scenario, send, entries } = await leasing()
    bench.peer.send({ ...send, txid: 'ours' })
    await bench.clock.pass(4 * HOURS)
    // The pool took it back after an hour, and lent it on:
    bench.peer.send({ ...send, txid: 'next1' })
    bench.peer.send({ ...send, txid: 'next2', inBlock: false })
    await bench.run(scenario.endScenario(true))
    assert.deepEqual(entries(), [['ours', 'waiting']])
  })

  it('gives all wallets back at once, and tells of one that fails', async () => {
    const { bench, scenario } = await started()
    for (let i = 0; i < 3; ++i) await bench.run(scenario.live.lease('litecoin'))
    bench.answers.release = async leaseId => {
      await bench.deps.sleep(20 * 60_000)
      if (leaseId === 'lease-1') throw refusal('unresolved')
      return []
    }
    const from = bench.clock.now().getTime()
    await assert.rejects(bench.run(scenario.live.release()), /unresolved/)
    assert.equal(bench.clock.now().getTime() - from, 20 * 60_000)
    assert.deepEqual(bench.asked.released, ['lease-1', 'lease-2', 'lease-3'])
    assert.deepEqual(
      noteOf(bench, scenario).leases.map(({ isBack }) => isBack),
      [undefined, true, true]
    )
    await bench.run(scenario.endScenario(true))
    assert.deepEqual(bench.asked.begun, ['lease-1'])
  })

  it('begins each return once, also when a signal and the end both ask', async () => {
    const { bench, scenario } = await started()
    await bench.run(scenario.live.lease('litecoin'))
    bench.answers.beginRelease = async () => {
      await new Promise(() => {})
    }
    assert.ok((await bench.clock.minutes(scenario.beginReturns())) < 1)
    bench.answers.beginRelease = undefined
    await bench.run(scenario.live.lease('litecoin'))
    await bench.run(
      Promise.all([scenario.beginReturns(), scenario.endScenario(false)])
    )
    assert.deepEqual(bench.asked.begun, ['lease-2'])
  })

  it('is asked for no more once the scenario has ended, and is named', async () => {
    const { bench, scenario } = await started()
    let goOn = (): void => {}
    let answer = (): void => {}
    const inner = bench.client.lease
    bench.client.lease = async (ask, check) => {
      goOn = check ?? goOn
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return await inner(ask)
    }
    const late = scenario.live.lease('litecoin')
    const refused = assert.rejects(late, /the scenario has ended/)
    await bench.clock.idle()
    goOn()
    await bench.run(scenario.endScenario(true))
    assert.throws(goOn, /the scenario has ended/)
    assert.equal(
      scenario.fault(),
      'funds: a lease on litecoin had no answer as the scenario ended: the spec has to await each ctx.lease'
    )
    assert.deepEqual(bench.asked.begun, [])
    const before = commands(bench).length
    // One that the service had already goes back at once, and is never used:
    answer()
    await bench.run(refused)
    assert.deepEqual(bench.asked.begun, ['lease-1'])
    assert.deepEqual(noteOf(bench, scenario).leases, [])
    assert.equal(commands(bench).length, before)
  })
})

describe('ctx.oneRunKey', () => {
  it('escrows the key before anybody has it, and takes one payment', async () => {
    const bench = fundedBench()
    const scenario = bench.scenario()
    const key = await bench.run(scenario.live.oneRunKey('litecoin'))
    assert.ok(rememberedRunKeys().includes(key.wif))
    const [file] = bench.keysOf(scenario.folder() ?? '')
    assert.match(file, /litecoin\/1-One-run%20key\.json$/)
    const [noted] = noteOf(bench, scenario).keys
    assert.deepEqual([noted.kind, noted.address], ['wif', key.address])

    const refused = refusal('blocked: pool funds')
    refused.failure.mayHavePaid = false
    bench.answers.fund = async () => {
      throw refused
    }
    await assert.rejects(bench.run(scenario.live.fund('litecoin', '9000', key)))
    bench.answers.fund = undefined
    const paid = await bench.run(scenario.live.fund('litecoin', '9000', key))
    assert.equal(paid.walletId, undefined)
    assert.equal(paid.address, key.address)
    await assert.rejects(
      bench.run(scenario.live.fund('litecoin', '9000', key)),
      /takes one payment/
    )
    await assert.rejects(
      bench.run(scenario.live.fund('bitcoin', '9000', key)),
      /takes no bitcoin/
    )
    checkNoKeys(bench)
  })

  it('waits until the sweep is in a block, and notes it', async () => {
    const { bench, scenario, ltc } = await started()
    const key = await bench.run(scenario.live.oneRunKey('litecoin'))
    await bench.run(scenario.live.fund('litecoin', '9000', key))
    const work = key.swept(ltc, 'sweep1')
    await bench.clock.pass(10_000)
    bench.peer.receive(ltc, 'litecoin', '8000', 'sweep1', {
      ...{ fee: '1000', inBlock: false }
    })
    await bench.clock.pass(10_000)
    const sweepOf = (): unknown =>
      noteOf(bench, scenario).keys.find(({ kind }) => kind === 'wif')?.sweep
    assert.deepEqual(sweepOf(), { txid: 'sweep1', inBlock: false })
    const row = bench.peer.walletOf(ltc).rows.get('')?.at(-1)
    assert.ok(row != null)
    row.blockHeight = 200
    await bench.run(work)
    assert.deepEqual(sweepOf(), { txid: 'sweep1', inBlock: true })

    // Nor is it another key's, whose own sweep may be in no block:
    const second = await bench.run(scenario.live.oneRunKey('litecoin'))
    await bench.run(scenario.live.fund('litecoin', '9000', second))
    await assert.rejects(
      bench.run(second.swept(ltc, 'sweep1')),
      /is the sweep of another one-run key already/
    )
    assert.equal(noteOf(bench, scenario).keys.at(-1)?.sweep, undefined)

    // A payment of the pool's is no sweep, and one that never comes ends:
    await assert.rejects(
      bench.run(key.swept(ltc, 'fund1')),
      /no payment of the/
    )
    await assert.rejects(
      bench.run(key.swept(ltc, 'never')),
      /no block of litecoin/
    )

    await bench.run(scenario.endScenario(true))
    const { entries } = noteOf(bench, scenario)
    assert.deepEqual(
      entries.map(({ kind, txid, nativeAmount, feeNative }) => [
        ...[kind, txid, nativeAmount, feeNative]
      ]),
      [['send', 'sweep1', '8000', '1000']]
    )
    assert.equal(scenario.fault(), undefined)
  })

  it('takes no sweep into a leased wallet, or of more than the key had', async () => {
    const { bench, scenario, ltc } = await started()
    const { walletId } = await bench.run(scenario.live.lease('litecoin'))
    // The lease reads what was there, and not the whole history:
    const { args } = bench.peer.calls.at(-1)!
    assert.equal(args[0], 'get-transactions')
    assert.ok(args.includes('--start-date=2026-12-10T10:00:00.000Z'))
    const key = await bench.run(scenario.live.oneRunKey('litecoin'))
    bench.peer.receive(ltc, 'litecoin', '8000', 'in1')
    // Nothing was paid to it yet:
    await assert.rejects(
      bench.run(key.swept(ltc, 'in1')),
      /less than what the key/
    )
    await bench.run(scenario.live.fund('litecoin', '9000', key))
    bench.peer.receive(walletId, 'litecoin', '8000', 'in2')
    await assert.rejects(bench.run(key.swept(walletId, 'in2')), /no leased one/)
    bench.peer.receive(ltc, 'litecoin', '9000', 'in3')
    await assert.rejects(
      bench.run(key.swept(ltc, 'in3')),
      /less than what the key/
    )
    assert.equal(noteOf(bench, scenario).keys.at(-1)?.sweep, undefined)
    await bench.run(key.swept(ltc, 'in1'))
  })
})

describe('the end of a scenario', () => {
  it('enters each transaction once, and lets a passed folder go', async () => {
    const { bench, scenario, ltc, btc } = await started()
    const other = bench.peer.addWallet(LTC)
    const base = bench.peer.addWallet('wallet:base')
    await bench.run(scenario.live.fund('base', '1000'))
    bench.peer.send({
      ...{ from: ltc, to: other, currency: 'litecoin', amount: '500' },
      ...{ txid: 'move1', fee: '7' }
    })
    bench.peer.send({
      ...{ from: base, currency: 'base-usdc', amount: '20', txid: 'token1' },
      file: {
        spendTargets: [{ publicAddress: bench.peer.walletOf(base).address }]
      }
    })
    bench.peer.send({
      ...{ from: ltc, currency: 'litecoin', amount: '1000', txid: 'swap1' },
      file: swapOf('litecoin', 'bitcoin', btc)
    })
    bench.peer.receive(btc, 'bitcoin', '880', 'payout1', { at: 60_000 })
    await bench.run(scenario.endScenario(true))

    assert.equal(scenario.fault(), undefined)
    const note = noteOf(bench, scenario)
    assert.equal(note.ended?.passed, true)
    const entries = [...note.entries].sort((x, y) => (x.txid < y.txid ? -1 : 1))
    assert.deepEqual(
      entries.map(({ date, ...entry }) => entry),
      [
        {
          ...{ kind: 'send', currency: 'litecoin', nativeAmount: '500' },
          ...{ txid: 'move1', feeNative: '7' },
          ...{ state: 'waiting', inBlock: true, explained: true }
        },
        {
          ...{ kind: 'swap', currency: 'litecoin', nativeAmount: '1000' },
          ...{ txid: 'swap1', feeNative: '10' },
          received: { currency: 'bitcoin', nativeAmount: '880' },
          ...{ state: 'waiting', inBlock: true, payoutSeen: true }
        },
        {
          ...{ kind: 'send', currency: 'base-usdc', nativeAmount: '20' },
          ...{ txid: 'token1', feeNative: '10' },
          ...{ state: 'waiting', inBlock: true, explained: true }
        }
      ]
    )
    assert.ok(!commands(bench).includes('logout'))
    bench.pool.otherwise = { outcome: 'recovered' }
    const before = scenario.costUsd()
    const costs = await bench.home(scenario.folder() ?? '')
    assert.deepEqual(bench.objects(), [
      `swept/${scenario.folder() ?? ''}/run.json`
    ])
    assert.equal(bench.pool.records.length, 3)
    assert.equal(costs.get(scenario.folder() ?? '')?.costUsd, 2.25)
    assert.equal(before, 0.02)
    checkNoKeys(bench)
  })

  it('holds the keys of a passed scenario for a swap that was not paid out', async () => {
    for (const isRefund of [false, true]) {
      const { bench, scenario, ltc, btc } = await started()
      bench.peer.send({
        ...{ from: ltc, currency: 'litecoin', amount: '1000', txid: 'swap1' },
        file: swapOf('litecoin', 'bitcoin', btc)
      })
      if (isRefund)
        bench.peer.receive(ltc, 'litecoin', '990', 'refund1', { at: 9 })
      await bench.run(scenario.endScenario(true))
      const { entries, ended } = noteOf(bench, scenario)
      assert.equal(entries[0].payoutSeen, false)
      assert.deepEqual(entries[0].received, {
        ...{ currency: 'bitcoin', nativeAmount: '900' }
      })
      assert.equal(ended?.passed, true)
      await bench.home(scenario.folder() ?? '')
      assert.equal(bench.keysOf(scenario.folder() ?? '').length, 2)
      assert.ok(said(bench, 'stays under open/: its keys are held until'))
      assert.ok(said(bench, 'swap1'))
    }
  })

  it('holds the keys for a send of its own that no block had', async () => {
    // Shown by both wallets, and by the one that sent it alone:
    for (const isShown of [true, false]) {
      const { bench, scenario, ltc } = await started()
      const to = bench.peer.addWallet(LTC)
      await bench.run(scenario.live.fund('litecoin', '1000', { walletId: ltc }))
      const { address } = bench.peer.walletOf(to)
      bench.peer.send({
        ...{ from: ltc, to: isShown ? to : undefined, inBlock: false },
        ...{ currency: 'litecoin', amount: '90000', txid: 'send1' },
        file: { spendTargets: [{ publicAddress: address }] }
      })
      await bench.run(scenario.endScenario(true))
      const [entry] = noteOf(bench, scenario).entries
      assert.deepEqual([entry.explained, entry.inBlock], [true, false])
      assert.equal(scenario.fault(), undefined)
      await bench.home(scenario.folder() ?? '')
      // What is there comes home at once, and its keys go later:
      assert.equal(bench.pool.recovers.length, 1)
      assert.equal(bench.keysOf(scenario.folder() ?? '').length, 3)
      assert.ok(said(bench, 'are held until 2026-12-13T12:'))
      assert.ok(said(bench, '(send1 was seen in no block)'))
    }
  })

  it('takes a send as in a block once one of its wallets shows it there', async () => {
    const { bench, scenario, ltc } = await started()
    const to = bench.peer.addWallet(LTC)
    await bench.run(scenario.live.fund('litecoin', '1000', { walletId: ltc }))
    bench.peer.send({
      ...{ from: ltc, to, inBlock: false },
      ...{ currency: 'litecoin', amount: '90000', txid: 'send1' }
    })
    bench.peer.walletOf(to).rows.get('')![0].blockHeight = 100
    await bench.run(scenario.endScenario(true))
    bench.pool.otherwise = { outcome: 'recovered' }
    await bench.home(scenario.folder() ?? '')
    assert.deepEqual(bench.keysOf(scenario.folder() ?? ''), [])
  })

  it('holds the keys when a paid wallet is empty and showed nothing that left', async () => {
    const { bench, scenario, ltc } = await started()
    await bench.run(scenario.endScenario(true))
    // The peer learns of it only now:
    bench.peer.send({
      ...{ from: ltc, currency: 'litecoin', amount: '90000', txid: 'swap1' }
    })
    await bench.home(scenario.folder() ?? '')
    assert.equal(bench.keysOf(scenario.folder() ?? '').length, 2)
    assert.ok(
      said(bench, 'key 1 got more than came home or was seen to leave it'),
      bench.lines.join('\n')
    )
  })

  it('is not put off by another transaction that left the wallet', async () => {
    // A small send of a wallet that a swap then emptied:
    const { bench, scenario, ltc } = await started()
    const to = bench.peer.addWallet(LTC)
    await bench.run(scenario.live.fund('litecoin', '1000', { walletId: ltc }))
    bench.peer.send({
      ...{ from: ltc, to, currency: 'litecoin', amount: '100', txid: 'send1' }
    })
    await bench.run(scenario.endScenario(true))
    assert.deepEqual(
      noteOf(bench, scenario).keys.map(({ left }) => left),
      [{ litecoin: '110' }, undefined, { litecoin: '-100' }]
    )
    await bench.home(scenario.folder() ?? '')
    assert.equal(bench.keysOf(scenario.folder() ?? '').length, 3)

    // The approval of a token that a swap then takes:
    const other = fundedBench()
    const base = other.peer.addWallet('wallet:base')
    const second = other.scenario()
    await other.run(second.live.fund('base-usdc', '5000', { walletId: base }))
    other.peer.send({
      ...{ from: base, currency: 'base', amount: '0', fee: '5' },
      ...{ txid: 'approve1', file: saved('tokenApproval') }
    })
    await other.run(second.endScenario(true))
    assert.deepEqual(noteOf(other, second).keys[0].left, { base: '5' })
    await other.home(second.folder() ?? '')
    assert.equal(other.keysOf(second.folder() ?? '').length, 1)
    for (const { lines } of [bench, other]) {
      const why = 'key 1 got more than came home or was seen to leave it'
      assert.ok(lines.some(line => line.includes(why)))
    }
  })

  it('is a fault of the spec also when that payment is its first use of funds', async () => {
    const why =
      'funds: a payment of litecoin had no answer as the scenario ended: the spec has to await each ctx.fund'
    // The folder is being opened as the scenario ends, or is not begun yet:
    for (const isOpening of [true, false]) {
      const bench = fundedBench()
      const ltc = bench.peer.addWallet(LTC)
      const scenario = bench.scenario()
      const list = bench.s3.listObjects.bind(bench.s3)
      bench.s3.listObjects = async (...args) => {
        await bench.deps.sleep(300)
        return await list(...args)
      }
      const late = scenario.live.fund('litecoin', '1000', { walletId: ltc })
      const refused = assert.rejects(late, /the scenario has ended/)
      if (isOpening) await bench.clock.idle()
      await bench.run(scenario.endScenario(true))
      await bench.run(refused)
      assert.equal(scenario.fault(), why)
      assert.deepEqual(bench.asked.funds, [])
      // Nobody is told of that folder, so it is done by itself:
      assert.equal(scenario.folder(), undefined)
      const objects = bench.objects()
      assert.equal(objects.length, isOpening ? 1 : 0)
      assert.ok(objects.every(name => /^swept\/.*\/run\.json$/.test(name)))
    }
  })

  it('is a fault of a spec that did not await a payment, and asks for it no more', async () => {
    const { bench, scenario, btc } = await started()
    let goOn = (): void => {}
    let answer = (): void => {}
    const inner = bench.client.fund
    bench.client.fund = async (ask, check) => {
      goOn = check ?? goOn
      return await inner(ask)
    }
    bench.answers.fund = async () => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return { id: 'late', txid: 'late1', feeNative: '1', feeUsd: 1 }
    }
    const late = scenario.live.fund('bitcoin', '5000', { walletId: btc })
    await bench.clock.idle()
    goOn()
    await bench.run(scenario.endScenario(true))
    assert.throws(goOn, /the scenario has ended/)
    assert.equal(
      scenario.fault(),
      'funds: a payment of bitcoin had no answer as the scenario ended: the spec has to await each ctx.fund'
    )
    assert.equal(noteOf(bench, scenario).ended?.passed, false)
    await bench.home(scenario.folder() ?? '')
    assert.equal(bench.keysOf(scenario.folder() ?? '').length, 2)
    answer()
    await bench.run(late)

    // One that failed was answered:
    const other = await started()
    other.bench.answers.fund = async () => {
      throw refusal('unresolved')
    }
    await assert.rejects(
      other.bench.run(other.scenario.live.fund('litecoin', '1000'))
    )
    await other.bench.run(other.scenario.endScenario(true))
    assert.equal(other.scenario.fault(), undefined)
  })

  it('asks for nothing new once it is stopped, and notes a payment that is made', async () => {
    const { bench, scenario, ltc } = await started()
    let goOn = (): void => {}
    let answer = (): void => {}
    const inner = bench.client.fund
    bench.client.fund = async (ask, check) => {
      goOn = check ?? goOn
      return await inner(ask)
    }
    bench.answers.fund = async () => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return { id: 'late', txid: 'late1', feeNative: '1', feeUsd: 1 }
    }
    const late = scenario.live.fund('litecoin', '5000', { walletId: ltc })
    await bench.clock.idle()
    goOn()
    scenario.stop()
    assert.throws(goOn, /the scenario has ended/)
    const calls: Array<() => Promise<unknown>> = [
      async () => await scenario.live.fund('litecoin', '1', { walletId: ltc }),
      async () => await scenario.live.lease('litecoin'),
      async () => await scenario.live.oneRunKey('litecoin')
    ]
    for (const work of calls) {
      await assert.rejects(bench.run(work()), /the scenario has ended/)
    }
    answer()
    await bench.run(late)
    const { funds } = noteOf(bench, scenario)
    assert.deepEqual(
      funds.map(({ state, txid }) => [state, txid]),
      [
        ['paid', 'fund1'],
        ['paid', 'late1']
      ]
    )
    assert.equal(bench.asked.leases.length, 0)
  })

  it('is a fault of a spec whose payment failed because of the stop', async () => {
    const { bench, scenario, ltc } = await started()
    bench.client.fund = async (_ask, goOn) => {
      for (;;) {
        goOn?.()
        await bench.deps.sleep(60_000)
      }
    }
    const late = scenario.live.fund('litecoin', '5000', { walletId: ltc })
    const refused = assert.rejects(late, /the scenario has ended/)
    await bench.clock.idle()
    scenario.stop()
    await bench.run(refused)
    await bench.run(scenario.endScenario(true))
    assert.match(
      scenario.fault() ?? '',
      /^funds: a payment of litecoin had no answer as the scenario ended/
    )
    assert.equal(noteOf(bench, scenario).ended?.passed, false)
  })

  it('leaves no folder open that opens between the stop and the end', async () => {
    const bench = fundedBench()
    const ltc = bench.peer.addWallet(LTC)
    const scenario = bench.scenario()
    const list = bench.s3.listObjects.bind(bench.s3)
    bench.s3.listObjects = async (...args) => {
      await bench.deps.sleep(300)
      return await list(...args)
    }
    const late = scenario.live.fund('litecoin', '1000', { walletId: ltc })
    const refused = assert.rejects(late, /the scenario has ended/)
    await bench.clock.idle()
    scenario.stop()
    await bench.run(refused)
    await bench.run(scenario.endScenario(true))
    assert.match(scenario.fault() ?? '', /a payment of litecoin had no answer/)
    const objects = bench.objects()
    assert.equal(objects.length, 1)
    assert.match(objects[0], /^swept\/.*\/run\.json$/)
  })

  it('names what nothing explains also when run.json cannot be written', async () => {
    const { bench, scenario, ltc } = await started()
    bench.peer.send({
      ...{ from: ltc, currency: 'litecoin', amount: '5', txid: 'odd1' }
    })
    const inner = bench.s3.onCall
    bench.s3.onCall = (method, name) => {
      inner(method, name)
      if (method === 'PUT') throw new Error('The Space is away')
    }
    await bench.run(scenario.endScenario(true))
    assert.ok(said(bench, 'funds: odd1: nothing explains this litecoin'))
  })

  it('takes one incoming payment for one swap only', async () => {
    const { bench, scenario, ltc, btc } = await started()
    const swap = { from: ltc, currency: 'litecoin', amount: '1000' }
    const file = swapOf('litecoin', 'bitcoin', btc)
    bench.peer.send({ ...swap, file, txid: 'swap1' })
    bench.peer.send({ ...swap, file, txid: 'swap2', at: 1000 })
    bench.peer.receive(btc, 'bitcoin', '880', 'payout1', { at: 2000 })
    await bench.run(scenario.endScenario(true))
    assert.deepEqual(
      noteOf(bench, scenario).entries.map(({ txid, payoutSeen }) => [
        txid,
        payoutSeen
      ]),
      [
        ['swap1', true],
        ['swap2', false]
      ]
    )
  })

  it('takes nothing for a payout that may be something else', async () => {
    // Beside a transaction that nothing explains, and beside a payment of the
    // pool's that nobody knows the txid of:
    for (const isLost of [false, true]) {
      const { bench, scenario, ltc, btc } = await started()
      bench.peer.send({
        ...{ from: ltc, currency: 'litecoin', amount: '1000', txid: 'swap1' },
        file: swapOf('litecoin', 'bitcoin', btc)
      })
      bench.peer.receive(btc, 'bitcoin', '880', 'payout1', { at: 9 })
      if (isLost) {
        bench.answers.fund = async () => {
          throw refusal('unresolved')
        }
        const lost = scenario.live.fund('bitcoin', '880', { walletId: btc })
        await assert.rejects(bench.run(lost), BlockedError)
      } else {
        bench.peer.send({
          ...{ from: ltc, currency: 'litecoin', amount: '5', txid: 'odd1' },
          file: saved('stake')
        })
      }
      await bench.run(scenario.endScenario(true))
      const swap = noteOf(bench, scenario).entries.find(
        ({ txid }) => txid === 'swap1'
      )
      assert.equal(swap?.payoutSeen, false)
    }
  })

  it('knows what a transaction was that explains itself, and holds any other', async () => {
    const outside = { spendTargets: [{ publicAddress: 'Outside' }] }
    const held: Array<[string, object | undefined, boolean]> = [
      ['a plain send outside', outside, false],
      ['an empty list', { spendTargets: [] }, false],
      ['swapSend', saved('swapSend'), true],
      ['stake', saved('stake'), true],
      ['fiat', saved('fiat'), true],
      ['giftCard', saved('giftCard'), true],
      ['notKnownYet', saved('notKnownYet'), true],
      // One with which more than the fee left:
      ['tokenApproval', saved('tokenApproval'), true]
    ]
    for (const [name, file, isMissing] of held) {
      const { bench, scenario, ltc } = await started()
      bench.peer.send({
        ...{ from: ltc, currency: 'litecoin', amount: '5', txid: 'odd1' },
        file
      })
      await bench.run(scenario.endScenario(true))
      const [entry] = noteOf(bench, scenario).entries
      assert.equal(entry.kind, 'send', name)
      assert.equal(entry.explained, false, name)
      assert.equal(scenario.fault(), undefined, name)
      if (isMissing) {
        assert.equal(entry.savedType, name)
        assert.equal(entry.spreadMissing, true)
        assert.ok(said(bench, `is a ${name}, entered as a send: its spread`))
      }
      // An empty list is no file. The new sign-ins find that file as well:
      if (name !== 'an empty list') {
        assert.ok(!commands(bench).includes('logout'), name)
      }
      await bench.home(scenario.folder() ?? '')
      assert.equal(bench.keysOf(scenario.folder() ?? '').length, 2, name)
      assert.ok(said(bench, 'The keys are held until 2026-12-13T12:'), name)
    }

    const { bench, scenario, ltc } = await started()
    bench.peer.send({
      ...{ from: ltc, currency: 'litecoin', amount: '0', txid: 'approve1' },
      file: saved('tokenApproval')
    })
    await bench.run(scenario.endScenario(true))
    assert.equal(noteOf(bench, scenario).entries[0].explained, true)
    bench.pool.otherwise = { outcome: 'recovered' }
    await bench.home(scenario.folder() ?? '')
    assert.deepEqual(bench.keysOf(scenario.folder() ?? ''), [])
  })

  it('holds a send to a one-run key', async () => {
    const { bench, scenario, ltc } = await started()
    const { address } = await bench.run(scenario.live.oneRunKey('litecoin'))
    bench.peer.send({
      ...{ from: ltc, currency: 'litecoin', amount: '5', txid: 'odd1' },
      file: { spendTargets: [{ publicAddress: address }] }
    })
    await bench.run(scenario.endScenario(true))
    assert.equal(noteOf(bench, scenario).entries[0].explained, false)
  })

  it('enters what the pool does not hold as a send, and says what is missing', async () => {
    const { bench, scenario, btc } = await started()
    const sol = bench.peer.addWallet('wallet:solana')
    await bench.run(scenario.live.fund('solana', '10'))
    const send = { from: sol, currency: 'solana-usdc', amount: '30' }
    bench.peer.send({
      ...{ ...send, txid: 'token1' },
      file: {
        spendTargets: [{ publicAddress: bench.peer.walletOf(sol).address }]
      }
    })
    bench.peer.send({
      ...{ ...send, txid: 'swap1' },
      file: swapOf('solana-usdc', 'bitcoin', btc)
    })
    await bench.run(scenario.endScenario(true))
    const entries = new Map(
      noteOf(bench, scenario).entries.map(entry => [entry.txid, entry])
    )
    for (const txid of ['token1', 'swap1']) {
      const entry = entries.get(txid)
      assert.equal(entry?.kind, 'send')
      assert.equal(entry?.currency, 'solana')
      assert.equal(entry?.nativeAmount, '0')
      assert.equal(entry?.feeNative, '10')
    }
    assert.equal(entries.get('token1')?.explained, true)
    assert.equal(entries.get('swap1')?.explained, false)
    assert.equal(entries.get('swap1')?.spreadMissing, true)
    assert.ok(said(bench, 'swap1: this solana transaction is a swap'))
  })
})

describe('a one-run key that the spec did not call swept for', () => {
  const swept = async (): Promise<
    Awaited<ReturnType<typeof started>> & { sweep: () => unknown }
  > => {
    const start = await started()
    const { bench, scenario, ltc } = start
    const key = await bench.run(scenario.live.oneRunKey('litecoin'))
    await bench.run(scenario.live.fund('litecoin', '9000', key))
    bench.peer.receive(ltc, 'litecoin', '8000', 'in1', { fee: '1000' })
    const sweep = (): unknown =>
      noteOf(bench, scenario).keys.find(({ kind }) => kind === 'wif')?.sweep
    return { ...start, sweep }
  }

  it('notes the one incoming payment that can be nothing else', async () => {
    const { bench, scenario, sweep } = await swept()
    await bench.run(scenario.endScenario(true))
    assert.deepEqual(sweep(), { txid: 'in1', inBlock: true })
    assert.equal(noteOf(bench, scenario).entries[0].feeNative, '1000')
    const wif = bench.secretOf(await bench.load(scenario.folder() ?? ''), 3)
    bench.pool.words.set(wif, [{ outcome: 'empty' }])
    bench.pool.otherwise = { outcome: 'recovered' }
    await bench.home(scenario.folder() ?? '')
    assert.deepEqual(bench.keysOf(scenario.folder() ?? ''), [])
  })

  it('notes nothing beside what it could be instead', async () => {
    const { bench, scenario, ltc, btc, sweep } = await swept()
    const swap = { currency: 'litecoin', amount: '100', txid: 'swap1' }
    bench.peer.send({
      ...{ ...swap, from: ltc },
      file: swapOf('litecoin', 'bitcoin', btc)
    })
    await bench.run(scenario.endScenario(true))
    assert.equal(sweep(), undefined)
    assert.ok(said(bench, "may be the phone's sweep of a litecoin key"))
    await bench.home(scenario.folder() ?? '')
    assert.equal(bench.keysOf(scenario.folder() ?? '').length, 3)

    const two = await swept()
    const key = await two.bench.run(two.scenario.live.oneRunKey('litecoin'))
    await two.bench.run(two.scenario.live.fund('litecoin', '9000', key))
    await two.bench.run(two.scenario.endScenario(true))
    assert.equal(two.sweep(), undefined)

    const more = await swept()
    more.bench.peer.receive(more.ltc, 'litecoin', '1', 'in2')
    await more.bench.run(more.scenario.endScenario(true))
    assert.equal(more.sweep(), undefined)
  })

  it('takes no payment for the sweep while a wallet is unread', async () => {
    const { bench, scenario, btc, sweep } = await swept()
    // What `in1` is the payout of, which the peer cannot show:
    bench.peer.send({
      ...{ from: btc, currency: 'bitcoin', amount: '700', txid: 'swap1' }
    })
    bench.peer.onCall = async (command, args) => {
      if (args.includes(`--wallet-id=${btc}`)) throw new Error('away')
    }
    await bench.run(scenario.endScenario(true))
    assert.equal(sweep(), undefined)
    assert.deepEqual(noteOf(bench, scenario).entries, [])
    assert.ok(said(bench, "may be the phone's sweep of a litecoin key"))
  })

  it('sees no payout while a wallet is unread', async () => {
    const { bench, scenario, ltc, btc, sweep } = await swept()
    const doge = bench.peer.addWallet('wallet:dogecoin')
    await bench.run(scenario.live.fund('dogecoin', '1000', { walletId: doge }))
    bench.peer.send({
      ...{ from: ltc, currency: 'litecoin', amount: '9', txid: 'swap1' },
      file: swapOf('litecoin', 'dogecoin', doge)
    })
    bench.peer.receive(doge, 'dogecoin', '880', 'payout1', { at: 9 })
    bench.peer.onCall = async (command, args) => {
      if (args.includes(`--wallet-id=${btc}`)) throw new Error('away')
    }
    await bench.run(scenario.endScenario(true))
    assert.deepEqual(noteOf(bench, scenario).unread, [BTC])
    assert.equal(sweep(), undefined)
    assert.ok(said(bench, "may be the phone's sweep of a litecoin key"))
    assert.deepEqual(
      noteOf(bench, scenario).entries.map(({ txid, payoutSeen }) => [
        txid,
        payoutSeen
      ]),
      [['swap1', false]]
    )
  })

  it('takes no such payment for the payout of a swap', async () => {
    const { bench, scenario, ltc, btc } = await swept()
    bench.peer.send({
      ...{ from: btc, currency: 'bitcoin', amount: '9', txid: 'swap1' },
      ...{ file: swapOf('bitcoin', 'litecoin', ltc), at: -1000 }
    })
    await bench.run(scenario.endScenario(true))
    assert.equal(noteOf(bench, scenario).entries[0].payoutSeen, false)
  })
})

describe("a phone's swap whose file comes late", () => {
  const swapping = async (
    pushed: number | 'never',
    isPaid = true
  ): Promise<Awaited<ReturnType<typeof started>>> => {
    const start = await started()
    const { bench, ltc, btc } = start
    bench.peer.send({
      ...{ from: ltc, currency: 'litecoin', amount: '1000', txid: 'swap1' },
      ...{ file: swapOf('litecoin', 'bitcoin', btc), pushed }
    })
    if (isPaid) bench.peer.receive(btc, 'bitcoin', '880', 'payout1', { at: 9 })
    return start
  }
  const logins = (bench: FundedBench): number =>
    commands(bench).filter(command => command === 'login-with-password').length

  it('reads it by one new sign-in when it was pushed in time', async () => {
    for (const isPaid of [true, false]) {
      const { bench, scenario } = await swapping(0, isPaid)
      await bench.run(scenario.live.lease('litecoin'))
      const old = bench.peer.calls.at(-1)?.env.EDGE_CLI_SESSION
      bench.peer.onCall = async command => {
        // The new session reads the leased wallet again:
        if (command !== 'login-with-password') return
        assert.deepEqual(bench.asked.begun, [])
      }
      await bench.run(scenario.endScenario(true))
      assert.equal(scenario.fault(), undefined)
      assert.equal(logins(bench), 1)
      const [entry] = noteOf(bench, scenario).entries
      assert.equal(entry.kind, 'swap')
      assert.equal(entry.payoutSeen, isPaid)
      assert.equal(scenario.fault(), undefined)
      assert.deepEqual(bench.asked.begun, ['lease-1'])
      const last = bench.peer.calls.at(-1)
      assert.notEqual(last?.env.EDGE_CLI_SESSION, old)
      const login = bench.peer.calls.find(
        ({ args }) => args[0] === 'login-with-password'
      )
      assert.equal(login?.env.EDGE_CLI_PASSWORD, 'made-up-password')
      assert.ok(!login?.args.join(' ').includes('made-up-password'))
    }
  })

  it('goes by the error of the last note alone', async () => {
    for (const isFirst of [true, false]) {
      const { bench, scenario } = await swapping(45_000)
      const { putObject } = bench.s3
      bench.s3.putObject = async (...args) => {
        if ((logins(bench) === 0) === isFirst) throw new Error('away')
        await putObject(...args)
      }
      await bench.run(scenario.endScenario(true))
      assert.ok(logins(bench) > 1)
      if (isFirst) {
        assert.equal(scenario.fault(), undefined)
        const { ended, entries } = noteOf(bench, scenario)
        assert.deepEqual([ended?.passed, entries[0].kind], [true, 'swap'])
        continue
      }
      const why = /the escrow did not take .*run\.json: away/
      assert.match(scenario.fault() ?? '', why)
      // So did those of the sign-ins, which hold up nothing:
      assert.ok(bench.lines.filter(line => why.test(line)).length > 1)
    }
  })

  it('takes no time from the next sign-in while the Space stalls', async () => {
    for (const stallMs of [40_000, 60_000, Infinity]) {
      const { bench, scenario, ltc } = await started()
      const eth = bench.peer.addWallet('wallet:ethereum')
      bench.peer.send({
        ...{ from: ltc, currency: 'litecoin', amount: '1000', txid: 'swap1' },
        ...{ file: swapOf('litecoin', 'base', eth), pushed: 45_000 }
      })
      const began = bench.clock.now().getTime()
      const { putObject } = bench.s3
      bench.s3.putObject = async (...args) => {
        const leftMs = began + stallMs - bench.clock.now().getTime()
        // The client gives up after 74 seconds:
        if (leftMs > 0) await bench.deps.sleep(Math.min(leftMs, 74_000))
        if (leftMs > 74_000) throw new Error('away')
        await putObject(...args)
      }
      const minutes = await bench.clock.minutes(scenario.endScenario(true))
      assert.ok(logins(bench) > 1, String(stallMs))
      assert.match(
        scenario.fault() ?? '',
        /a wallet:ethereum wallet got money, or a swap pays it/
      )
      const isOver = stallMs !== Infinity
      assert.equal(bench.keysOf(scenario.folder() ?? '').length, isOver ? 3 : 2)
      // The notes that wait for a Space do not add up:
      assert.ok(minutes < 7, String(minutes))
      if (isOver) assert.equal(noteOf(bench, scenario).ended?.passed, false)
    }
  })

  it('goes on with its sessions while the write of a key stalls', async () => {
    const { bench, scenario } = await swapping('never')
    const eth = bench.peer.addWallet('wallet:ethereum')
    const began = bench.clock.now().getTime()
    let isIn = false
    bench.peer.onCall = async command => {
      if (!isIn && bench.clock.now().getTime() >= began + 30_000) {
        isIn = true
        bench.peer.walletOf(eth).rows.set('', [{ nativeAmount: '5' } as any])
      }
      if (command === 'login-with-password' && logins(bench) === 1) {
        bench.peer.addWallet('wallet:dogecoin')
      }
    }
    const { putObject } = bench.s3
    bench.s3.putObject = async (...args) => {
      if (args[2].includes('/dogecoin/')) await bench.deps.sleep(95_000)
      await putObject(...args)
    }
    await bench.run(scenario.endScenario(true))
    assert.ok(logins(bench) > 2)
    assert.match(
      scenario.fault() ?? '',
      /^funds: a wallet:ethereum wallet got money.* from stuck\/$/
    )
    assert.equal(bench.keysOf(scenario.folder() ?? '').length, 4)
  })

  it('has the last session look again at a wallet that it saw empty', async () => {
    const { bench, scenario, ltc } = await swapping('never')
    const eth = bench.peer.addWallet('wallet:ethereum')
    const began = bench.clock.now().getTime()
    let isIn = false
    bench.peer.onCall = async command => {
      if (!isIn && bench.clock.now().getTime() >= began + 30_000) {
        isIn = true
        bench.peer.walletOf(eth).rows.set('', [{ nativeAmount: '5' } as any])
      }
      // So the first new session has all the time:
      if (command === 'login-with-password') {
        bench.peer.walletOf(ltc).syncsAt = Infinity
      }
    }
    await bench.run(scenario.endScenario(true))
    assert.equal(logins(bench), 1)
    assert.match(scenario.fault() ?? '', /a wallet:ethereum wallet got money/)
    assert.equal(bench.keysOf(scenario.folder() ?? '').length, 3)
  })

  it('has the last session wait for the other types while a file is missing', async () => {
    for (const isPaid of [true, false]) {
      const { bench, scenario, ltc } = await swapping('never')
      const eth = bench.peer.addWallet('wallet:ethereum')
      const began = bench.clock.now().getTime()
      let isIn = false
      bench.peer.onCall = async command => {
        const now = bench.clock.now().getTime()
        if (isPaid && !isIn && now >= began + 60_000) {
          isIn = true
          bench.peer.walletOf(eth).rows.set('', [{ nativeAmount: '5' } as any])
        }
        if (command !== 'login-with-password') return
        bench.peer.resyncMs = 0
        bench.peer.walletOf(ltc).syncsAt = now + 5000
        bench.peer.walletOf(eth).syncsAt = isPaid ? now + 15_000 : Infinity
      }
      const minutes = await bench.clock.minutes(scenario.endScenario(true))
      // The others before it stay short:
      assert.ok(logins(bench) > 3, String(logins(bench)))
      assert.ok(minutes < SIGN_IN_MS / 60_000, String(minutes))
      const keys = bench.keysOf(scenario.folder() ?? '').length
      assert.equal(keys, isPaid ? 3 : 2)
      if (isPaid) {
        assert.match(scenario.fault() ?? '', /a wallet:ethereum wallet got/)
      } else assert.equal(scenario.fault(), undefined)
    }
  })

  it('goes on with the sign-in after one that failed', async () => {
    const { bench, scenario } = await swapping(0)
    let count = 0
    bench.peer.onCall = async command => {
      if (command === 'login-with-password' && ++count === 1) {
        throw new Error('lost')
      }
    }
    await bench.run(scenario.endScenario(true))
    assert.equal(count, 2)
    assert.equal(noteOf(bench, scenario).entries[0].kind, 'swap')
  })

  it('reads a payout that came only then, once the new session has synced', async () => {
    for (const resyncMs of [0, 20_000]) {
      const { bench, scenario, btc } = await swapping(0, false)
      bench.peer.resyncMs = resyncMs
      bench.peer.onCall = async command => {
        if (command !== 'login-with-password') return
        bench.peer.receive(btc, 'bitcoin', '880', 'payout1')
      }
      await bench.run(scenario.endScenario(true))
      assert.equal(logins(bench), 1)
      const [entry] = noteOf(bench, scenario).entries
      assert.equal(entry.payoutSeen, true)
      assert.equal(entry.received?.nativeAmount, '880')
      assert.equal(scenario.fault(), undefined)
    }
  })

  it('begins no other try that the time would cut off', async () => {
    const { bench, scenario } = await swapping('never')
    bench.peer.onCall = async command => {
      if (command === 'login-with-password') await bench.deps.sleep(30_000)
    }
    await bench.run(scenario.endScenario(true))
    assert.equal(logins(bench), 2)
    assert.equal(scenario.fault(), undefined)
  })

  it('never quotes a login answer of another form', async () => {
    const { bench, scenario } = await swapping(0)
    const { run } = bench.peer
    bench.peer.run = async (args, env) => {
      const answer = await run(args, env)
      if (args[0] !== 'login-with-password') return answer
      return { ...answer, stdout: '{"sessionId":["what it said"]}' }
    }
    await bench.run(scenario.endScenario(true))
    assert.ok(
      said(bench, 'login-with-password answered in another form than expected')
    )
    assert.ok(!said(bench, 'Expected'))
  })

  it('goes on until it was pushed', async () => {
    const { bench, scenario } = await swapping(45_000)
    await bench.run(scenario.endScenario(true))
    assert.ok(logins(bench) > 1)
    assert.equal(noteOf(bench, scenario).entries[0].kind, 'swap')
  })

  it('holds the keys when it never came, and says so', async () => {
    const cases: Array<[string, (bench: FundedBench) => number | 'never']> = [
      ['never pushed', () => 'never'],
      ['too late', () => SIGN_IN_MS + 60_000],
      [
        'another session',
        bench => {
          bench.peer.hasOtherSession = true
          return 0
        }
      ],
      [
        'refused',
        bench => {
          bench.peer.onCall = async command => {
            if (command === 'login-with-password') throw new Error('refused')
          }
          return 0
        }
      ],
      [
        'no list after the sign-in',
        bench => {
          bench.peer.onCall = async command => {
            if (command !== 'login-with-password') return
            bench.peer.onCall = async command => {
              if (command === 'sync') throw new Error('away')
            }
          }
          return 0
        }
      ]
    ]
    for (const [name, arrange] of cases) {
      const { bench, scenario, ltc, btc } = await started()
      bench.peer.addWallet('wallet:ethereum')
      const pushed = arrange(bench)
      bench.peer.send({
        ...{ from: ltc, currency: 'litecoin', amount: '1000', txid: 'swap1' },
        ...{ file: swapOf('litecoin', 'bitcoin', btc), pushed }
      })
      const minutes = await bench.clock.minutes(scenario.endScenario(true))
      assert.ok(minutes <= SIGN_IN_MS / 60_000, name)
      assert.equal(scenario.fault(), undefined, name)
      const { entries, ended } = noteOf(bench, scenario)
      assert.equal(ended?.passed, true)
      const [entry] = entries
      assert.equal(entry.kind, 'send')
      assert.equal(entry.explained, false)
      assert.equal(entry.spreadMissing, true)
      assert.ok(
        said(
          bench,
          'funds: swap1: nothing explains this litecoin transaction: entered as a send. If it was a swap, its spread is not in the ledger, and it may have paid a wallet that is not escrowed (wallet:ethereum, or one that the peer does not show). The keys are held until '
        ),
        name
      )
      await bench.home(scenario.folder() ?? '')
      assert.equal(bench.keysOf(scenario.folder() ?? '').length, 2, name)
    }
  })

  it('looks for the sweep of a key again once all is explained', async () => {
    const { bench, scenario, ltc, btc } = await swapping(0)
    const key = await bench
      .run(scenario.live.oneRunKey('bitcoin'))
      .catch(() => undefined)
    assert.equal(key, undefined)
    const litecoin = await bench.run(scenario.live.oneRunKey('litecoin'))
    await bench.run(scenario.live.fund('litecoin', '9000', litecoin))
    bench.peer.receive(ltc, 'litecoin', '8000', 'in1', { fee: '1000' })
    await bench.run(scenario.endScenario(true))
    const { keys, entries } = noteOf(bench, scenario)
    assert.deepEqual(keys.find(({ kind }) => kind === 'wif')?.sweep, {
      ...{ txid: 'in1', inBlock: true }
    })
    assert.deepEqual(
      entries.map(({ txid }) => txid),
      ['swap1', 'in1']
    )
    assert.ok(bench.peer.wallets.has(btc))
  })

  it('finds a wallet that a swap named only then', async () => {
    const { bench, scenario, ltc } = await started()
    bench.peer.send({
      ...{ from: ltc, currency: 'litecoin', amount: '1000', txid: 'swap1' },
      ...{ file: swapOf('litecoin', 'dogecoin', 'gone'), pushed: 0 }
    })
    await bench.run(scenario.endScenario(true))
    assert.match(
      scenario.fault() ?? '',
      /wallet:dogecoin wallet whose key is not in/
    )
    assert.equal(noteOf(bench, scenario).ended?.passed, false)
  })

  it('is done only after a sign-in of which every step succeeded', async () => {
    const away = async (): Promise<void> => {
      throw new Error('away')
    }
    const hang = async (): Promise<void> => {
      await new Promise(() => {})
    }
    for (const [name, breakIt, times, isThere] of [
      ['fails once', away, 1, true],
      ['fails to the end', away, Infinity, true],
      ['hangs', hang, 1, false]
    ] as const) {
      const { bench, scenario, ltc } = await started()
      const eth = bench.peer.addWallet('wallet:ethereum')
      const file = swapOf('litecoin', 'base', eth)
      bench.peer.send({
        ...{ from: ltc, currency: 'litecoin', amount: '1000', txid: 'swap1' },
        ...{ file, pushed: 0 }
      })
      let isAnew = false
      let count = 0
      // The step after the one that shows the file:
      bench.peer.onCall = async command => {
        if (command === 'login-with-password') isAnew = true
        if (!isAnew || command !== 'get-addresses' || ++count > times) return
        await breakIt()
      }
      await bench.run(scenario.endScenario(true))
      assert.ok(count > 0, name)
      const { entries, ended, keys } = noteOf(bench, scenario)
      assert.equal(entries[0].kind, 'swap', name)
      assert.equal(ended?.passed, false, name)
      assert.match(
        scenario.fault() ?? '',
        isThere
          ? /a wallet:ethereum wallet got money, or a swap pays it/
          : /a swap pays a wallet:base wallet whose key is not in the escrow/,
        name
      )
      assert.equal(keys.length, isThere ? 3 : 2, name)
    }
  })

  it('passes when the file never comes, however long each session syncs', async () => {
    const times: Array<(n: number) => number> = []
    for (let i = 0; i <= 30; ++i) times.push(() => i)
    // Times of their own, as a real peer has them:
    for (let i = 1; i <= 30; ++i) times.push(n => 1 + ((i * 7 + n * 11) % 30))
    for (const [i, timeOf] of times.entries()) {
      const { bench, scenario } = await swapping('never')
      let n = 0
      bench.peer.onCall = async command => {
        if (command !== 'login-with-password') return
        bench.peer.resyncMs = timeOf(++n) * 1000
      }
      const minutes = await bench.clock.minutes(scenario.endScenario(true))
      assert.ok(n > 1 && minutes < SIGN_IN_MS / 60_000, `${i}: ${minutes}`)
      assert.equal(scenario.fault(), undefined, String(i))
      const { ended, entries } = noteOf(bench, scenario)
      assert.deepEqual([ended?.passed, entries[0].kind], [true, 'send'])
    }
  })

  it('passes when a wallet that was read before does not sync again', async () => {
    // The one that the swap pays, and the one whose file is waited for:
    for (const isPayout of [true, false]) {
      const { bench, scenario, ltc, btc } = await swapping(0)
      bench.peer.onCall = async command => {
        if (command !== 'login-with-password') return
        bench.peer.walletOf(isPayout ? btc : ltc).syncsAt = Infinity
      }
      const minutes = await bench.clock.minutes(scenario.endScenario(true))
      assert.ok(minutes > 1.5 && minutes < SIGN_IN_MS / 60_000)
      assert.equal(scenario.fault(), undefined)
      const { ended, entries } = noteOf(bench, scenario)
      assert.equal(ended?.passed, true)
      assert.equal(entries[0].kind, isPayout ? 'swap' : 'send')
      if (isPayout) assert.equal(entries[0].payoutSeen, true)
      assert.ok(!said(bench, 'the new sign-ins took more than'))
    }
  })

  it('goes by an earlier whole look when the time cuts a later one off', async () => {
    for (const hangsAt of [1, 2]) {
      const { bench, scenario } = await swapping('never')
      const eth = bench.peer.addWallet('wallet:ethereum')
      let n = 0
      bench.peer.onCall = async (command, args) => {
        if (command === 'login-with-password') ++n
        if (n < hangsAt || !args.includes(`--wallet-id=${eth}`)) return
        await new Promise(() => {})
      }
      await bench.run(scenario.endScenario(true))
      assert.equal(n, hangsAt)
      assert.ok(said(bench, 'the new sign-ins took more than 2 minutes'))
      assert.equal(scenario.fault() == null, hangsAt === 2)
      assert.equal(noteOf(bench, scenario).ended?.passed, hangsAt === 2)
    }
  })

  it('passes when what it knows already fails in a new session, and tries on', async () => {
    const { bench, scenario } = await swapping(45_000)
    const eth = bench.peer.addWallet('wallet:ethereum')
    let isAnew = false
    let lists = 0
    bench.peer.onCall = async (command, args) => {
      if (command === 'login-with-password') {
        isAnew = true
        lists = 0
      }
      if (!isAnew) return
      if (
        command === 'get-num-transactions' &&
        args.includes(`--wallet-id=${eth}`)
      ) {
        throw new Error('away')
      }
      if (command === 'currency-wallets' && ++lists === 2) {
        throw new Error('away')
      }
    }
    await bench.run(scenario.endScenario(true))
    assert.ok(logins(bench) > 1)
    assert.equal(scenario.fault(), undefined)
    const { ended, entries, unseen } = noteOf(bench, scenario)
    assert.deepEqual([ended?.passed, entries[0].kind], [true, 'swap'])
    assert.equal(unseen, undefined)
  })

  it('passes when the list cannot be had again while it waits for a wallet', async () => {
    const { bench, scenario, ltc } = await swapping(0)
    let lists = -Infinity
    bench.peer.onCall = async command => {
      if (command === 'login-with-password') {
        lists = 0
        bench.peer.walletOf(ltc).syncsAt = Infinity
      }
      if (command === 'currency-wallets' && ++lists > 1) throw new Error('away')
    }
    await bench.run(scenario.endScenario(true))
    assert.ok(lists > 1)
    assert.equal(scenario.fault(), undefined)
  })

  it('leaves what was looked at before as it was when it does not sync again', async () => {
    const { bench, scenario } = await swapping('never')
    const eth = bench.peer.addWallet('wallet:ethereum')
    bench.peer.onCall = async command => {
      if (command !== 'login-with-password') return
      bench.peer.walletOf(eth).syncsAt = Infinity
    }
    await bench.run(scenario.endScenario(true))
    assert.ok(logins(bench) > 1)
    assert.equal(scenario.fault(), undefined)
    assert.equal(noteOf(bench, scenario).unseen, undefined)
  })

  it('is a fault when a look failed to the end, whatever an earlier one saw', async () => {
    const { bench, scenario } = await swapping('never')
    const late = bench.peer.addWallet('wallet:dogecoin')
    let n = 0
    bench.peer.onCall = async (command, args) => {
      if (command === 'login-with-password') ++n
      if (n < 2 || command !== 'get-num-transactions') return
      if (args.includes(`--wallet-id=${late}`)) throw new Error('away')
    }
    await bench.run(scenario.endScenario(true))
    assert.match(
      scenario.fault() ?? '',
      /^funds: a new sign-in did not go through the account's wallets/
    )
    assert.equal(noteOf(bench, scenario).ended?.passed, false)
  })

  it('waits until the new session shows the transaction', async () => {
    const { bench, scenario } = await swapping(0)
    const { run } = bench.peer
    let isAnew = false
    let looks = 0
    bench.peer.run = async (args, env) => {
      const answer = await run(args, env)
      if (args[0] === 'login-with-password') isAnew = true
      if (!isAnew || args[0] !== 'get-transactions' || ++looks > 2) {
        return answer
      }
      return { ...answer, stdout: JSON.stringify({ transactions: [] }) }
    }
    await bench.run(scenario.endScenario(true))
    assert.ok(looks > 2)
    assert.equal(logins(bench), 1)
    assert.equal(noteOf(bench, scenario).entries[0].kind, 'swap')
  })

  it('reads a wallet that only the new session brought', async () => {
    const { bench, scenario } = await swapping(0)
    let doge = ''
    bench.peer.onCall = async command => {
      if (command !== 'login-with-password' || doge !== '') return
      doge = bench.peer.addWallet('wallet:dogecoin')
      const sent = { from: doge, currency: 'dogecoin', amount: '7' }
      bench.peer.send({ ...sent, txid: 'late1' })
    }
    await bench.run(scenario.endScenario(true))
    const { entries, keys, ended } = noteOf(bench, scenario)
    assert.ok(entries.some(({ txid }) => txid === 'late1'))
    assert.ok(keys.some(({ walletType }) => walletType === 'wallet:dogecoin'))
    assert.equal(ended?.passed, false)
    assert.match(
      scenario.fault() ?? '',
      /a wallet:dogecoin wallet got money before/
    )
  })
})

describe('a wallet that only a new sign-in lists', () => {
  /** A scenario that needs a new sign-in, which then lists one wallet more. */
  const withLate = async (
    type: string,
    arrange: (bench: FundedBench, late: string) => void = () => {}
  ): Promise<{ bench: FundedBench; scenario: RunnerFunds }> => {
    const { bench, scenario, ltc } = await started()
    bench.peer.send({
      ...{ from: ltc, currency: 'litecoin', amount: '5', txid: 'odd1' },
      ...{ file: { spendTargets: [{ publicAddress: 'Outside' }] }, pushed: 0 }
    })
    bench.peer.onCall = async command => {
      if (command !== 'login-with-password') return
      bench.peer.onCall = async () => {}
      const late = bench.peer.addWallet(type)
      bench.peer.walletOf(late).rows.set('', [
        {
          ...{ txid: 'in1', nativeAmount: '5', networkFee: '0' },
          ...{ date: 1_796_904_000, blockHeight: 1, isSend: false }
        }
      ])
      arrange(bench, late)
    }
    await bench.run(scenario.endScenario(true))
    return { bench, scenario }
  }
  const breakAt = (at: string, hangs: boolean) => {
    return (bench: FundedBench, late: string): void => {
      bench.peer.onCall = async (command, args) => {
        if (command !== at || !args.includes(`--wallet-id=${late}`)) return
        if (hangs) await new Promise(() => {})
        throw new Error('away')
      }
    }
  }
  const DOGE = 'wallet:dogecoin'
  const ETH = 'wallet:ethereum'

  it('is a fault when it is not loaded, as in the first list', async () => {
    const { bench, scenario } = await withLate(DOGE, (bench, late) => {
      bench.peer.walletOf(late).isLoaded = false
    })
    assert.equal(UNREAD.exec(scenario.fault() ?? '')?.[1], DOGE)
    const { ended, unread } = noteOf(bench, scenario)
    assert.deepEqual([ended, unread], [undefined, [DOGE]])
  })

  it('is no fault when the next new sign-in has loaded it', async () => {
    const { bench, scenario } = await withLate(DOGE, (bench, late) => {
      const wallet = bench.peer.walletOf(late)
      wallet.rows.clear()
      wallet.isLoaded = false
      bench.peer.onCall = async command => {
        if (command === 'login-with-password') wallet.isLoaded = true
      }
    })
    const logins = commands(bench).filter(name => name.startsWith('login'))
    assert.equal(logins.length, 2)
    assert.equal(scenario.fault(), undefined)
    assert.equal(noteOf(bench, scenario).ended?.passed, true)
  })

  it('is a fault when it is of another type and nobody could look at it', async () => {
    const ways: Array<(bench: FundedBench, late: string) => void> = [
      (bench, late) => {
        bench.peer.walletOf(late).syncsAt = Infinity
      },
      (bench, late) => {
        bench.peer.walletOf(late).isLoaded = false
      },
      breakAt('get-num-transactions', false)
    ]
    for (const arrange of ways) {
      const { bench, scenario } = await withLate(ETH, arrange)
      assert.match(
        scenario.fault() ?? '',
        /^funds: a wallet:ethereum wallet that only a new sign-in lists could not be looked at/
      )
      const { ended, unseen } = noteOf(bench, scenario)
      assert.deepEqual([ended?.passed, unseen], [false, [ETH]])
    }
  })

  it('has its key put in the escrow again when that fails at first', async () => {
    for (const type of [ETH, DOGE]) {
      const { bench, scenario } = await withLate(type, (bench, late) => {
        // Nothing else is waited for:
        bench.peer.resyncMs = 0
        let count = 0
        bench.peer.onCall = async (command, args) => {
          if (command !== 'get-raw-private-key') return
          if (args.includes(`--wallet-id=${late}`) && ++count <= 2) {
            throw new Error('away')
          }
        }
      })
      const why = scenario.fault() ?? ''
      assert.ok(why.startsWith(`funds: a ${type} wallet got`), why)
      assert.equal(bench.keysOf(scenario.folder() ?? '').length, 3)
      const logins = commands(bench).filter(name => name.startsWith('login'))
      assert.equal(logins.length, 1)
    }
  })

  it('is looked at before any wallet that is waited for', async () => {
    const { bench, scenario } = await withLate(ETH, bench => {
      bench.peer.onCall = async command => {
        if (command === 'get-transactions') await new Promise(() => {})
      }
    })
    assert.match(scenario.fault() ?? '', /^funds: a wallet:ethereum wallet got/)
    assert.equal(bench.keysOf(scenario.folder() ?? '').length, 3)
  })

  it('is a fault when its key cannot be had', async () => {
    for (const hangs of [false, true]) {
      const { bench, scenario } = await withLate(
        DOGE,
        breakAt('get-raw-private-key', hangs)
      )
      const why = scenario.fault() ?? ''
      assert.match(why, /not all wallets were read \(wallet:dogecoin\)/)
      assert.match(
        why,
        /a new sign-in did not go through the account's wallets/
      )
      const { ended, unread } = noteOf(bench, scenario)
      assert.deepEqual([ended, unread], [undefined, [DOGE]])
      assert.equal(said(bench, 'the new sign-ins took more than 2'), hangs)
    }
  })

  it('is a fault when the look at it has no end', async () => {
    const { bench, scenario } = await withLate(
      ETH,
      breakAt('get-num-transactions', true)
    )
    assert.match(
      scenario.fault() ?? '',
      /^funds: a new sign-in did not go through the account's wallets to their end/
    )
    assert.equal(noteOf(bench, scenario).ended?.passed, false)
    assert.ok(said(bench, 'the new sign-ins took more than 2 minutes'))
  })

  it('is a fault when its key is never written, after a limited time', async () => {
    for (const type of [ETH, DOGE]) {
      const { bench, scenario } = await started()
      await bench.run(scenario.live.lease('litecoin'))
      const began = bench.clock.now().getTime()
      let begunAt = Infinity
      bench.answers.beginRelease = async () => {
        begunAt = bench.clock.now().getTime() - began
      }
      const late = bench.peer.addWallet(type)
      bench.peer.walletOf(late).rows.set('', [
        {
          ...{ txid: 'in1', nativeAmount: '5', networkFee: '0' },
          ...{ date: 1_796_904_000, blockHeight: 1, isSend: false }
        }
      ])
      const { putObject } = bench.s3
      bench.s3.putObject = async (...args) => {
        if (args[2].endsWith('/run.json')) await putObject(...args)
        else throw new Error('away')
      }
      const minutes = await bench.clock.minutes(scenario.endScenario(true))
      assert.match(
        scenario.fault() ?? '',
        new RegExp(
          `^funds: a ${type} wallet got money.*: its key is not known to be in the escrow: the escrow did not take .*: away$`
        )
      )
      assert.ok(minutes > 3.9 && minutes < 4.2, String(minutes))
      assert.ok(begunAt < 10_000, String(begunAt))
      const { ended, keys } = noteOf(bench, scenario)
      // Each try was for the same file:
      assert.deepEqual([ended?.passed, keys.length], [false, 3])
      const tries = bench.lines.filter(line => line.includes(': away'))
      assert.equal(
        tries.filter(line => line.includes('did not take')).length,
        2
      )
    }
  })

  it('has its key written still when that works only after the last look', async () => {
    // A quick end, and one with new sign-ins after two minutes of reads:
    for (const isLong of [false, true]) {
      const awayMs = isLong ? 300_000 : 220_000
      const { bench, scenario, ltc } = await started()
      const began = bench.clock.now().getTime()
      const ms = (): number => bench.clock.now().getTime() - began
      bench.peer.addWallet(DOGE)
      if (isLong) {
        bench.peer.walletOf(bench.peer.addWallet(ETH)).syncsAt = Infinity
        bench.peer.send({
          ...{ from: ltc, currency: 'litecoin', amount: '5', txid: 'odd1' },
          ...{ file: { spendTargets: [] }, pushed: 'never' }
        })
      }
      let lookedAt = 0
      bench.peer.onCall = async () => {
        lookedAt = ms()
      }
      const { putObject } = bench.s3
      bench.s3.putObject = async (...args) => {
        if (args[2].includes('/dogecoin/') && ms() < awayMs) {
          throw new Error('away')
        }
        await putObject(...args)
      }
      await bench.run(scenario.endScenario(true))
      assert.equal(lookedAt > 200_000, isLong, String(lookedAt))
      assert.equal(scenario.fault(), undefined)
      const { ended, keys } = noteOf(bench, scenario)
      assert.deepEqual([ended?.passed, keys.length], [true, 3])
      assert.equal(bench.keysOf(scenario.folder() ?? '').length, 3)
    }
  })

  it('has what was read noted before its key is waited for', async () => {
    const { bench, scenario, ltc } = await started()
    bench.peer.addWallet(DOGE)
    bench.peer.send({
      ...{ from: ltc, currency: 'litecoin', amount: '5', txid: 'send1' },
      file: { spendTargets: [{ publicAddress: 'Outside' }] }
    })
    const { putObject } = bench.s3
    let isAway = true
    bench.s3.putObject = async (...args) => {
      if (args[2].includes('/dogecoin/') && isAway) throw new Error('away')
      await putObject(...args)
    }
    const end = scenario.endScenario(true)
    await bench.clock.pass(30_000)
    // A process that dies now leaves this, and money may come that it lacks:
    const run = noteOf(bench, scenario)
    assert.deepEqual(
      [run.ended, run.unread, run.entries.length],
      [undefined, [], 1]
    )
    const inHours = (hours: number): Date =>
      new Date(Date.parse(run.opened) + hours * 60 * 60_000)
    const folder = { run: { ...run, entries: [] }, keys: run.keys }
    assert.equal(holdOf(folder, inHours(71))?.why, 'its end was not seen whole')
    assert.equal(holdOf(folder, inHours(73)), undefined)
    const why = scenario.fault() ?? ''
    assert.match(why, /^funds: the scenario's end was cut short/)
    assert.match(
      why,
      /a wallet:dogecoin wallet came late: its key is not known/
    )
    assert.doesNotMatch(why, /the list of the account's wallets/)
    isAway = false
    await bench.run(end)
    assert.equal(scenario.fault(), undefined)
    const { ended, unread } = noteOf(bench, scenario)
    assert.deepEqual([ended?.passed, unread], [true, undefined])
  })

  it('is waited for after a signal, for a short time', async () => {
    for (const stallMs of [5000, 60_000]) {
      const { bench, scenario } = await started()
      bench.peer.addWallet(DOGE)
      const { putObject } = bench.s3
      bench.s3.putObject = async (...args) => {
        if (args[2].includes('/dogecoin/')) await bench.deps.sleep(stallMs)
        await putObject(...args)
      }
      const end = scenario.endScenario(true)
      await bench.clock.idle()
      scenario.stop()
      const minutes = await bench.clock.minutes(scenario.beginReturns())
      const isThere = stallMs < 10_000
      assert.equal(Math.round(minutes * 60), isThere ? 5 : 10)
      const keys = bench.keysOf(scenario.folder() ?? '')
      assert.equal(keys.length, isThere ? 3 : 2)
      assert.equal(said(bench, 'may not be in the escrow'), !isThere)
      await bench.run(end)
    }
  })

  it('has nothing written any more once the scenario has ended', async () => {
    // The key that is written last is of a wallet that a swap turns out to pay:
    const { bench, scenario, ltc } = await started()
    const eth = bench.peer.addWallet(ETH)
    bench.peer.resyncMs = 0
    // So late that nothing is waited for any more:
    bench.peer.onCall = async command => {
      if (command === 'login-with-password') await bench.deps.sleep(105_000)
    }
    bench.peer.send({
      ...{ from: ltc, currency: 'litecoin', amount: '1000', txid: 'swap1' },
      ...{ file: swapOf('litecoin', 'base', eth), pushed: 0 }
    })
    let writes = 0
    const { putObject } = bench.s3
    bench.s3.putObject = async (...args) => {
      if (args[2].includes('/ethereum/')) await bench.deps.sleep(SIGN_IN_MS / 2)
      ++writes
      await putObject(...args)
    }
    await bench.run(scenario.endScenario(true))
    const atEnd = writes
    assert.equal(bench.keysOf(scenario.folder() ?? '').length, 3)
    assert.match(scenario.fault() ?? '', /from stuck\/$/)
    await bench.clock.pass(HOURS)
    assert.equal(writes, atEnd)
  })
})

describe('a wallet that has not synced', () => {
  it('is waited for, and is not read when it never does', async () => {
    for (const isLate of [true, false]) {
      const { bench, scenario, btc } = await started()
      bench.peer.send({
        ...{ from: btc, currency: 'bitcoin', amount: '5', txid: 'send1' },
        file: { spendTargets: [{ publicAddress: 'Outside' }] }
      })
      bench.peer.walletOf(btc).syncsAt = isLate
        ? bench.clock.now().getTime() + 40_000
        : Infinity
      const minutes = await bench.clock.minutes(scenario.endScenario(true))
      const { ended, unread, entries } = noteOf(bench, scenario)
      if (isLate) {
        assert.ok(minutes < 1)
        assert.deepEqual([scenario.fault(), ended?.passed], [undefined, true])
        assert.deepEqual(
          entries.map(({ txid }) => txid),
          ['send1']
        )
      } else {
        assert.ok(minutes >= 2 && minutes < READ_MS / 60_000)
        assert.equal(UNREAD.exec(scenario.fault() ?? '')?.[1], BTC)
        assert.deepEqual([ended, unread], [undefined, [BTC]])
      }
      await bench.home(scenario.folder() ?? '')
      assert.equal(bench.keysOf(scenario.folder() ?? '').length, 2)
    }
  })

  it('has what it shows taken all the same, and a ratio that is none is not whole', async () => {
    for (const syncStatus of [
      { totalRatio: 0.9 },
      { totalRatio: null },
      null
    ]) {
      const { bench, scenario, ltc } = await started()
      const eth = bench.peer.addWallet('wallet:ethereum')
      bench.peer.send({
        ...{ from: ltc, currency: 'litecoin', amount: '1000', txid: 'swap1' },
        file: swapOf('litecoin', 'base', eth)
      })
      const { run } = bench.peer
      bench.peer.run = async (args, env) => {
        const answer = await run(args, env)
        if (args[0] !== 'currency-wallets') return answer
        const body = JSON.parse(answer.stdout)
        for (const wallet of body.currencyWallets) {
          if (wallet.walletId === ltc) wallet.syncStatus = syncStatus
        }
        return { ...answer, stdout: JSON.stringify(body) }
      }
      await bench.run(scenario.endScenario(true))
      assert.match(
        scenario.fault() ?? '',
        /not all wallets were read \(wallet:litecoin\).*wallet:ethereum wallet got money, or a swap pays it/
      )
      assert.equal(noteOf(bench, scenario).keys.length, 3)
    }
  })

  it('of another type counts as not looked at, unless it shows money', async () => {
    const cases: Array<[number, string[] | undefined, boolean]> = [
      [Infinity, ['wallet:ethereum'], false],
      [40_000, undefined, true]
    ]
    for (const [inMs, unseen, isFound] of cases) {
      const { bench, scenario } = await started()
      const eth = bench.peer.addWallet('wallet:ethereum')
      const wallet = bench.peer.walletOf(eth)
      wallet.syncsAt = bench.clock.now().getTime() + inMs
      wallet.rows.set('', [{ nativeAmount: '5' } as any])
      await bench.run(scenario.endScenario(true))
      const note = noteOf(bench, scenario)
      assert.deepEqual(note.unseen, unseen)
      assert.equal(said(bench, 'nobody could look whether'), !isFound)
      assert.equal(note.ended?.passed, !isFound)
      const why = 'funds: a wallet:ethereum wallet got money'
      assert.equal(scenario.fault()?.startsWith(why) === true, isFound)
    }
  })

  it('of another type may come while the first session waits, too', async () => {
    const { bench, scenario, btc } = await started()
    const began = bench.clock.now().getTime()
    bench.peer.walletOf(btc).syncsAt = began + 60_000
    bench.peer.onCall = async () => {
      if (bench.clock.now().getTime() < began + 30_000) return
      bench.peer.onCall = async () => {}
      const eth = bench.peer.addWallet('wallet:ethereum')
      bench.peer.walletOf(eth).syncsAt = Infinity
    }
    await bench.run(scenario.endScenario(true))
    assert.ok(!commands(bench).includes('login-with-password'))
    assert.equal(scenario.fault(), undefined)
    const { ended, unseen } = noteOf(bench, scenario)
    assert.deepEqual([ended?.passed, unseen], [true, ['wallet:ethereum']])
  })

  it('has one failed step tried again, of a read, of a list and at the last', async () => {
    const ways: Array<[string, number, (ms: number) => boolean]> = [
      ['get-transactions', 0, () => true],
      ['currency-wallets', 30_000, ms => ms > 10_000],
      // One that never syncs, so that the whole time is waited:
      ['currency-wallets', Infinity, ms => ms >= 120_000]
    ]
    for (const [step, syncMs, isDue] of ways) {
      const { bench, scenario, btc } = await started()
      const began = bench.clock.now().getTime()
      if (syncMs === Infinity) {
        const eth = bench.peer.addWallet('wallet:ethereum')
        bench.peer.walletOf(eth).syncsAt = Infinity
      } else bench.peer.walletOf(btc).syncsAt = began + syncMs
      let count = 0
      bench.peer.onCall = async (command, args) => {
        if (command !== step || !isDue(bench.clock.now().getTime() - began)) {
          return
        }
        const isOther = args.includes(`--wallet-id=${btc}`)
        if (step === 'get-transactions' && !isOther) return
        if (++count === 1) throw new Error('away')
      }
      await bench.run(scenario.endScenario(true))
      assert.ok(count > 1, step)
      assert.equal(scenario.fault(), undefined, step)
      assert.equal(noteOf(bench, scenario).ended?.passed, true)
    }
  })

  it('has the list before it used when that of the pass after the last fails', async () => {
    const { bench, scenario } = await started()
    const eth = bench.peer.addWallet('wallet:ethereum')
    const began = bench.clock.now().getTime()
    let count = 0
    bench.peer.onCall = async (command, args) => {
      if (args.includes(`--wallet-id=${eth}`)) throw new Error('away')
      const isAfter = bench.clock.now().getTime() > began + 121_000
      if (command !== 'currency-wallets' || !isAfter) return
      ++count
      throw new Error('away')
    }
    await bench.run(scenario.endScenario(true))
    assert.equal(count, 1)
    assert.equal(scenario.fault(), undefined)
    const { ended, unseen } = noteOf(bench, scenario)
    assert.deepEqual([ended?.passed, unseen], [true, ['wallet:ethereum']])
  })

  it('is a fault when no list could be had after the first', async () => {
    const { bench, scenario } = await started()
    const eth = bench.peer.addWallet('wallet:ethereum')
    bench.peer.walletOf(eth).syncsAt = Infinity
    let lists = 0
    bench.peer.onCall = async command => {
      if (command === 'currency-wallets' && ++lists > 1) throw new Error('away')
    }
    await bench.run(scenario.endScenario(true))
    assert.ok(lists > 2)
    assert.match(scenario.fault() ?? '', /^funds: currency-wallets did not run/)
  })

  it('is waited for once only, so that the new sign-ins have their time', async () => {
    const { bench, scenario, ltc } = await started()
    const eth = bench.peer.addWallet('wallet:ethereum')
    bench.peer.walletOf(eth).syncsAt = Infinity
    bench.peer.send({
      ...{ from: ltc, currency: 'litecoin', amount: '5', txid: 'odd1' },
      ...{ file: { spendTargets: [{ publicAddress: 'Outside' }] }, pushed: 0 }
    })
    const minutes = await bench.clock.minutes(scenario.endScenario(true))
    assert.ok(minutes < 2.1, String(minutes))
    assert.equal(noteOf(bench, scenario).entries[0].spreadMissing, undefined)
  })
})

describe('money where no key was in the escrow', () => {
  it('is found when the first list of the wallets cannot be had at once', async () => {
    for (const step of ['sync', 'wait-for-all-wallets', 'currency-wallets']) {
      for (const times of [2, Infinity]) {
        const { bench, scenario } = await started()
        const late = bench.peer.addWallet('wallet:dogecoin')
        bench.peer.receive(late, 'dogecoin', '5', 'in1')
        let count = 0
        bench.peer.onCall = async command => {
          if (command === step && ++count <= times) throw new Error('away')
        }
        const minutes = await bench.clock.minutes(scenario.endScenario(true))
        const why = scenario.fault() ?? ''
        const { keys } = noteOf(bench, scenario)
        if (times === 2) {
          assert.equal(keys.length, 3)
          assert.match(why, /^funds: a wallet:dogecoin wallet got money/)
        } else {
          assert.ok(minutes >= 2 && minutes < READ_MS / 60_000)
          assert.match(why, UNREAD)
        }
        const lines = bench.lines.filter(line =>
          line.startsWith(`funds: the list of wallets: ${step} did not run`)
        )
        assert.equal(lines.length, 1)
      }
    }
  })

  it('is found behind a wallet for which a step fails, which is tried again', async () => {
    for (const [at, type] of [
      ['get-raw-private-key', 'wallet:dogecoin'],
      ['get-num-transactions', 'wallet:ethereum']
    ]) {
      for (const times of [1, Infinity]) {
        const { bench, scenario } = await started()
        const first = bench.peer.addWallet(LTC)
        const second = bench.peer.addWallet(type)
        bench.peer.walletOf(second).rows.set('', [
          {
            ...{ txid: 'in1', nativeAmount: '5', networkFee: '0' },
            ...{ date: 1_796_904_000, blockHeight: 1, isSend: false }
          }
        ])
        let count = 0
        bench.peer.onCall = async (command, args) => {
          if (command !== at || !args.includes(`--wallet-id=${first}`)) return
          if (++count <= times) throw new Error('away')
        }
        const minutes = await bench.clock.minutes(scenario.endScenario(true))
        const isOnce = times === 1
        assert.ok(isOnce ? minutes < 1 : minutes < READ_MS / 60_000)
        const { keys, ended } = noteOf(bench, scenario)
        const isKept = isOnce || at !== 'get-raw-private-key'
        assert.equal(keys.length, isKept ? 4 : 3, at)
        assert.ok(keys.some(({ walletType }) => walletType === type))
        const why = scenario.fault() ?? ''
        assert.ok(why.includes(`a ${type} wallet got money`))
        assert.notEqual(ended?.passed, true)
        assert.equal(/did not run|not all wallets/.test(why), !isOnce)
        // Each error is said once, however often it came:
        const lines = bench.lines.filter(line =>
          line.startsWith(`funds: ${LTC}: ${at} did not run`)
        )
        assert.equal(lines.length, 1)
      }
    }
  })

  it('stops a payment when a key cannot be had', async () => {
    const { bench, scenario } = await started()
    const first = bench.peer.addWallet(LTC)
    bench.peer.onCall = async (command, args) => {
      if (command !== 'get-raw-private-key') return
      if (args.includes(`--wallet-id=${first}`)) throw new Error('away')
    }
    await assert.rejects(bench.run(scenario.live.fund('litecoin', '5')))
    await assert.rejects(bench.run(scenario.live.lease('litecoin')))
    assert.deepEqual(
      [bench.asked.funds.length, bench.asked.leases.length],
      [1, 0]
    )
  })

  it('escrows a wallet of the pool that came late, and is a fault if it was paid', async () => {
    for (const isPaid of [false, true]) {
      const { bench, scenario } = await started()
      const late = bench.peer.addWallet('wallet:dogecoin')
      if (isPaid) bench.peer.receive(late, 'dogecoin', '5', 'in1')
      await bench.run(scenario.endScenario(true))
      assert.equal(noteOf(bench, scenario).keys.length, 3)
      assert.equal(noteOf(bench, scenario).ended?.passed, !isPaid)
      if (isPaid)
        assert.match(scenario.fault() ?? '', /a wallet:dogecoin wallet got/)
      else assert.equal(scenario.fault(), undefined)
    }
  })

  it('is looked for in the others while the write of a key stalls', async () => {
    for (const isPaid of [true, false]) {
      const { bench, scenario } = await started()
      const began = bench.clock.now().getTime()
      bench.peer.addWallet('wallet:dogecoin')
      bench.peer.addWallet('wallet:dogecoin')
      const eth = bench.peer.addWallet('wallet:ethereum')
      if (isPaid) {
        bench.peer.walletOf(eth).rows.set('', [{ nativeAmount: '5' } as any])
      }
      let lookedAt = Infinity
      bench.peer.onCall = async (command, args) => {
        if (command !== 'get-num-transactions') return
        if (!args.includes(`--wallet-id=${eth}`)) return
        lookedAt = Math.min(lookedAt, bench.clock.now().getTime() - began)
      }
      const { putObject } = bench.s3
      bench.s3.putObject = async (...args) => {
        if (args[2].includes('/dogecoin/')) await bench.deps.sleep(60_000)
        await putObject(...args)
      }
      const minutes = await bench.clock.minutes(scenario.endScenario(true))
      assert.ok(lookedAt < 1000, String(lookedAt))
      assert.ok(minutes < 1.3, String(minutes))
      // Each key is there once:
      const keys = bench.keysOf(scenario.folder() ?? '').length
      assert.equal(keys, isPaid ? 5 : 4)
      const why = scenario.fault()
      if (isPaid) {
        assert.match(
          why ?? '',
          /^funds: a wallet:ethereum wallet got money.* from stuck\/$/
        )
      } else assert.equal(why, undefined)
      assert.equal(noteOf(bench, scenario).ended?.passed, !isPaid)
    }
  })

  it('leaves an untouched wallet of another type alone, and reports a touched one', async () => {
    const { bench, scenario } = await started()
    for (const type of ['wallet:ethereum', 'wallet:dash'])
      bench.peer.addWallet(type)
    await bench.run(scenario.endScenario(true))
    assert.equal(noteOf(bench, scenario).keys.length, 2)
    bench.pool.otherwise = { outcome: 'recovered' }
    await bench.home(scenario.folder() ?? '')
    assert.deepEqual(bench.keysOf(scenario.folder() ?? ''), [])

    const touched = await started()
    const eth = touched.bench.peer.addWallet('wallet:ethereum')
    touched.bench.peer.walletOf(eth).rows.set('', [{} as any])
    await touched.bench.run(touched.scenario.endScenario(true))
    assert.match(
      touched.scenario.fault() ?? '',
      /a wallet:ethereum wallet got money/
    )
    const note = noteOf(touched.bench, touched.scenario)
    assert.ok(
      note.keys.some(({ walletType }) => walletType.includes('ethereum'))
    )
    assert.equal(note.ended?.passed, false)
  })

  it('takes a wallet of another type as touched by a payout or a token alone', async () => {
    // A swap pays it, and nothing has arrived:
    const paid = await started()
    const swapped = paid.bench.peer.addWallet('wallet:ethereum')
    paid.bench.peer.send({
      ...{ from: paid.ltc, currency: 'litecoin', amount: '1000' },
      ...{ txid: 'swap1', file: swapOf('litecoin', 'base', swapped) }
    })
    // It has a token, and no transaction of its coin:
    const token = await started()
    const holder = token.bench.peer.addWallet('wallet:ethereum')
    const { rows } = token.bench.peer.walletOf(holder)
    rows.set('a-token', [{ nativeAmount: '5' } as any])
    for (const { bench, scenario } of [paid, token]) {
      await bench.run(scenario.endScenario(true))
      assert.match(
        scenario.fault() ?? '',
        /a wallet:ethereum wallet got money, or a/
      )
      assert.match(
        scenario.fault() ?? '',
        /a person brings it home, from stuck\/$/
      )
      const { keys, ended } = noteOf(bench, scenario)
      assert.equal(ended?.passed, false)
      assert.equal(keys.at(-1)?.walletType, 'wallet:ethereum')
      assert.equal(bench.keysOf(scenario.folder() ?? '').length, 3)
    }
  })

  it('says why the key of a touched wallet is not in the escrow', async () => {
    const { bench, scenario } = await started()
    const eth = bench.peer.addWallet('wallet:ethereum')
    bench.peer.walletOf(eth).rows.set('', [{} as any])
    const inner = bench.s3.onCall
    bench.s3.onCall = (method, name) => {
      inner(method, name)
      if (method === 'PUT' && name.includes('/ethereum/')) {
        throw new Error('The Space is away')
      }
    }
    await bench.run(scenario.endScenario(true))
    assert.match(
      scenario.fault() ?? '',
      /its key is not known to be in the escrow: the escrow did not take .*: The Space is away$/
    )
    assert.doesNotMatch(scenario.fault() ?? '', /from stuck/)
    assert.ok(!said(bench, 'nobody could look'))
    const { unseen, ended } = noteOf(bench, scenario)
    assert.deepEqual([unseen, ended?.passed], [undefined, false])
  })

  it('is a fault when the look for it did not end', async () => {
    const { bench, scenario } = await started()
    const late = bench.peer.addWallet('wallet:dogecoin')
    bench.peer.onCall = async (command, args) => {
      if (command !== 'get-num-transactions') return
      if (args.includes(`--wallet-id=${late}`)) throw new Error('away')
    }
    await bench.run(scenario.endScenario(true))
    assert.match(
      scenario.fault() ?? '',
      /^funds: get-num-transactions did not run/
    )
    // Each wallet was read all the same:
    assert.deepEqual(noteOf(bench, scenario).ended?.passed, false)

    // With no time left for it, no wallet that was read is named as unread:
    const other = await started()
    const eth = other.bench.peer.addWallet('wallet:ethereum')
    other.bench.peer.onCall = async (command, args) => {
      if (args.includes(`--wallet-id=${eth}`)) await new Promise(() => {})
    }
    await other.bench.run(other.scenario.endScenario(true))
    assert.match(
      other.scenario.fault() ?? '',
      /^funds: the list of the account's wallets was not gone through to its end/
    )
    const { ended, unread } = noteOf(other.bench, other.scenario)
    assert.deepEqual([ended, unread], [undefined, []])
    await other.bench.home(other.scenario.folder() ?? '')
    assert.equal(other.bench.keysOf(other.scenario.folder() ?? '').length, 2)
  })

  it('names a wallet of another type that it could not look at', async () => {
    const { bench, scenario } = await started()
    const eth = bench.peer.addWallet('wallet:ethereum')
    const dash = bench.peer.addWallet('wallet:dash')
    bench.peer.walletOf(dash).isLoaded = false
    bench.peer.onCall = async (command, args) => {
      if (args.includes(`--wallet-id=${eth}`)) throw new Error('away')
    }
    await bench.run(scenario.endScenario(true))
    assert.equal(scenario.fault(), undefined)
    assert.deepEqual(noteOf(bench, scenario).unseen, [
      'wallet:dash',
      'wallet:ethereum'
    ])
    assert.ok(said(bench, 'got money: wallet:dash, wallet:ethereum'))
    assert.ok(
      said(bench, 'funds: wallet:ethereum: get-num-transactions did not run')
    )
  })

  it('takes that back once a new sign-in could look', async () => {
    const { bench, scenario, ltc } = await started()
    const eth = bench.peer.addWallet('wallet:ethereum')
    bench.peer.send({
      ...{ from: ltc, currency: 'litecoin', amount: '5', txid: 'odd1' },
      ...{ file: { spendTargets: [{ publicAddress: 'Outside' }] }, pushed: 0 }
    })
    bench.peer.onCall = async (command, args) => {
      if (command === 'login-with-password') bench.peer.onCall = async () => {}
      if (args.includes(`--wallet-id=${eth}`)) throw new Error('away')
    }
    await bench.run(scenario.endScenario(true))
    assert.ok(commands(bench).includes('login-with-password'))
    assert.equal(noteOf(bench, scenario).unseen, undefined)
    assert.ok(!said(bench, 'nobody could look'))
  })
})

describe('wallets that could not be read', () => {
  it('is a fault that keeps the keys, and enters what was read', async () => {
    const cases: Array<
      [string, (bench: FundedBench, btc: string) => void, RegExp | string]
    > = [
      [
        'archived',
        (bench, btc) => {
          bench.peer.walletOf(btc).isArchived = true
        },
        BTC
      ],
      [
        'not loaded',
        (bench, btc) => {
          bench.peer.walletOf(btc).isLoaded = false
        },
        BTC
      ],
      [
        'the time is over',
        (bench, btc) => {
          bench.peer.onCall = async (_command, args) => {
            if (args.includes(`--wallet-id=${btc}`)) await new Promise(() => {})
          }
        },
        BTC
      ],
      [
        'no answer',
        bench => {
          bench.peer.onCall = async () => {
            throw new Error('away')
          }
        },
        `${BTC}, ${LTC}`
      ]
    ]
    for (const [name, breakIt, types] of cases) {
      const { bench, scenario, ltc, btc } = await started()
      bench.peer.send({
        ...{ from: ltc, currency: 'litecoin', amount: '5', txid: 'send1' }
      })
      breakIt(bench, btc)
      const minutes = await bench.clock.minutes(scenario.endScenario(true))
      assert.ok(minutes <= READ_MS / 60_000, name)
      assert.equal(UNREAD.exec(scenario.fault() ?? '')?.[1], types, name)
      assert.ok(
        bench.lines.some(line => UNREAD.test(line)),
        name
      )
      const { ended, unread, entries } = noteOf(bench, scenario)
      assert.equal(ended, undefined, name)
      assert.deepEqual(unread?.sort().join(', '), types, name)
      assert.equal(entries.length, name === 'no answer' ? 0 : 1, name)
      assert.ok(!commands(bench).includes('logout'), name)
      await bench.home(scenario.folder() ?? '')
      assert.equal(bench.keysOf(scenario.folder() ?? '').length, 2, name)
    }
  })

  it('takes them as not read while the code of the scenario still runs', async () => {
    const { bench, scenario, ltc, btc } = await started()
    await bench.run(scenario.endScenario(false, false))
    assert.match(
      scenario.fault() ?? '',
      /the scenario's own code still ran as its/
    )
    const { ended, unread } = noteOf(bench, scenario)
    assert.deepEqual([ended, unread], [undefined, []])
    // What it sends now holds the keys, though nobody saw it:
    bench.peer.send({
      ...{ from: ltc, currency: 'litecoin', amount: '1000', txid: 'swap1' },
      file: swapOf('litecoin', 'bitcoin', btc)
    })
    bench.pool.otherwise = { outcome: 'recovered' }
    const folder = await bench.load(scenario.folder() ?? '')
    const [settled] = await bench.run(
      settleFolders(bench.deps, [folder], {
        ...{ keepKeys: false, repeats: true, patienceMs: HOURS }
      })
    )
    assert.equal(settled.state, 'held')
    assert.equal(bench.keysOf(folder.name).length, 2)
  })

  it('says so before it ended, and when run.json could not be written', async () => {
    const { bench, scenario } = await started()
    assert.match(scenario.fault() ?? '', UNREAD)
    const inner = bench.s3.onCall
    bench.s3.onCall = (method, name) => {
      inner(method, name)
      if (method === 'PUT') throw new Error('The Space is away')
    }
    await bench.run(scenario.endScenario(true))
    assert.match(scenario.fault() ?? '', /the escrow did not take/)
    bench.s3.onCall = inner
    assert.equal(noteOf(bench, scenario).ended, undefined)
  })
})

describe('the way home of a command', () => {
  it('keeps the keys of a scenario that did not pass', async () => {
    const { bench, scenario } = await started()
    await bench.run(scenario.endScenario(false))
    bench.pool.otherwise = { outcome: 'recovered' }
    await bench.home(scenario.folder() ?? '')
    assert.equal(bench.keysOf(scenario.folder() ?? '').length, 2)
    assert.equal(bench.pool.recovers.length, 1)
    assert.ok(said(bench, 'stays under open/: its scenario did not pass'))
    assert.ok(said(bench, 'escrow sweep brings home what is left'))
  })

  it('asks for the costs of a lease again, and names one that fails', async () => {
    const bench = fundedBench()
    const scenario = bench.scenario()
    await bench.run(scenario.live.lease('litecoin'))
    await bench.run(scenario.endScenario(true))
    bench.answers.release = async () => [{ txid: 'back1', feeUsd: 0.5 }]
    const costs = await bench.home(scenario.folder() ?? '')
    assert.equal(costs.get(scenario.folder() ?? '')?.costUsd, 0.5)

    const other = bench.scenario()
    await bench.run(other.live.lease('litecoin'))
    await bench.run(other.endScenario(true))
    bench.answers.release = async () => {
      throw refusal('unresolved')
    }
    await bench.home(other.folder() ?? '')
    assert.ok(
      said(bench, 'goes on with the return of the litecoin lease by itself')
    )
  })

  it('counts the returns that are open still among the leases it asks for at once', async () => {
    const bench = fundedBench()
    const { name } = await bench.makeFolder()
    const folder = await bench.load(name)
    await folder.note(run => {
      for (let n = 0; n < 60; ++n) {
        run.leases.push({ leaseId: `lease-${n}`, chain: 'litecoin' })
      }
    })
    let now = 0
    let most = 0
    bench.client.openReturns = () => 30
    bench.answers.release = async () => {
      most = Math.max(most, ++now)
      await bench.deps.sleep(60_000)
      --now
      return []
    }
    await bench.home(name)
    assert.equal(most, 22)
    assert.equal(bench.asked.released.length, 60)
    assert.ok(said(bench, 'at once, 30 begun before: the other 38 wait'))
  })

  it('ends after 30 minutes, and leaves what is under way to a sweep', async () => {
    const { bench, scenario } = await started()
    await bench.run(scenario.endScenario(true))
    bench.pool.minutes = 45
    const start = bench.clock.now().getTime()
    await bench.home(scenario.folder() ?? '')
    assert.equal(bench.clock.now().getTime() - start, WAY_HOME_MS)
    assert.ok(said(bench, 'stays under open/: it is not finished'))
    assert.equal(bench.keysOf(scenario.folder() ?? '').length, 2)
  })

  it('reads and finishes at most eight of its folders at once', async () => {
    const bench = fundedBench()
    const names: string[] = []
    for (let i = 0; i < 20; ++i) names.push((await bench.makeFolder()).name)
    const { listObjects } = bench.s3
    let now = 0
    let most = 0
    bench.s3.listObjects = async (...args) => {
      most = Math.max(most, ++now)
      await bench.deps.sleep(1000)
      --now
      return await listObjects(...args)
    }
    await bench.home(...names)
    assert.equal(most, 8)
    assert.equal(
      bench.objects().filter(name => name.startsWith('open/')).length,
      0
    )
  })

  it('takes 17 folders in five rounds of four', async () => {
    const bench = fundedBench()
    const names: string[] = []
    for (let i = 0; i < 17; ++i) names.push((await bench.makeFolder()).name)
    bench.pool.minutes = 5
    const start = bench.clock.now().getTime()
    await bench.home(...names)
    assert.equal(bench.clock.now().getTime() - start, 25 * 60_000)
    assert.equal(bench.pool.most.recover, 4)
    assert.equal(
      bench.objects().filter(name => name.startsWith('open/')).length,
      0
    )

    // Too slow for that: nothing starts after the 30 minutes.
    const slow = fundedBench()
    const more: string[] = []
    for (let i = 0; i < 17; ++i) more.push((await slow.makeFolder()).name)
    slow.pool.minutes = 14
    await slow.home(...more)
    assert.ok(slow.pool.recovers.every(({ minute }) => minute <= 30))
    // Two rounds are home, and the third was not waited for:
    const left = more.filter(name => slow.keysOf(name).length > 0)
    assert.equal(left.length, 17 - 8)
    for (const name of more) {
      const lines = slow.lines.filter(line => line.includes(`${name}: `))
      assert.equal(lines.length, 1, name)
      assert.match(
        lines[0],
        left.includes(name)
          ? /stays under open\/: (it is not finished|no time was left for it)$/
          : /all is home$/
      )
    }
    // A sweep finishes them:
    slow.pool.minutes = 0
    const folders = await Promise.all(
      left.map(async name => await slow.load(name))
    )
    await slow.run(
      settleFolders(slow.deps, folders, {
        ...{ keepKeys: false, repeats: true, isSweep: true },
        patienceMs: 45 * 60_000
      })
    )
    assert.ok(slow.objects().every(name => /^swept\/.*json$/.test(name)))
  })

  it('names what it could not finish, and never throws', async () => {
    const bench = fundedBench()
    const down = await bench.makeFolder()
    bench.pool.onRecover = async () => {
      throw refusal('engine unavailable', true)
    }
    await bench.home(down.name, '2026-12-01T00:00:00.000Z-gone-ios-app')
    assert.ok(said(bench, `${down.name}: stays under open/: the pool is down`))
    assert.ok(said(bench, 'gone-ios-app: all is home'))

    const away = fundedBench()
    const { name } = await away.makeFolder()
    away.s3.onCall = () => {
      throw new Error('The Space is away')
    }
    await away.home(name)
    assert.ok(said(away, `${name}: stays under open/`))

    const kept = fundedBench()
    const folder = await kept.makeFolder()
    kept.pool.otherwise = failed('not a wallet type of the pool')
    await kept.home(folder.name)
    assert.ok(said(kept, 'not a wallet type of the pool'))
  })

  it('adds up costs with no crumbs', () => {
    assert.equal(usdOf([0.1, 0.2]), 0.3)
  })
})
