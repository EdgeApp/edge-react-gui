import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import type { EntryNote, EscrowFolder, KeyNote, RunNote } from './escrow'
import { type GoOn, type PoolCode, PoolFault, type Recovery } from './pool'
import { forgetAll } from './redact'
import {
  holdOf,
  type KeyFacts,
  type Settled,
  settleFolders,
  type SettleOptions,
  unfitOf,
  verdictOf
} from './settle'
import {
  type EscrowBench,
  escrowBench,
  failed,
  type FolderSpec,
  HOURS,
  refusal,
  type Word
} from './test/escrowBench'

const MINUTES = 60 * 1000

afterEach(() => {
  forgetAll()
})

/** What `escrow sweep` asks for. */
const SWEEP: SettleOptions = {
  keepKeys: false,
  patienceMs: 45 * MINUTES,
  repeats: true,
  isSweep: true
}
/** What a command asks for on its own way home. */
const OWN: SettleOptions = {
  keepKeys: true,
  patienceMs: 30 * MINUTES,
  repeats: false
}

const settle = async (
  bench: EscrowBench,
  folders: EscrowFolder[],
  options = SWEEP
): Promise<Settled[]> =>
  await bench.clock.run(settleFolders(bench.deps, folders, options))

const sorted = (texts: Array<string | undefined>): string[] =>
  texts.map(String).sort((a, b) => (a < b ? -1 : 1))

const swap = (over: Partial<EntryNote> = {}): EntryNote => ({
  kind: 'swap',
  currency: 'litecoin',
  nativeAmount: '5000',
  txid: 'swap1',
  feeNative: '100',
  state: 'entered',
  received: { currency: 'thorchainrune', nativeAmount: '700' },
  date: '2026-12-10T11:00:00.000Z',
  inBlock: true,
  payoutSeen: false,
  ...over
})
const send = (over: Partial<EntryNote> = {}): EntryNote => ({
  kind: 'send',
  currency: 'litecoin',
  nativeAmount: '5000',
  txid: 'send1',
  feeNative: '100',
  state: 'waiting',
  date: '2026-12-10T11:00:00.000Z',
  inBlock: true,
  explained: true,
  ...over
})
const withEntries =
  (...entries: EntryNote[]) =>
  (run: RunNote): void => {
    run.entries = entries
  }

/** The state of one new folder after the pool answered a word for its keys. */
async function stateAfter(
  spec: FolderSpec,
  options = SWEEP,
  prepare: (bench: EscrowBench, folder: EscrowFolder) => void = () => {}
): Promise<{ settled: Settled; keys: number; bench: EscrowBench }> {
  const bench = escrowBench()
  const folder = await bench.makeFolder(spec)
  prepare(bench, folder)
  const [settled] = await settle(bench, [folder], options)
  return { settled, keys: bench.keysOf(folder.name).length, bench }
}

describe('verdictOf', () => {
  const WALLET: KeyNote = {
    ...{ n: 1, name: '', walletType: 'wallet:litecoin', kind: 'wallet' }
  }
  const WIF: KeyNote = { ...WALLET, kind: 'wif' }
  const OPEN = { id: 'a', purpose: 'fund', txid: undefined }
  const PAYMENT = { currency: 'litecoin', nativeAmount: '100000' }

  const factsOf = (
    outcome: string,
    over: Partial<KeyFacts> & { fund?: 'asked' | 'paid' | 'refused' } = {}
  ): KeyFacts => {
    const { fund, ...rest } = over
    return {
      key: WALLET,
      run: {
        ...{ opened: '', runId: '', lane: '', scenario: '', surface: '' },
        ...{ keys: [], leases: [], entries: [], tried: [] },
        funds:
          fund == null
            ? []
            : [{ requestId: 'r', key: 1, state: fund, ...PAYMENT }]
      },
      result: { name: 'key-1', outcome, reason: undefined, sent: [], dust: [] },
      isHeld: false,
      keepsKeys: false,
      ...rest
    }
  }
  const deletes = (...args: Parameters<typeof factsOf>): boolean =>
    verdictOf(factsOf(...args)).deletes

  it('lets a key go on the word of the pool for it, and on no other', () => {
    for (const key of [WALLET, WIF]) {
      for (const fund of ['paid', 'refused', undefined] as const) {
        assert.equal(deletes('recovered', { key, fund }), true)
        assert.equal(deletes('dust', { key, fund }), true)
      }
    }
    assert.equal(deletes('empty', { fund: 'paid' }), true)
    for (const outcome of ['failed', '', 'Empty', 'swept', 'toString']) {
      assert.equal(deletes(outcome), false, outcome)
    }
    assert.equal(deletes('empty', { result: undefined }), false)
  })

  it('keeps an empty one-run key whose money is not known to have left', () => {
    const swept = (inBlock: boolean): KeyNote => ({
      ...WIF,
      sweep: { txid: 'a', inBlock }
    })
    assert.equal(deletes('empty', { key: WIF }), true)
    assert.equal(deletes('empty', { key: WIF, fund: 'refused' }), true)
    assert.equal(deletes('empty', { key: swept(true), fund: 'paid' }), true)
    for (const key of [WIF, swept(false)]) {
      for (const fund of ['asked', 'paid'] as const) {
        assert.deepEqual(
          verdictOf(factsOf('empty', { key, fund, openPayments: [] })),
          { deletes: false, reason: 'empty, and not known to be swept' }
        )
      }
    }
  })

  it('keeps every key while the folder is held, or of a run that keeps them', () => {
    for (const outcome of ['recovered', 'dust', 'empty']) {
      assert.equal(deletes(outcome, { isHeld: true }), false)
      assert.equal(deletes(outcome, { keepsKeys: true }), false)
    }
  })

  it('keeps a key that an open payment may be on its way to', () => {
    const fund = 'asked'
    for (const outcome of ['empty', 'dust']) {
      // Nobody told which are open:
      assert.equal(deletes(outcome, { fund }), false)
      assert.equal(deletes(outcome, { fund, openPayments: [] }), true)
      const same = [{ ...OPEN, ...PAYMENT }]
      assert.equal(deletes(outcome, { fund, openPayments: same }), false)
      const other = [{ ...OPEN, ...PAYMENT, nativeAmount: '1' }]
      assert.equal(deletes(outcome, { fund, openPayments: other }), true)
      // By its id, when that is known:
      const named = factsOf(outcome, { openPayments: same })
      for (const [id, expected] of [
        ['a', false],
        ['b', true]
      ] as const) {
        named.run.funds = [
          { requestId: 'r', key: 1, state: fund, id, ...PAYMENT }
        ]
        assert.equal(verdictOf(named).deletes, expected)
      }
    }
    // A payment to another key says nothing of this one:
    const key = { ...WALLET, n: 2 }
    assert.equal(deletes('empty', { key, fund }), true)
  })

  it('tells a reason only when it is a code', () => {
    const reasonFor = (reason?: string): string => {
      const facts = factsOf('failed')
      facts.result = { ...facts.result!, reason }
      const verdict = verdictOf(facts)
      assert.ok(!verdict.deletes)
      return verdict.reason
    }
    assert.equal(reasonFor('sent, not confirmed'), 'sent, not confirmed')
    assert.equal(reasonFor('INSUFFICIENT_FUNDS'), 'INSUFFICIENT_FUNDS')
    for (const reason of [
      undefined,
      'LVuDpNCSSj6pQ7t9Pv6d6sUk',
      'x'.repeat(99)
    ]) {
      assert.equal(reasonFor(reason), 'a reason that is not known')
    }
  })
})

describe('holdOf', () => {
  const START = Date.parse('2026-12-10T12:00:00.000Z')

  /** For how many hours from now a new folder of this kind is held. */
  const heldFor = async (spec: FolderSpec): Promise<number> => {
    const bench = escrowBench()
    const folder = await bench.makeFolder(spec)
    assert.equal(unfitOf(folder), undefined)
    const hold = holdOf(folder, new Date(START))
    if (hold == null) return 0
    const until = hold.until.getTime()
    assert.ok(holdOf(folder, new Date(until - 1)) != null)
    assert.equal(holdOf(folder, new Date(until)), undefined)
    return (until - START) / HOURS
  }

  it('counts 72 hours from what may still bring money', async () => {
    const ageMs = 5 * HOURS
    const held = async (...entries: EntryNote[]): Promise<number> =>
      await heldFor({ ageMs, change: withEntries(...entries) })
    assert.equal(await held(swap()), 71)
    assert.equal(await held(swap({ payoutSeen: undefined })), 71)
    assert.equal(await held(swap({ payoutSeen: true })), 0)
    assert.equal(await held(send({ explained: false })), 71)
    assert.equal(await held(send({ explained: undefined })), 71)
    assert.equal(await held(send()), 0)
    // One that is over, but that no block had, can still be dropped:
    for (const inBlock of [false, undefined]) {
      assert.equal(await held(send({ inBlock })), 71)
      assert.equal(await held(swap({ payoutSeen: true, inBlock })), 71)
    }
    // What explains a send says nothing of a swap:
    assert.equal(await held(swap({ explained: true })), 71)
    // The last one counts, and none from before the folder:
    const early = send({ explained: false, date: '1970-01-01T00:00:00.000Z' })
    assert.equal(await held(early), 67)
    assert.equal(await held(swap(), early), 71)
  })

  it('counts from the start when nobody read the wallets to the end', async () => {
    const ageMs = 4 * HOURS
    assert.equal(await heldFor({ ageMs, ended: 'unread' }), 68)
    assert.equal(await heldFor({ ageMs, ended: 'unread', isFunded: false }), 68)
    assert.equal(await heldFor({ ageMs, ended: 'died' }), 68)
    // Its last notes may be missing, so it does not matter what it has:
    assert.equal(await heldFor({ ageMs, ended: 'died', isFunded: false }), 68)
    const noWallets = { ended: 'died', isFunded: false, wallets: 0 } as const
    assert.equal(await heldFor({ ageMs, ...noWallets }), 0)
    const change = (run: RunNote): void => {
      run.leases = [{ leaseId: 'lease-1', chain: 'ripple' }]
    }
    assert.equal(
      await heldFor({ ageMs, ended: 'died', isFunded: false, change }),
      68
    )
    const refused = (run: RunNote): void => {
      run.funds[0].state = 'refused'
    }
    assert.equal(await heldFor({ ageMs, ended: 'died', change: refused }), 68)
    const asked = (run: RunNote): void => {
      run.funds[0].state = 'asked'
    }
    assert.equal(await heldFor({ ageMs, ended: 'died', change: asked }), 68)
    // With no key there is nothing to hold:
    assert.equal(await heldFor({ ageMs, ended: 'unread', wallets: 0 }), 0)
  })
})

describe('settleFolders', () => {
  it('brings a passed folder home and moves it to swept/', async () => {
    const bench = escrowBench()
    const entries = [send(), swap({ state: 'waiting', payoutSeen: true })]
    const folder = await bench.makeFolder({
      ...{ wallets: 1, wifs: 1, change: withEntries(...entries) }
    })
    const wif = bench.secretOf(folder, 2)
    const sent = {
      ...{ currency: 'litecoin', nativeAmount: '9', txid: 'home1' },
      ...{ feeNative: '1', feeUsd: 0.125 }
    }
    bench.pool.otherwise = { outcome: 'recovered', sent: [sent] }
    const [settled] = await settle(bench, [folder], OWN)
    assert.equal(settled.state, 'swept')
    assert.equal(settled.refused, 0)
    // Each txid once, though two keys told of one:
    assert.deepEqual(
      [...settled.costs].sort(([a], [b]) => (a < b ? -1 : 1)),
      [
        ['home1', 0.125],
        ['send1', 0.75],
        ['swap1', 0.75]
      ]
    )
    assert.deepEqual(bench.objects(), [`swept/${folder.name}/run.json`])
    const run = bench.runOf(folder.name, 'swept')
    assert.equal(run.swept, '2026-12-10T12:00:00.000Z')
    assert.deepEqual(
      run.keys.map(({ outcome, reason }) => [outcome, reason]),
      [
        ['recovered', undefined],
        ['recovered', undefined]
      ]
    )
    assert.deepEqual(
      run.entries.map(({ state }) => state),
      ['entered', 'entered']
    )
    // It is nobody's day, and the ledger still says whose cost it is:
    const who = {
      ...{ runId: 'run-1', lane: 'way-home', surface: 'ios-app' },
      scenario: 'funds-a/send/litecoin#plain'
    }
    const [{ minute, ...recover }] = bench.pool.recovers
    assert.equal(minute, 0)
    assert.deepEqual(
      { ...recover, keys: recover.keys.map(({ name }) => name) },
      { folder: folder.name, keys: ['key-1', 'key-2'], ...who }
    )
    assert.equal(recover.keys[0].privateKeys != null, true)
    assert.deepEqual(recover.keys[1], {
      ...{ name: 'key-2', walletType: 'wallet:litecoin', wif }
    })
    assert.deepEqual(bench.pool.records[0], {
      ...{ kind: 'send', currency: 'litecoin', nativeAmount: '5000' },
      ...{ txid: 'send1', feeNative: '100', ...who }
    })
    assert.deepEqual(bench.pool.records[1].received, {
      currency: 'thorchainrune',
      nativeAmount: '700'
    })
    assert.equal(bench.pool.budgets, 0)
  })

  it('keeps the keys of a run that did not pass, on its own way home', async () => {
    for (const ended of ['failed', 'unread', 'died'] as const) {
      const spec = { ended, ageMs: 80 * HOURS }
      const own = await stateAfter(spec, OWN)
      assert.deepEqual([own.settled.state, own.keys], ['left', 1], ended)
      assert.equal(own.bench.pool.recovers.length, 1)
      assert.deepEqual(own.bench.runOf(own.settled.folder).tried, [])
      const swept = await stateAfter(spec)
      assert.deepEqual([swept.settled.state, swept.keys], ['swept', 0], ended)
    }
  })

  it('brings a held folder home and keeps its keys until the 72 hours are over', async () => {
    const died = { ended: 'died' } as const
    const cases: Array<[string, FolderSpec]> = [
      ['swap1', { change: withEntries(swap()) }],
      ['send1', { change: withEntries(send({ explained: false })) }],
      [
        'send1 was seen in no block',
        { change: withEntries(send({ inBlock: false })) }
      ],
      ['its scenario died', died],
      ['its scenario died', { ...died, wallets: 2 }],
      ['not all its wallets were read', { ended: 'unread' }],
      [
        'its end was not seen whole',
        {
          ended: 'unread',
          change: run => {
            run.unread = []
          }
        }
      ]
    ]
    for (const [why, spec] of cases) {
      for (const options of [OWN, SWEEP]) {
        const { settled, keys, bench } = await stateAfter(
          spec,
          { ...options, keepKeys: false },
          ({ pool }) => {
            pool.otherwise = { outcome: 'recovered' }
          }
        )
        assert.deepEqual(
          [settled.state, settled.hold?.why, keys],
          ['held', why, spec.wallets ?? 1]
        )
        // It was asked for once, whoever asked, and that is no tried day:
        assert.equal(bench.pool.recovers.length, 1)
        const { tried, heldTurn } = bench.runOf(settled.folder)
        assert.deepEqual(tried, [])
        assert.equal(
          heldTurn,
          options.isSweep === true ? '2026-12-10' : undefined
        )

        await bench.clock.pass(72 * HOURS)
        const again = await bench.load(settled.folder)
        assert.equal((await settle(bench, [again]))[0].state, 'swept')
        assert.deepEqual(bench.keysOf(settled.folder), [])
      }
    }
  })

  /** Forgets that money was seen to leave the first of two wallets. */
  const unseen: FolderSpec = {
    wallets: 2,
    change: run => {
      run.keys[0].left = undefined
    }
  }
  const WHY = 'key 1 got more than came home or was seen to leave it'

  it('holds every key when a paid wallet is empty and nothing was seen to leave it', async () => {
    for (const options of [OWN, SWEEP]) {
      const { settled, keys, bench } = await stateAfter(unseen, options)
      assert.deepEqual(
        [settled.state, settled.hold?.why, keys],
        ['held', WHY, 2]
      )
      // From the scenario's end, which was 110 minutes ago:
      assert.equal(
        settled.hold?.until.toISOString(),
        '2026-12-13T10:10:00.000Z'
      )
      // An answer that says nothing new does not end it:
      await bench.clock.pass(24 * HOURS)
      bench.pool.otherwise = failed('blocked: pool funds')
      const { folder } = settled
      const [next] = await settle(bench, [await bench.load(folder)])
      assert.equal(next.state, 'held')
      bench.pool.otherwise = { outcome: 'empty' }
      const [third] = await settle(bench, [await bench.load(folder)])
      assert.deepEqual([third.state, third.hold?.why], ['held', WHY])
      // The time does:
      await bench.clock.pass(48 * HOURS)
      const [last] = await settle(bench, [await bench.load(folder)])
      assert.equal(last.state, 'swept')
    }
    // One whose answer was lost may have been paid. A refused one was not:
    for (const [state, end] of [
      ['asked', 'held'],
      ['refused', 'swept']
    ] as const) {
      const change = (run: RunNote): void => {
        unseen.change?.(run)
        run.funds[0].state = state
      }
      const { settled } = await stateAfter({ ...unseen, change })
      assert.equal(settled.state, end, state)
    }
  })

  it('goes by what was paid to a wallet, less all that is known to have left', async () => {
    const sent = (
      nativeAmount: string,
      feeNative = '1000',
      of = 'litecoin'
    ): Recovery['results'][number]['sent'][number] => ({
      ...{ currency: of, nativeAmount, feeNative },
      ...{ txid: `home-${of}`, feeUsd: 0.125 }
    })
    const dust = (nativeAmount: string | null): Word => ({
      outcome: 'dust',
      dust: [{ currency: 'litecoin', nativeAmount }]
    })
    const empty = { outcome: 'empty' }
    const home = (...sent: Recovery['results'][number]['sent']): Word => ({
      outcome: 'recovered',
      sent
    })
    // 100000 was paid. What its account showed, the answer, and what follows:
    const cases: Array<[Record<string, string> | undefined, Word, string]> = [
      [{ litecoin: '100000' }, empty, 'swept'],
      // A hundredth is dust, and no more than that:
      [{ litecoin: '99000' }, empty, 'swept'],
      [{ litecoin: '98999' }, empty, 'held'],
      // A small send says nothing of the rest, nor does a fee elsewhere:
      [{ litecoin: '110' }, empty, 'held'],
      [{ base: '100000' }, empty, 'held'],
      // `dust` is as `empty` is, but for what is there still:
      [undefined, { outcome: 'dust' }, 'held'],
      [undefined, dust(null), 'held'],
      [undefined, dust('5000'), 'held'],
      [{ litecoin: '95000' }, dust('5000'), 'swept'],
      // What the pool brought home counts with its fee:
      [undefined, home(sent('99000')), 'swept'],
      [undefined, home(sent('49000')), 'held'],
      [{ litecoin: '50000' }, home(sent('49000')), 'swept'],
      [undefined, home(sent('a lot')), 'held'],
      [undefined, home(), 'swept'],
      // More had come in, and is gone as well:
      [{ litecoin: '-50000' }, home(sent('99000')), 'held']
    ]
    for (const [left, word, state] of cases) {
      const change = (run: RunNote): void => {
        run.keys[0].left = left
      }
      const { settled, keys } = await stateAfter(
        { wallets: 2, change },
        OWN,
        (bench, folder) => {
          bench.pool.words.set(bench.secretOf(folder, 1), [word])
        }
      )
      const what = JSON.stringify([left, word])
      assert.equal(settled.state, state, what)
      assert.equal(settled.hold?.why, state === 'held' ? WHY : undefined, what)
      assert.equal(keys, state === 'held' ? 2 : 0, what)
    }

    // A token and the coin that pays its fees, each by itself:
    for (const [left, state] of [
      [{ base: '5' }, 'held'],
      [{ base: '5', 'base-usdc': '3000' }, 'swept']
    ] as const) {
      const change = (run: RunNote): void => {
        const [fund] = run.funds
        Object.assign(run.keys[0], { walletType: 'wallet:base', left })
        run.funds = [
          { ...fund, currency: 'base', nativeAmount: '1000' },
          { ...fund, currency: 'base-usdc', nativeAmount: '5000' }
        ]
      }
      const bench = escrowBench()
      // Its file is named by its type, so that goes in before the key:
      const folder = await bench.makeFolder({ wallets: 0 })
      await folder.addKey(
        { name: 'Base', walletType: 'wallet:base', kind: 'wallet' },
        { baseKey: 'made up seed words of a base wallet end' }
      )
      await folder.note(run => {
        const paid = { requestId: 'r', key: 1, state: 'paid' } as const
        run.funds = [{ ...paid, currency: 'litecoin', nativeAmount: '1' }]
        change(run)
      })
      bench.pool.otherwise = home(
        sent('2000', '100', 'base-usdc'),
        sent('795', '100', 'base')
      )
      const [settled] = await settle(bench, [folder])
      assert.equal(settled.state, state)
    }
  })

  it('does not miss what Solana keeps in a wallet, and not a bit more', async () => {
    const REST = 1238880
    const cases: Array<[string, number, boolean, string]> = [
      // All is home but for that, of 0.01 SOL and of 0.1:
      ['solana', 10_000_000 - REST - 5000, true, 'swept'],
      ['solana', 10_000_000 - REST - 5000 - 100_000, true, 'swept'],
      // More than a hundredth of the payment is missing beside it:
      ['solana', 10_000_000 - REST - 5000 - 100_001, true, 'held'],
      // Nothing of the coin came home, so nothing says that this is the rest:
      ['solana', 0, false, 'held'],
      ['litecoin', 10_000_000 - REST - 5000, true, 'held']
    ]
    for (const [currency, amount, isSent, state] of cases) {
      const bench = escrowBench()
      const folder = await bench.makeFolder({ wallets: 0 })
      await folder.addKey(
        { name: 'One', walletType: `wallet:${currency}`, kind: 'wallet' },
        { [`${currency}Key`]: 'made up seed words of a small wallet end' }
      )
      await folder.note(run => {
        run.funds = [
          {
            requestId: 'r',
            key: 1,
            state: 'paid',
            currency,
            nativeAmount: '10000000'
          }
        ]
        if (!isSent) {
          run.keys[0].left = { [currency]: String(10_000_000 - REST) }
        }
      })
      const sent = {
        currency,
        nativeAmount: String(amount),
        feeNative: '5000',
        txid: 'home1',
        feeUsd: 0
      }
      bench.pool.otherwise = {
        outcome: isSent ? 'recovered' : 'empty',
        sent: isSent ? [sent] : []
      }
      const [settled] = await settle(bench, [folder])
      assert.equal(settled.state, state, `${currency} ${amount}`)
    }
  })

  it('takes an empty wallet that the pool emptied itself as done', async () => {
    const sent = {
      ...{ currency: 'litecoin', nativeAmount: '99000', txid: 'home1' },
      ...{ feeNative: '1000', feeUsd: 0.125 }
    }
    for (const word of [
      { outcome: 'recovered', sent: [sent] },
      { ...failed('out of time'), sent: [sent] }
    ]) {
      // The keys of a failed scenario stay after that first answer:
      const { settled, keys, bench } = await stateAfter(
        { ...unseen, ended: 'failed' },
        OWN,
        (bench, folder) => {
          bench.pool.words.set(bench.secretOf(folder, 1), [
            word,
            { outcome: 'empty' }
          ])
        }
      )
      assert.deepEqual([settled.state, keys], ['left', 2])
      const again = await bench.load(settled.folder)
      assert.equal((await settle(bench, [again]))[0].state, 'swept')
    }
  })

  it('ends the hold of a wallet whose answer was lost, like any other', async () => {
    const { settled, bench } = await stateAfter(unseen, OWN, ({ pool }) => {
      // The pool brought all home, and nobody heard of it:
      pool.onRecover = async () => {
        throw refusal('unresolved')
      }
    })
    assert.equal(settled.state, 'left')
    bench.pool.onRecover = undefined
    const states: string[] = []
    for (let day = 0; day < 4; ++day) {
      const [next] = await settle(bench, [await bench.load(settled.folder)])
      states.push(next.state)
      if (next.state === 'swept') break
      await bench.clock.pass(24 * HOURS)
    }
    assert.deepEqual(states, ['held', 'held', 'held', 'swept'])
  })

  it('goes by whether it was held as the call began', async () => {
    // The hold ends while the pool works:
    const { settled, keys } = await stateAfter(
      { ageMs: 71.9 * HOURS, ended: 'died' },
      SWEEP,
      ({ pool }) => {
        pool.minutes = 20
      }
    )
    assert.deepEqual(
      [settled.state, settled.hold, keys],
      ['held', undefined, 1]
    )
  })

  it('keeps a key of which the answer says nothing sure', async () => {
    const answers: Array<[string, (all: Recovery['results']) => unknown[]]> = [
      ['the pool said nothing of this key', () => []],
      [
        'the pool said nothing of this key',
        all => all.map(item => ({ ...item, name: 'key-9' }))
      ],
      ['the pool said nothing of this key', all => [...all, ...all]],
      [
        'an outcome that is not known',
        all => all.map(item => ({ ...item, outcome: 'gone' }))
      ]
    ]
    for (const [reason, edit] of answers) {
      const { settled, keys, bench } = await stateAfter(
        {},
        SWEEP,
        ({ pool }) => {
          pool.onRecover = async ({ keys }) => ({
            recovered: true,
            results: edit(
              keys.map(({ name }) => ({
                ...{ name, outcome: 'empty', reason: undefined },
                ...{ sent: [], dust: [] }
              }))
            ) as Recovery['results']
          })
        }
      )
      assert.deepEqual(
        [settled.state, settled.reason, keys],
        ['left', reason, 1]
      )
      // It is no answer that another call would mend:
      assert.equal(bench.pool.recovers.length, 1)
      assert.deepEqual(bench.runOf(settled.folder).tried, ['2026-12-10'])
    }
  })

  it('does not touch a folder that does not add up', async () => {
    const noDate =
      'its run.json lacks a date that says how long its keys are kept'
    const dated = (date?: string): FolderSpec => ({
      change: withEntries(send({ explained: false, date }))
    })
    const cases: Array<[string, FolderSpec]> = [
      [noDate, dated()],
      [noDate, dated('yesterday')],
      [noDate, dated('1')],
      [noDate, dated('2026-13-45T00:00:00.000Z')],
      [
        noDate,
        {
          ended: 'died',
          change: run => {
            run.opened = 'once'
          }
        }
      ],
      // Dates that only an answer would make a rule need:
      [
        noDate,
        {
          change: run => {
            Object.assign(run.ended ?? {}, { at: 'soon' })
          }
        }
      ],
      [noDate, { change: withEntries(send({ date: 'soon' })) }]
    ]
    for (const [problem, spec] of cases) {
      const { settled, keys, bench } = await stateAfter(spec)
      assert.deepEqual(
        [settled.state, settled.reason, keys],
        ['unfit', problem, 1]
      )
      assert.deepEqual(bench.pool.recovers, [])
      assert.deepEqual(bench.pool.records, [])
    }
    // A date that no rule needs may lack:
    const fine = { change: withEntries(send({ date: undefined })) }
    assert.equal((await stateAfter(fine)).settled.state, 'swept')

    // And what `load` found wrong:
    const bench = escrowBench()
    const { name } = await bench.makeFolder()
    bench.put(`open/${name}/run.json`, '{')
    const before = bench.objects()
    const [settled] = await settle(bench, [await bench.load(name)])
    assert.equal(settled.state, 'unfit')
    assert.deepEqual(bench.objects(), before)
  })

  it('does not send a folder of which one key cannot be read', async () => {
    const { settled, keys, bench } = await stateAfter(
      { wallets: 2 },
      SWEEP,
      (bench, folder) => {
        bench.put(bench.keysOf(folder.name)[1], 'private-words')
      }
    )
    assert.equal(settled.state, 'unfit')
    assert.match(settled.reason ?? '', /^its key 2 cannot be read/)
    assert.equal(keys, 2)
    assert.deepEqual(bench.pool.recovers, [])
  })

  it('asks for the open payments only when a key hangs on them', async () => {
    const asked = (run: RunNote): void => {
      for (const fund of run.funds) fund.state = 'asked'
    }
    const open = {
      ...{ id: 'a', purpose: 'fund', currency: 'litecoin' },
      ...{ nativeAmount: '100000', txid: undefined }
    }
    // One for all the answers of a round:
    const clear = await stateAfter({ wallets: 60, change: asked })
    assert.equal(clear.settled.state, 'swept')
    assert.equal(clear.bench.pool.budgets, 1)

    const blocked = await stateAfter({ change: asked }, SWEEP, ({ pool }) => {
      pool.onBudget = async () => [open]
    })
    assert.deepEqual(
      [blocked.settled.state, blocked.settled.reason, blocked.keys],
      ['left', 'a payment to it is open', 1]
    )
    for (const isDown of [false, true]) {
      const mute = await stateAfter({ change: asked }, SWEEP, ({ pool }) => {
        pool.onBudget = async () => {
          throw refusal('engine unavailable', isDown)
        }
      })
      assert.deepEqual(
        [mute.settled.state, mute.keys],
        [isDown ? 'down' : 'left', 1]
      )
    }
    // One that came home, or is kept anyway, needs none:
    for (const outcome of ['recovered', 'failed']) {
      const { bench } = await stateAfter(
        { change: asked },
        SWEEP,
        ({ pool }) => {
          pool.otherwise = { outcome }
        }
      )
      assert.equal(bench.pool.budgets, 0)
    }
    const held = await stateAfter({ change: asked, ended: 'died' })
    assert.equal(held.bench.pool.budgets, 0)
  })

  it('asks again for the unfinished keys alone, after the pause of their reason', async () => {
    const bench = escrowBench()
    const folder = await bench.makeFolder({ wallets: 3, wifs: 1 })
    const say = (n: number, ...words: Array<string | null>): void => {
      bench.pool.words.set(
        bench.secretOf(folder, n),
        words.map(word =>
          word == null ? { outcome: 'recovered' } : failed(word)
        )
      )
    }
    say(1, null)
    say(2, 'wallets loading', 'wallets loading', 'busy', 'out of time', null)
    say(3, 'refused by the engine')
    say(4, 'sent, not confirmed', 'wallet on hold', null)
    let calls = 0
    bench.pool.onRecover = async () => {
      // The second call reads for a minute:
      if (++calls === 2) await bench.deps.sleep(MINUTES)
      return undefined
    }
    const [settled] = await settle(bench, [folder])
    assert.deepEqual(
      bench.pool.recovers.map(({ minute, keys }) => [
        Math.round(minute * 60),
        keys.map(({ name }) => name).join(' ')
      ]),
      [
        [0, 'key-1 key-2 key-3 key-4'],
        [20, 'key-2 key-4'],
        [80, 'key-2 key-4'],
        [200, 'key-2'],
        [320, 'key-2']
      ]
    )
    assert.deepEqual(
      [settled.state, settled.reason],
      ['left', 'refused by the engine']
    )
    assert.equal(bench.keysOf(folder.name).length, 1)
  })

  it('goes once for each key on the way home of a command', async () => {
    const { settled, bench } = await stateAfter({}, OWN, ({ pool }) => {
      pool.otherwise = failed('wallets loading')
    })
    assert.equal(settled.state, 'left')
    assert.equal(bench.pool.recovers.length, 1)
  })

  it('sends 50 keys in a call, one call after another', async () => {
    const { settled, bench } = await stateAfter({ wallets: 120 }, SWEEP, b => {
      b.pool.minutes = 1
    })
    assert.equal(settled.state, 'swept')
    assert.deepEqual(
      bench.pool.recovers.map(({ minute, keys }) => [minute, keys.length]),
      [
        [0, 50],
        [1, 50],
        [2, 20]
      ]
    )
    assert.equal(bench.pool.budgets, 0)
    assert.equal(bench.pool.most.recover, 1)
  })

  it('makes four calls of recover at a time, and a slow one holds up none', async () => {
    const bench = escrowBench()
    const folders: EscrowFolder[] = []
    for (let i = 0; i < 10; ++i) {
      folders.push(await bench.makeFolder({ ageMs: (20 - i) * HOURS }))
    }
    bench.pool.onRecover = async ({ folder }) => {
      await bench.deps.sleep((folder === folders[0].name ? 50 : 2) * MINUTES)
      return undefined
    }
    const settled = await settle(bench, folders)
    assert.ok(settled.every(({ state }) => state === 'swept'))
    assert.deepEqual(
      settled.map(({ folder }) => folder),
      folders.map(({ name }) => name)
    )
    assert.equal(bench.pool.most.recover, 4)
    assert.deepEqual(
      bench.pool.recovers.map(({ minute }) => minute),
      [0, 0, 0, 0, 2, 2, 2, 4, 4, 4]
    )
  })

  it('makes eight calls of record at a time, and none waits for recover', async () => {
    const bench = escrowBench()
    const folders: EscrowFolder[] = []
    for (let i = 0; i < 20; ++i) {
      const change = withEntries(
        send({ txid: `a${i}` }),
        send({ txid: `b${i}` })
      )
      folders.push(await bench.makeFolder({ change, ageMs: (30 - i) * HOURS }))
    }
    bench.pool.minutes = 5
    const { onRecord } = bench.pool
    bench.pool.onRecord = async ask => {
      await bench.deps.sleep(MINUTES)
      return await onRecord(ask)
    }
    const settled = await settle(bench, folders)
    assert.ok(settled.every(({ state }) => state === 'swept'))
    assert.equal(bench.pool.most.record, 8)
    assert.equal(bench.pool.most.recover, 4)
    assert.equal(bench.pool.records.length, 40)
  })

  it('gives a free place to what can be finished, then to what was never answered', async () => {
    const bench = escrowBench()
    const make = async (
      lane: string,
      spec: FolderSpec
    ): Promise<EscrowFolder> => await bench.makeFolder({ lane, ...spec })
    const answered = (run: RunNote): void => {
      run.keys[0].outcome = 'recovered'
    }
    const died = { ended: 'died', ageMs: 50 * HOURS } as const
    const folders = [
      await make('turned', { ...died, ageMs: 60 * HOURS, change: answered }),
      await make('crashed', died),
      ...(await Promise.all(
        ['a', 'b', 'c', 'd', 'e'].map(
          async (lane, i) => await make(lane, { ageMs: (9 - i) * HOURS })
        )
      )),
      // Its 72 hours are over, so it is as good as any:
      await make('over', { ended: 'died', ageMs: 73 * HOURS })
    ]
    const [first] = folders.slice(2)
    bench.pool.words.set(bench.secretOf(first, 1), [
      failed('wallets loading'),
      { outcome: 'empty' }
    ])
    bench.pool.minutes = 2
    await settle(bench, folders)
    const lanes = bench.pool.recovers.map(
      ({ folder }) => /Z-(\w+)-ios/.exec(folder)?.[1]
    )
    assert.deepEqual(sorted(lanes.slice(0, 4)), ['a', 'b', 'c', 'over'])
    // `a` is asked for again before any that is held:
    assert.deepEqual(sorted(lanes.slice(4)), [
      'a',
      'crashed',
      'd',
      'e',
      'turned'
    ])
    assert.equal(lanes[8], 'turned')
  })

  it('stops for all when the service is down', async () => {
    const make = async (bench: EscrowBench): Promise<EscrowFolder[]> =>
      await Promise.all(
        Array.from(
          { length: 6 },
          async (_, i) => await bench.makeFolder({ ageMs: (9 - i) * HOURS })
        )
      )
    // It says so of a key, beside one that it finished:
    for (const reason of [
      ...['engine unavailable', 'stopping', 'ledger unavailable']
    ]) {
      const bench = escrowBench()
      const folders = await make(bench)
      bench.pool.words.set(bench.secretOf(folders[0], 1), [failed(reason)])
      bench.pool.minutes = 1
      const settled = await settle(bench, folders)
      assert.deepEqual(
        settled.map(({ state }) => state),
        ['down', 'swept', 'swept', 'swept', 'down', 'down']
      )
      assert.equal(bench.pool.recovers.length, 4)
      for (const { name } of [folders[0], folders[5]]) {
        assert.deepEqual(bench.runOf(name).tried, [])
        assert.equal(bench.keysOf(name).length, 1)
      }
      assert.deepEqual(bench.lines, [
        `the fund pool is down: recover: ${reason}`
      ])
    }
    // Or the client does, of a call:
    const bench = escrowBench()
    const folders = await make(bench)
    bench.pool.onRecover = async () => {
      throw refusal('bad key', true)
    }
    const settled = await settle(bench, folders)
    assert.ok(settled.every(({ state }) => state === 'down'))
    assert.deepEqual(bench.lines, ['the fund pool is down: bad key'])
    assert.equal(bench.runOf(folders[0].name).keys[0].outcome, undefined)
  })

  it('leaves a held folder its turn when the service went down', async () => {
    const { settled, bench } = await stateAfter(
      { ended: 'died' },
      SWEEP,
      ({ pool }) => {
        pool.otherwise = failed('stopping')
      }
    )
    assert.equal(settled.state, 'down')
    assert.equal(bench.runOf(settled.folder).heldTurn, undefined)
  })

  it('notes an entry that was taken while the service went down', async () => {
    const { settled, bench } = await stateAfter(
      { change: withEntries(send(), send({ txid: 'send2' })) },
      SWEEP,
      ({ pool, deps }) => {
        pool.otherwise = failed('stopping')
        const { onRecord } = pool
        pool.onRecord = async ask => {
          await deps.sleep(MINUTES)
          return await onRecord(ask)
        }
      }
    )
    assert.equal(settled.state, 'down')
    assert.deepEqual([...settled.costs], [['send1', 0.75]])
    assert.deepEqual(
      bench.runOf(settled.folder).entries.map(({ state }) => state),
      ['entered', 'waiting']
    )
  })

  it('does not ask again after the client gave up on a call', async () => {
    const errors = [
      refusal('wallet on hold'),
      new PoolFault('the fund pool answered recover: bad request', {
        ...{ route: 'recover', code: 'bad request' },
        ...{ isDown: false, mayHavePaid: false }
      }),
      new PoolFault('the fund pool answered recover: something else', {
        ...{ route: 'recover', isDown: false, mayHavePaid: true }
      })
    ]
    const reasons = [
      'wallet on hold',
      'bad request',
      'an answer that does not fit'
    ]
    for (const [i, error] of errors.entries()) {
      const { settled, keys, bench } = await stateAfter(
        {},
        SWEEP,
        ({ pool }) => {
          pool.onRecover = async () => {
            throw error
          }
        }
      )
      assert.deepEqual(
        [settled.state, settled.reason, keys],
        ['left', reasons[i], 1]
      )
      assert.equal(bench.pool.recovers.length, 1)
      assert.deepEqual(bench.runOf(settled.folder).tried, ['2026-12-10'])
    }
  })

  it('calls recover while a record waits, and after one was refused', async () => {
    for (const told of ['waiting', 'refused'] as const) {
      const { settled, keys, bench } = await stateAfter(
        { change: withEntries(send(), send({ txid: 'send2' })) },
        SWEEP,
        ({ pool, deps }) => {
          pool.onRecord = async () => {
            await deps.sleep(10 * MINUTES)
            const code = told === 'waiting' ? 'unresolved' : 'bad request'
            return { state: told, code, id: undefined }
          }
        }
      )
      assert.equal(bench.pool.recovers[0].minute, 0)
      assert.equal(keys, 0)
      // The second is asked for all the same:
      assert.equal(bench.pool.records.length, 2)
      assert.equal(settled.state, told === 'waiting' ? 'left' : 'swept')
    }
  })

  it('tells once of an entry that the pool refuses for good', async () => {
    const { settled, bench } = await stateAfter(
      { change: withEntries(send(), send({ txid: 'send2' })) },
      OWN,
      ({ pool }) => {
        const { onRecord } = pool
        pool.onRecord = async ask =>
          ask.txid === 'send1'
            ? { state: 'refused', code: 'bad request' }
            : await onRecord(ask)
      }
    )
    assert.deepEqual([settled.state, settled.refused], ['swept', 1])
    assert.deepEqual(bench.lines, [
      "funds: run-1 send/litecoin#plain send1: its cost is not in the pool's ledger, and is not asked for again (bad request)"
    ])
    assert.deepEqual(
      bench
        .runOf(settled.folder, 'swept')
        .entries.map(({ txid, state, code }) => [txid, state, code]),
      [
        ['send1', 'refused', 'bad request'],
        ['send2', 'entered', undefined]
      ]
    )
  })

  it('takes an entry that the ledger has already as done', async () => {
    const { settled } = await stateAfter(
      { wallets: 0, change: withEntries(send()) },
      SWEEP,
      ({ pool }) => {
        pool.onRecord = async () => ({ state: 'already recorded' })
      }
    )
    assert.equal(settled.state, 'swept')
    assert.equal(settled.costs.size, 0)
  })

  it('gives an entry up after three days, and the folder is done', async () => {
    const bench = escrowBench()
    const { name } = await bench.makeFolder({ change: withEntries(send()) })
    let error: Error | undefined
    bench.pool.onRecord = async () => {
      if (error != null) throw error
      return { state: 'waiting', code: 'unresolved', id: 'a' }
    }
    for (const day of [1, 2]) {
      const [settled] = await settle(bench, [await bench.load(name)])
      assert.deepEqual(
        [settled.state, settled.reason, settled.refused],
        ['left', 'an entry is not in the ledger yet', 0]
      )
      assert.equal(bench.runOf(name).tried.length, day)
      await bench.clock.pass(24 * HOURS)
      error = refusal('no price')
    }
    const [settled] = await settle(bench, [await bench.load(name)])
    assert.deepEqual([settled.state, settled.refused], ['swept', 1])
    const [entry] = bench.runOf(name, 'swept').entries
    assert.deepEqual([entry.state, entry.code], ['refused', 'no price'])
    // Its key was finished on the first day:
    assert.equal(bench.pool.recovers.length, 1)
  })

  it('keeps a one-run key that nobody saw swept, and leaves it to a person', async () => {
    for (const state of ['asked', 'paid'] as const) {
      const bench = escrowBench()
      const { name } = await bench.makeFolder({
        ...{ wallets: 0, wifs: 1, ageMs: 100 * HOURS },
        change: run => {
          run.funds[0].state = state
          run.keys[0].sweep = { txid: 'sweep1', inBlock: false }
        }
      })
      const states: string[] = []
      for (let day = 0; day < 3; ++day) {
        const [settled] = await settle(bench, [await bench.load(name)])
        states.push(settled.state)
        await bench.clock.pass(24 * HOURS)
      }
      assert.deepEqual(states, ['left', 'left', 'stuck'])
      // Once a day, since another call could not tell more:
      assert.equal(bench.pool.recovers.length, 3)
      assert.equal(bench.keysOf(name, 'stuck').length, 1)
      const run = bench.runOf(name, 'stuck')
      assert.equal(run.stuck?.reason, 'empty, and not known to be swept')
      assert.equal(run.keys[0].address, 'Laddress')

      // Once the person deleted the file, the rest is done:
      const folder = await bench.load(name, 'stuck')
      bench.remove(bench.keysOf(name, 'stuck')[0])
      const options = { ...SWEEP, isSweep: false }
      const [settled] = await settle(bench, [folder], options)
      assert.equal(settled.state, 'swept')
      assert.deepEqual(bench.objects(), [`swept/${name}/run.json`])
    }
  })

  it('sends a one-run key whose sweep is in no block yet, and one that was swept', async () => {
    const swept =
      (inBlock: boolean) =>
      (run: RunNote): void => {
        run.keys[0].sweep = { txid: 'sweep1', inBlock }
      }
    const spec = { wallets: 0, wifs: 1 }
    const pending = await stateAfter({ ...spec, change: swept(false) }, OWN)
    assert.deepEqual([pending.settled.state, pending.keys], ['left', 1])
    assert.equal(pending.bench.pool.recovers.length, 1)
    const done = await stateAfter({ ...spec, change: swept(true) }, OWN)
    assert.equal(done.settled.state, 'swept')
    const never = {
      ...spec,
      change: (run: RunNote) => {
        run.funds[0].state = 'refused' as const
      }
    }
    assert.equal((await stateAfter(never, OWN)).settled.state, 'swept')
  })

  it('moves a folder to stuck/ at once when only a person can mend it', async () => {
    const reasons = [
      'not a wallet type of the pool',
      'no seed or key to import',
      'the import has another format or coin type'
    ]
    for (const reason of reasons) {
      const word = ({ pool }: EscrowBench): void => {
        pool.otherwise = failed(reason)
      }
      const { settled, bench } = await stateAfter({}, SWEEP, word)
      assert.deepEqual([settled.state, settled.reason], ['stuck', reason])
      assert.equal(bench.keysOf(settled.folder, 'stuck').length, 1)
      // Only a sweep moves it, and none that is held, or has an entry to come:
      assert.equal((await stateAfter({}, OWN, word)).settled.state, 'left')
      const held = await stateAfter({ ended: 'died' }, SWEEP, word)
      assert.equal(held.settled.state, 'held')
      const entry = { change: withEntries(send()) }
      const waits = await stateAfter(entry, SWEEP, bench => {
        word(bench)
        bench.pool.onRecord = async () => {
          throw refusal('busy')
        }
      })
      assert.equal(waits.settled.state, 'left')
    }
    // Nor one with a key that may still be finished:
    const { settled, keys } = await stateAfter(
      { wallets: 2, wifs: 0 },
      SWEEP,
      (bench, folder) => {
        bench.pool.words.set(bench.secretOf(folder, 1), [failed(reasons[0])])
        bench.pool.otherwise = failed('blocked: pool funds')
      }
    )
    assert.deepEqual(
      [settled.state, settled.reason, keys],
      ['left', `${reasons[0]}; blocked: pool funds`, 2]
    )
  })

  it('starts no call after the limit, and names what had no turn', async () => {
    const bench = escrowBench()
    const folders: EscrowFolder[] = []
    for (let i = 0; i < 10; ++i) {
      const change = withEntries(...(i === 9 ? [send()] : []))
      const wallets = i === 9 ? 0 : 1
      folders.push(
        await bench.makeFolder({ change, wallets, ageMs: (20 - i) * HOURS })
      )
    }
    bench.pool.minutes = 40
    bench.pool.otherwise = failed('sent, not confirmed')
    const { onRecord } = bench.pool
    bench.pool.onRecord = async ask => await onRecord(ask)
    const settled = await settle(bench, folders)
    // Four begin at 0. Four more begin at 40, and the first ones' repeat, at
    // 42, finds no free place before the limit:
    assert.deepEqual(
      bench.pool.recovers.map(({ minute }) => minute),
      [0, 0, 0, 0, 40, 40, 40, 40]
    )
    assert.deepEqual(
      settled.map(({ state }) => state),
      [...Array.from({ length: 8 }, () => 'left'), 'no turn', 'swept']
    )
    const { name } = folders[8]
    assert.deepEqual(bench.runOf(name).tried, [])
    assert.equal(bench.keysOf(name).length, 1)

    // And no first record either:
    const late = await stateAfter(
      { wallets: 0, change: withEntries(send()) },
      { ...SWEEP, patienceMs: -1 }
    )
    assert.equal(late.settled.state, 'no turn')
    assert.deepEqual(late.bench.pool.records, [])
  })

  it('has the client repeat no request after the limit either', async () => {
    /** The client's own repeats: each minute, until nobody wants more. */
    const repeat = async (bench: EscrowBench, goOn: GoOn): Promise<never> => {
      for (;;) {
        await bench.deps.sleep(MINUTES)
        goOn()
        begun.push((bench.clock.now().getTime() - start) / MINUTES)
      }
    }
    let begun: number[] = []
    let start = 0
    for (const kind of ['recover', 'record', 'budget'] as const) {
      begun = []
      const spec: FolderSpec =
        kind === 'record'
          ? { wallets: 0, change: withEntries(send()) }
          : {
              change: run => {
                run.funds[0].state = 'asked'
              }
            }
      const { settled, keys, bench } = await stateAfter(spec, SWEEP, bench => {
        start = bench.clock.now().getTime()
        const { pool, deps } = bench
        if (kind === 'recover') {
          pool.onRecover = async (_ask, goOn) => await repeat(bench, goOn)
        }
        if (kind === 'record') {
          pool.onRecord = async (_ask, goOn = () => {}) =>
            await repeat(bench, goOn)
        }
        if (kind === 'budget') {
          deps.pool.budget = async (goOn = () => {}) =>
            await repeat(bench, goOn)
        }
      })
      assert.equal(begun.at(-1), 45, kind)
      assert.equal(bench.clock.now().getTime() - start, 46 * MINUTES, kind)
      // Nothing that hangs on that answer is done, and no day is marked for it:
      const { state, reason } = settled
      const { tried, entries } = bench.runOf(settled.folder)
      if (kind === 'budget') {
        assert.deepEqual(
          [state, reason, keys],
          ['left', 'the pool did not say whether a payment to it is open', 1]
        )
      } else {
        assert.deepEqual([state, tried], ['no turn', []], kind)
        assert.equal(keys, kind === 'recover' ? 1 : 0)
        assert.ok(entries.every(({ state }) => state === 'waiting'))
      }
    }
  })

  it('asks for a held folder again within the limit, and for its turn an answer', async () => {
    const died = { ended: 'died' } as const
    const words = (...reasons: string[]) => {
      return (bench: EscrowBench, folder: EscrowFolder): void => {
        bench.pool.words.set(bench.secretOf(folder, 1), [
          ...reasons.map(failed),
          { outcome: 'recovered' }
        ])
      }
    }
    const done = await stateAfter(
      died,
      SWEEP,
      words('busy', 'wallets loading', 'out of time')
    )
    assert.equal(done.settled.state, 'held')
    assert.equal(done.settled.reason, '')
    assert.deepEqual(
      done.bench.pool.recovers.map(({ minute }) => Math.round(minute * 60)),
      [0, 120, 140, 260]
    )
    assert.equal(done.bench.runOf(done.settled.folder).heldTurn, '2026-12-10')
    assert.equal(done.keys, 1)

    // One that is busy to the end, and one that the client gave up on, keep
    // the turn. Any other answer is one to go by:
    for (const [reason, isRefusal, heldTurn] of [
      ['busy', false, undefined],
      ['wallets loading', false, undefined],
      ['out of time', false, undefined],
      ['no price', false, undefined],
      ['busy', true, undefined],
      ['no price', true, undefined],
      ['request id reused', true, undefined],
      ['blocked: pool funds', false, '2026-12-10'],
      ['unresolved', true, '2026-12-10']
    ] as const) {
      const { settled, bench } = await stateAfter(died, SWEEP, ({ pool }) => {
        pool.otherwise = failed(reason)
        if (!isRefusal) return
        pool.onRecover = async () => {
          throw refusal(reason as PoolCode)
        }
      })
      const name = `${reason} ${String(isRefusal)}`
      assert.deepEqual([settled.state, settled.reason], ['held', reason], name)
      assert.equal(bench.runOf(settled.folder).heldTurn, heldTurn, name)
      assert.ok(
        bench.clock.now().getTime() <= Date.parse('2026-12-10T12:45:00.000Z'),
        name
      )
      assert.deepEqual(bench.runOf(settled.folder).tried, [], name)
    }
  })

  it('deletes none of more than 50 keys before the pool answered for all', async () => {
    // The last one is found short, and its money may be on its way to another:
    const { settled, keys, bench } = await stateAfter({
      wallets: 55,
      change: run => {
        run.keys[52].left = undefined
      }
    })
    assert.equal(bench.pool.recovers.length, 2)
    assert.deepEqual(
      [settled.state, settled.hold?.why, keys],
      ['held', 'key 53 got more than came home or was seen to leave it', 55]
    )
  })

  it('leaves more than 50 keys to the next call when the time ends in between', async () => {
    for (const ended of ['passed', 'unread'] as const) {
      const { settled, keys, bench } = await stateAfter(
        { wallets: 51, ended },
        SWEEP,
        ({ pool }) => {
          pool.minutes = 50
        }
      )
      const { folder } = settled
      assert.deepEqual(
        bench.pool.recovers.map(({ keys }) => keys.length),
        [50]
      )
      assert.deepEqual([settled.state, keys], ['no turn', 51])
      // What it heard is noted, and neither the day nor the turn is used up:
      const run = bench.runOf(folder)
      assert.equal(run.keys.filter(key => key.outcome === 'empty').length, 50)
      assert.deepEqual([run.tried, run.heldTurn], [[], undefined])
      bench.pool.minutes = 0
      const [next] = await settle(bench, [await bench.load(folder)])
      const isHeld = ended === 'unread'
      assert.equal(next.state, isHeld ? 'held' : 'swept')
      const day = bench.clock.now().toISOString().slice(0, 10)
      if (isHeld) assert.equal(bench.runOf(folder).heldTurn, day)
    }
  })

  it('keeps the turn of a held folder while a key of it has no answer', async () => {
    const { settled, bench } = await stateAfter(
      { ended: 'died', wallets: 2 },
      SWEEP,
      ({ pool }) => {
        pool.onRecover = async ({ keys: [{ name }] }) => ({
          results: [
            { name, outcome: 'empty', reason: undefined, sent: [], dust: [] }
          ]
        })
      }
    )
    assert.equal(settled.state, 'held')
    assert.equal(bench.runOf(settled.folder).heldTurn, undefined)
    assert.equal(bench.pool.recovers.length, 1)
  })

  it('leaves more than 50 keys as the next call can finish, wherever a call dies', async () => {
    let died = true
    for (let step = 0; died; step += 3) {
      assert.ok(step < 400, 'It never came to an end')
      const bench = escrowBench()
      const folder = await bench.makeFolder({ wallets: 52 })
      // Its money came home with the first answer, which is given only once:
      const sent = {
        currency: 'litecoin',
        nativeAmount: '99000',
        txid: 'home1',
        feeNative: '1000',
        feeUsd: 0
      }
      await folder.note(run => {
        run.keys[1].left = undefined
      })
      bench.pool.words.set(bench.secretOf(folder, 2), [
        { outcome: 'recovered', sent: [sent] },
        { outcome: 'empty' }
      ])
      bench.dieAfter(step)
      await settle(bench, [folder])
      died = bench.revive()
      const [listed] = (await bench.escrow.list('open')).folders
      if (listed == null) continue
      const isHeard = bench.runOf(folder.name).keys[1].outcome != null
      const wasAsked = bench.pool.recovers.length > 0
      const again = await bench.escrow.load(listed)
      const [settled] = await settle(bench, [again!])
      // An answer that was lost on the way to run.json holds the keys:
      const end = wasAsked && !isHeard ? 'held' : 'swept'
      assert.equal(settled.state, end, `after ${step}`)
    }
  })

  it('repeats a held folder only after what can be finished', async () => {
    const bench = escrowBench()
    const held = await bench.makeFolder({ ended: 'died', ageMs: 50 * HOURS })
    bench.pool.words.set(bench.secretOf(held, 1), [
      failed('wallets loading'),
      { outcome: 'recovered' }
    ])
    bench.pool.minutes = 2
    const others: EscrowFolder[] = []
    for (let i = 0; i < 7; ++i) {
      others.push(await bench.makeFolder({ ageMs: (20 - i) * HOURS }))
    }
    // Four of the others' calls, the last three with the held one, its repeat:
    await settle(bench, [held, ...others])
    const asked = bench.pool.recovers.map(({ folder }) => folder === held.name)
    assert.deepEqual(
      asked,
      Array.from({ length: 9 }, (_, i) => i >= 7)
    )
  })

  it('goes by the key that is none when an entry fails as well', async () => {
    const { settled, bench } = await stateAfter(
      { change: withEntries(send()) },
      SWEEP,
      (bench, folder) => {
        const [path] = bench.keysOf(folder.name)
        bench.put(path, 'no key')
        bench.pool.onRecord = async () => {
          throw new Error('the note failed')
        }
      }
    )
    assert.deepEqual(
      [settled.state, settled.reason],
      ['unfit', 'its key 1 cannot be read: it is no object']
    )
    assert.deepEqual(bench.lines, [`${settled.folder}: the note failed`])
  })

  it('sends the name of a scenario as the pool takes it', async () => {
    const { bench } = await stateAfter({
      change: run => {
        run.entries = [send()]
        ;(run as { scenario: string }).scenario = 's'.repeat(300)
      }
    })
    for (const { scenario } of [
      ...[...bench.pool.recovers, ...bench.pool.records]
    ]) {
      assert.equal(scenario, `funds-a/${'s'.repeat(192)}`)
    }
    assert.equal(bench.pool.records.length, 1)
  })

  it('does not wait for a pause that ends after the limit', async () => {
    const { settled, bench } = await stateAfter(
      {},
      { ...SWEEP, patienceMs: MINUTES },
      ({ pool }) => {
        pool.otherwise = failed('busy')
      }
    )
    assert.equal(settled.state, 'left')
    assert.equal(bench.clock.now().toISOString(), '2026-12-10T12:00:00.000Z')
  })

  it('keeps a key whose outcome could not be noted', async () => {
    const { settled, keys, bench } = await stateAfter(
      { change: withEntries(send()) },
      SWEEP,
      ({ s3 }) => {
        const { onCall } = s3
        s3.onCall = (method, name) => {
          onCall(method, name)
          if (method === 'PUT') throw new Error(`writing answered 500`)
        }
      }
    )
    assert.equal(settled.state, 'error')
    assert.match(settled.reason ?? '', /^the escrow did not take open/)
    assert.equal((settled.error as Error).name, 'Blocked')
    assert.equal(keys, 1)
    // What it cost is told all the same:
    assert.deepEqual([...settled.costs], [['send1', 0.75]])
    assert.equal(bench.pool.recovers.length, 1)
  })

  it('takes a folder that another process finished as done', async () => {
    const bench = escrowBench()
    const change = withEntries(send({ state: 'entered' }))
    const folder = await bench.makeFolder({ wallets: 2, change })
    const { name } = folder
    // One of its keys is gone first:
    bench.remove(bench.keysOf(name)[0])
    for (const path of bench.objects()) {
      if (path.includes('/2-')) continue
      bench.remove(path)
    }
    bench.remove(bench.keysOf(name)[0])
    bench.put(`swept/${name}/run.json`, 'theirs')
    const [settled] = await settle(bench, [folder])
    assert.equal(settled.state, 'swept')
    assert.deepEqual(bench.pool.recovers, [])
    assert.deepEqual(bench.objects(), [`swept/${name}/run.json`])
    const [theirs] = [...bench.s3.objects.values()]
    assert.equal(String(theirs), 'theirs')
  })

  it('leaves what the next call can finish, wherever a call dies', async () => {
    let died = true
    for (let step = 0; died; ++step) {
      assert.ok(step < 100, 'It never came to an end')
      const bench = escrowBench()
      const { pool } = bench
      const folder = await bench.makeFolder({
        ...{ wallets: 2, wifs: 1 },
        change: withEntries(send(), send({ txid: 'send2' }))
      })
      const { name } = folder
      bench.pool.words.set(bench.secretOf(folder, 3), [
        failed('sent, not confirmed'),
        { outcome: 'recovered' }
      ])
      const ledger = new Set<string>()
      const { onRecord } = pool
      pool.onRecord = async ask => {
        if (ledger.has(ask.txid)) return { state: 'already recorded' }
        ledger.add(ask.txid)
        return await onRecord(ask)
      }
      bench.dieAfter(step)
      await settle(bench, [folder])
      died = bench.revive()

      const [listed] = (await bench.escrow.list('open')).folders
      if (listed != null) {
        assert.equal(died, true)
        const again = await bench.escrow.load(listed)
        assert.ok(again != null)
        assert.equal(again.problem, undefined, `after ${step}`)
        const [settled] = await settle(bench, [again])
        assert.equal(settled.state, 'swept', `after ${step}`)
      }
      assert.deepEqual(bench.objects(), [`swept/${name}/run.json`])
      assert.deepEqual(sorted([...ledger]), ['send1', 'send2'])
      const { entries } = bench.runOf(name, 'swept')
      assert.ok(entries.every(({ state }) => state === 'entered'))
    }
  })

  it('goes on with a move to stuck/ that was cut short', async () => {
    let died = true
    for (let step = 0; died; ++step) {
      assert.ok(step < 100, 'It never came to an end')
      const bench = escrowBench()
      const folder = await bench.makeFolder({
        wallets: 2,
        change: run => {
          run.tried = ['2026-12-08', '2026-12-09']
        }
      })
      const { name } = folder
      bench.pool.otherwise = failed('blocked: pool funds')
      bench.dieAfter(step)
      await settle(bench, [folder])
      died = bench.revive()

      const [listed] = (await bench.escrow.list('open')).folders
      const asked = bench.pool.recovers.length
      if (listed != null) {
        const { stuck } = bench.runOf(name)
        const [settled] = await settle(bench, [await bench.load(name)])
        assert.equal(settled.state, 'stuck', `after ${step}`)
        // Once it was decided, nothing is asked for again:
        if (stuck != null) assert.equal(bench.pool.recovers.length, asked)
      }
      assert.equal(bench.keysOf(name, 'stuck').length, 2, `after ${step}`)
      assert.equal(bench.objects().length, 3)
    }
  })
})
