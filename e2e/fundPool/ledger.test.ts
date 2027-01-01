import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs, {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import {
  initLedger,
  Ledger,
  LedgerRefusal,
  LedgerUnavailable,
  type NewEntry
} from './ledger'
import { DAY } from './test/helpers'
import { TS_CHILD } from './test/install'

const root = mkdtempSync(join(tmpdir(), 'fund-pool-ledger-'))
const opened: Ledger[] = []
let counter = 0

/** A ledger directory, made by `initLedger` at a time the test can move. */
class Bench {
  readonly dir = join(root, `ledger-${++counter}`)
  time: string

  constructor(time = '2026-12-10T12:00:00.000Z') {
    this.time = time
    initLedger(this.dir, new Date(time))
  }

  open(): Ledger {
    const ledger = new Ledger(this.dir, () => new Date(this.time))
    opened.push(ledger)
    return ledger
  }

  reopen(ledger: Ledger): Ledger {
    ledger.close()
    return this.open()
  }

  path(month = '2026-12'): string {
    return join(this.dir, `${month}.jsonl`)
  }

  text(month?: string): string {
    return readFileSync(this.path(month), 'utf8')
  }

  lines(month?: string): any[] {
    return this.text(month)
      .trimEnd()
      .split('\n')
      .map(line => JSON.parse(line))
  }

  /** Starts on what the file holds now, and answers why it was refused. */
  refusal(): string {
    try {
      this.open().close()
    } catch (error) {
      assert.ok(error instanceof LedgerUnavailable, String(error))
      assert.equal(error.code, 'ledger unavailable')
      return error.message
    }
    return 'loaded'
  }
}

type NewIntent = Extract<NewEntry, { kind: 'intent' }>

const run = {
  runId: 'run-1',
  lane: 'swaps',
  scenario: 'swap',
  surface: 'ios-app'
}

const intent = (over: Partial<NewIntent> = {}): NewIntent => ({
  kind: 'intent',
  purpose: 'fund',
  key: `fund:${++counter}`,
  leaseId: null,
  chain: 'litecoin',
  pluginId: 'litecoin',
  source: `wallet-${counter}`,
  walletId: `wallet-${counter}`,
  address: 'planted-address',
  currency: 'litecoin',
  tokenId: null,
  nativeAmount: '10000',
  feeNative: '500',
  feeMicros: 400,
  run,
  txid: null,
  signedWith: null,
  coins: null,
  ...over
})

const record = (
  over: Partial<Extract<NewEntry, { kind: 'record' }>> = {}
): NewEntry => ({
  kind: 'record',
  what: 'swap',
  chain: 'litecoin',
  pluginId: 'litecoin',
  currency: 'litecoin',
  tokenId: null,
  nativeAmount: '10000',
  feeNative: '500',
  feeMicros: 30,
  spreadMicros: 7,
  received: { currency: 'base-usdc', nativeAmount: '5' },
  run: { ...run, lane: 'recorded' },
  txid: `txid-${++counter}`,
  ...over
})

const lease = (walletId: string): NewEntry => ({
  kind: 'lease',
  key: `lease:${++counter}`,
  body: {
    ...run,
    lane: 'leased',
    requestId: 'r',
    chain: 'base',
    ttlMinutes: 30,
    currency: null,
    nativeAmount: null
  },
  walletId,
  expiresAt: '2026-12-10T12:30:00.000Z'
})

after(() => {
  for (const ledger of opened) ledger.close()
  rmSync(root, { recursive: true, force: true })
})

describe('ledger state', () => {
  it('rebuilds the totals, rations, lanes and holds from the files at start', () => {
    const bench = new Bench()
    const first = bench.open()
    const closed = first.append(intent({ source: 'a', key: 'fund:closed' }))
    first.append({ kind: 'sent', intent: closed.id, txid: 'txid-closed' })
    first.append({ kind: 'saved', intent: closed.id })
    first.append(intent({ source: 'b', key: 'fund:open', feeMicros: 50 }))
    const gone = first.append(intent({ source: 'c', key: 'fund:void' }))
    first.append({ kind: 'void', intent: gone.id, reason: 'settled' })
    first.append(intent({ purpose: 'topUp', source: 'd', feeMicros: 1 }))
    first.append(
      intent({ purpose: 'return', key: null, source: 'e', feeMicros: 2 })
    )
    first.append(record())

    for (const ledger of [first, bench.reopen(first)]) {
      const { state } = ledger
      assert.equal(state.spentMicros(DAY), 400 + 50 + 1 + 2 + 37)
      assert.equal(state.spentMicros('2026-12'), 490)
      assert.equal(state.spentMicros('2026-12-11'), 0)
      // Open, sent and saved count; a void one and a return do not:
      assert.equal(state.fundsOn(DAY, 'litecoin'), 3)
      assert.equal(state.fundsOn(DAY, 'bitcoin'), 0)
      assert.deepEqual(state.ranOn(DAY), [
        { lane: 'swaps', surface: 'ios-app' },
        { lane: 'recorded', surface: 'ios-app' }
      ])
      assert.equal(state.holdOn('a'), undefined)
      assert.equal(state.holdOn('b')?.line.key, 'fund:open')
      assert.equal(state.holdOn('c'), undefined)
      assert.equal(state.paymentFor('fund:closed')?.sentTxid, 'txid-closed')
      assert.equal(state.paymentFor('fund:closed')?.saved, true)
      assert.equal(state.paymentFor('fund:void'), undefined)
      assert.equal(state.open.size, 3)
    }
  })

  it('keeps leases, retirements and recovery wallets over a restart', () => {
    const bench = new Bench()
    const first = bench.open()
    const over = first.append(lease('w1'))
    first.append({ kind: 'returning', lease: over.id })
    first.append({ kind: 'released', lease: over.id })
    const again = first.append(lease('w1'))
    const returning = first.append(lease('w2'))
    first.append({ kind: 'returning', lease: returning.id })
    first.append({ kind: 'retiring', chain: 'base', walletId: 'w3' })
    first.append({
      kind: 'replaced',
      walletId: 'w3',
      replacement: 'w4',
      reserve: '900'
    })
    first.append({ kind: 'archived', walletId: 'w3' })
    const imported: NewEntry = {
      kind: 'imported',
      chain: 'base',
      walletId: 'w5',
      keyHash: 'hash'
    }
    first.append(imported)
    first.append({ kind: 'archived', walletId: 'w5' })
    first.append(imported)
    first.append({
      kind: 'dust',
      chain: 'litecoin',
      currency: 'litecoin',
      nativeAmount: null,
      source: 'hash',
      run: null
    })

    for (const { state } of [first, bench.reopen(first)]) {
      assert.equal(state.leases.get(over.id)?.stage, 'released')
      assert.equal(state.leaseOf('w1')?.line.id, again.id)
      assert.equal(state.leaseOf('w2')?.stage, 'returning')
      assert.equal(state.leaseOf('w3'), undefined)
      // The key of a lease that is over is still its own:
      assert.equal(state.leaseFor((over as any).key)?.line.id, over.id)
      assert.equal(state.leaseFor('lease:none'), undefined)
      assert.deepEqual(
        state.openLeases().map(({ line }) => line.id),
        [again.id, returning.id]
      )
      assert.deepEqual(state.retirements.get('w3'), {
        chain: 'base',
        replacement: {
          walletId: 'w4',
          inServiceSince: DAY,
          at: bench.time
        }
      })
      assert.deepEqual([...state.archived], ['w3'])
      assert.equal(state.recoveries.get('hash')?.walletId, 'w5')
      assert.equal(state.recoveries.get('hash')?.importedAt, bench.time)
    }
  })

  it('refuses an entry that does not follow, and writes nothing', () => {
    const bench = new Bench()
    const ledger = bench.open()
    const hash = 'AB'.repeat(32)
    const open = ledger.append(intent({ source: 'a', key: 'k', txid: hash }))
    const heldKey = 'lease:held'
    const held = ledger.append({ ...lease('w1'), key: heldKey } as any)
    ledger.append({ kind: 'retiring', chain: 'base', walletId: 'w2' })
    const before = bench.text()

    const cases: Array<[NewEntry, RegExp]> = [
      [intent({ id: open.id }), /repeats an id/],
      [intent({ key: 'k' }), /pays a request that has a payment/],
      [intent({ source: 'a' }), /spends from a hold/],
      // One txid, however it is written:
      [intent({ txid: hash.toLowerCase() }), /repeats a txid/],
      [record({ txid: `0x${hash.toLowerCase()}` }), /repeats a txid/],
      [{ kind: 'saved', intent: open.id }, /saves a payment not sent/],
      [{ kind: 'sent', intent: 'none', txid: 't' }, /is a sent with no intent/],
      [lease('w1'), /leases a wallet that is not free/],
      [lease('w2'), /leases a wallet that is not free/],
      [{ ...lease('w3'), key: heldKey } as any, /has a lease/],
      [{ kind: 'retiring', chain: 'base', walletId: 'w1' }, /that is held/],
      [{ kind: 'released', lease: held.id }, /is not returning/],
      [{ kind: 'returning', lease: 'none' }, /is not held/],
      [{ kind: 'retiring', chain: 'base', walletId: 'w2' }, /twice/],
      [
        { kind: 'replaced', walletId: 'w1', replacement: 'x', reserve: '1' },
        /is not retiring/
      ],
      [intent({ feeMicros: -1 }), /micro-dollars at \.feeMicros$/],
      [{ ...intent(), note: 'x' } as any, /Unknown field "note"$/],
      [{ kind: 'constructor' } as any, /Unknown kind/]
    ]
    for (const [entry, pattern] of cases) {
      assert.throws(
        () => ledger.append(entry),
        (error: Error) => {
          assert.ok(error instanceof LedgerRefusal, String(error))
          assert.match(error.message, pattern)
          return true
        }
      )
    }
    assert.equal(bench.text(), before)
    // On another chain the same txid is another transaction:
    ledger.append(record({ pluginId: 'dogecoin', txid: hash }))
    assert.equal(ledger.available, true)
  })

  it('checks a sent txid against every other payment and record', () => {
    const ledger = new Bench().open()
    const first = ledger.append(intent({ txid: 'one' }))
    ledger.append({ kind: 'sent', intent: first.id, txid: 'one' })
    assert.equal(ledger.state.ownerOfTxid('litecoin', 'one'), first.id)
    const second = ledger.append(intent())
    const repeated: NewEntry = { kind: 'sent', intent: second.id, txid: 'one' }
    assert.throws(() => ledger.append(repeated), /repeats a txid/)
    assert.throws(
      () => ledger.append({ kind: 'sent', intent: first.id, txid: 'two' }),
      /sends a payment twice/
    )
    ledger.append({ kind: 'void', intent: second.id, reason: 'repeated txid' })
    assert.equal(ledger.state.ownerOfTxid('litecoin', 'one'), first.id)
    // A void payment has no txid, so the same bytes can be sent again:
    ledger.append({ kind: 'void', intent: first.id, reason: 'settled' })
    assert.equal(ledger.state.ownerOfTxid('litecoin', 'one'), undefined)
    ledger.append(intent({ txid: 'one' }))
  })

  it('voids a saved payment only on a chain that counts, and gives back its fee and ration', () => {
    for (const pluginId of ['base', 'ripple', 'litecoin', 'solana']) {
      const counts = pluginId === 'base' || pluginId === 'ripple'
      const bench = new Bench()
      const ledger = bench.open()
      const { id } = ledger.append(intent({ pluginId, key: 'k' }))
      ledger.append({ kind: 'sent', intent: id, txid: 't' })
      ledger.append({ kind: 'saved', intent: id })
      const settle: NewEntry = { kind: 'void', intent: id, reason: 'settled' }
      if (counts) {
        ledger.append(settle)
        const { state } = bench.reopen(ledger)
        assert.equal(state.spentMicros(DAY), 0)
        assert.equal(state.fundsOn(DAY, 'litecoin'), 0)
        assert.equal(state.paymentFor('k'), undefined)
        continue
      }
      assert.throws(() => ledger.append(settle), /this chain does not allow/)
      // One written by hand is refused at the start too:
      ledger.close()
      const saved = bench.lines()[3]
      const planted = { ...saved, ...settle, id: 'planted' }
      fs.appendFileSync(bench.path(), JSON.stringify(planted) + '\n')
      assert.match(bench.refusal(), /^2026-12\.jsonl line 5 voids a saved/)
    }
  })
})

describe('ledger files', () => {
  it('makes a private directory and file, and refuses one in use', () => {
    const bench = new Bench()
    assert.equal(statSync(bench.dir).mode & 0o777, 0o700)
    assert.equal(statSync(bench.path()).mode & 0o777, 0o600)
    assert.deepEqual(readdirSync(bench.dir), ['2026-12.jsonl'])
    const before = bench.text()
    assert.throws(() => {
      initLedger(bench.dir, new Date())
    }, /in use already/)
    assert.equal(bench.text(), before)
    // One stray file is enough, and a file is no directory:
    const stray = join(root, 'stray')
    mkdirSync(stray)
    writeFileSync(join(stray, 'note'), '')
    for (const path of [stray, join(stray, 'note')]) {
      assert.throws(() => {
        initLedger(path, new Date())
      }, /in use already/)
    }
    assert.throws(() => {
      initLedger(join(root, 'absent', 'ledger'), new Date())
    }, /cannot be made/)
    // An empty directory made by hand is taken, and made private:
    const empty = join(root, 'empty')
    mkdirSync(empty, { mode: 0o755 })
    initLedger(empty, new Date())
    assert.equal(statSync(empty).mode & 0o777, 0o700)
  })

  it('can be made again after a failure or a crash in the middle', t => {
    const dir = join(root, 'full-disk')
    t.mock.method(fs, 'fsyncSync', () => {
      throw Object.assign(new Error('planted'), { code: 'ENOSPC' })
    })
    assert.throws(
      () => {
        initLedger(dir, new Date())
      },
      (error: Error) =>
        error instanceof LedgerUnavailable &&
        error.message === 'The ledger cannot be made (ENOSPC)'
    )
    t.mock.restoreAll()
    initLedger(dir, new Date())

    // What a loss of power leaves. Beside anything else it is no new ledger:
    const cut = join(root, 'cut')
    mkdirSync(cut, { mode: 0o700 })
    writeFileSync(join(cut, '2026-12.jsonl.tmp'), '{"at"', { mode: 0o600 })
    writeFileSync(join(cut, '2026-11.jsonl'), '', { mode: 0o600 })
    assert.throws(() => {
      initLedger(cut, new Date())
    }, /in use already/)
    rmSync(join(cut, '2026-11.jsonl'))
    initLedger(cut, new Date())
    assert.equal(
      readdirSync(cut).filter(name => name.endsWith('jsonl')).length,
      1
    )
    new Ledger(cut, () => new Date()).close()
  })

  it('starts after init-ledger, on the first day of a month and after a month with no entries', () => {
    const bench = new Bench('2026-10-31T23:59:59.999Z')
    let ledger = bench.open()
    const late = ledger.append(intent({ feeMicros: 5 }))
    bench.time = '2026-12-01T00:00:00.000Z'
    ledger = bench.reopen(ledger)
    ledger.append(intent({ feeMicros: 7 }))
    // A line of October's intent goes in October's file, on its day:
    ledger.append({ kind: 'sent', intent: late.id, txid: 't' })
    ledger.append({ kind: 'saved', intent: late.id })
    assert.deepEqual(
      bench.lines('2026-10').map(line => [line.kind, line.day]),
      [
        ['month', undefined],
        ['intent', '2026-10-31'],
        ['next', undefined],
        ['sent', '2026-10-31'],
        ['saved', '2026-10-31']
      ]
    )
    assert.equal(bench.lines('2026-10')[2].month, '2026-12')
    assert.equal(bench.lines('2026-12')[0].previous, '2026-10')
    assert.equal(statSync(bench.path('2026-12')).mode & 0o777, 0o600)
    const { state } = bench.reopen(ledger)
    assert.equal(state.spentMicros('2026-10'), 5)
    assert.equal(state.spentMicros('2026-12'), 7)
    assert.equal(state.open.size, 1)
  })

  it('refuses a new entry for a month before the last', () => {
    const bench = new Bench('2026-11-30T23:59:58.000Z')
    const ledger = bench.open()
    const paid = ledger.append(intent())
    bench.time = '2026-12-01T00:00:01.000Z'
    const held = ledger.append(lease('w1'))
    // A clock that is set right again, also to a month with no file:
    for (const time of ['2026-11-30T23:59:59.000Z', '2026-10-05T00:00:00Z']) {
      bench.time = new Date(time).toISOString()
      for (const entry of [
        intent(),
        { kind: 'returning', lease: held.id } as const
      ]) {
        assert.throws(() => ledger.append(entry), LedgerUnavailable)
        assert.throws(
          () => ledger.append(entry),
          /^Error: The clock went back: 2026-1[01] is before 2026-12\.jsonl$/
        )
      }
      assert.throws(() => {
        ledger.openMonth(time.slice(0, 7))
      }, LedgerUnavailable)
    }
    // A payment that was made has its lines in its own month all the same:
    bench.time = '2026-11-30T23:59:59.000Z'
    ledger.append({ kind: 'sent', intent: paid.id, txid: 'made' })
    bench.time = '2026-12-01T00:00:02.000Z'
    ledger.append({ kind: 'returning', lease: held.id })
    const { state } = bench.reopen(ledger)
    assert.equal(state.leaseOf('w1')?.stage, 'returning')
    assert.equal(state.intents.get(paid.id)?.sentTxid, 'made')
  })

  it('refuses a missing directory and a missing file, whichever it is', () => {
    const three = (): Bench => {
      const bench = new Bench('2026-10-01T00:00:00.000Z')
      const ledger = bench.open()
      for (const month of ['2026-11', '2026-12']) ledger.openMonth(month)
      ledger.close()
      return bench
    }
    const bench = three()
    assert.equal(bench.refusal(), 'loaded')
    rmSync(bench.path('2026-12'))
    assert.match(bench.refusal(), /^2026-12\.jsonl is missing: 2026-11/)
    rmSync(bench.path('2026-11'))
    assert.match(bench.refusal(), /^2026-11\.jsonl is missing: 2026-10/)
    rmSync(bench.path('2026-10'))
    assert.match(bench.refusal(), /has no month file/)
    rmSync(bench.dir, { recursive: true })
    assert.match(bench.refusal(), /directory is missing/)
    // A failed start makes nothing:
    assert.equal(existsSync(bench.dir), false)

    const older = three()
    rmSync(older.path('2026-10'))
    assert.match(older.refusal(), /^2026-10\.jsonl is missing: 2026-11/)
    const middle = three()
    rmSync(middle.path('2026-11'))
    assert.match(middle.refusal(), /is missing/)
  })

  it('leaves nothing in an empty directory, so that init-ledger can take it', () => {
    const dir = join(root, 'not-yet')
    mkdirSync(dir, { mode: 0o700 })
    assert.throws(() => new Ledger(dir, () => new Date()), /no month file/)
    initLedger(dir, new Date())
  })

  it('mends a crash between a new file and the line that names it', () => {
    const bench = new Bench('2026-11-30T00:00:00.000Z')
    const ledger = bench.open()
    ledger.openMonth('2026-12')
    ledger.close()
    const [first] = bench.lines('2026-11')
    const cut = JSON.stringify(first) + '\n'
    writeFileSync(bench.path('2026-11'), cut)
    // And an unfinished file of a later month is ignored:
    writeFileSync(`${bench.path('2027-01')}.tmp`, '{"v":1')
    bench.time = '2027-01-01T00:00:00.000Z'
    const mended = bench.open()
    assert.equal(bench.lines('2026-11')[1].month, '2026-12')
    mended.append(intent())
    assert.equal(bench.lines('2027-01').length, 2)
    assert.equal(existsSync(`${bench.path('2027-01')}.tmp`), false)
    mended.close()
    // Without that line, a file that has entries is no such crash:
    writeFileSync(bench.path('2026-11'), cut)
    assert.match(bench.refusal(), /^2026-11\.jsonl does not name 2026-12/)
  })

  it('refuses every malformed file, naming the file and line and no content', () => {
    const bench = new Bench()
    const ledger = bench.open()
    const { id } = ledger.append(intent())
    ledger.append({ kind: 'sent', intent: id, txid: 'planted-txid' })
    ledger.append({ kind: 'saved', intent: id })
    const other = ledger.append(intent())
    ledger.append({ kind: 'void', intent: other.id, reason: 'settled' })
    ledger.close()
    const good = bench.lines()
    const [month, spend, sent, saved] = good
    const voided = good[5]
    const next = { ...month, id: 'n', kind: 'next', month: '2027-01' }
    delete next.previous

    const cases: Array<[string, unknown[], RegExp]> = [
      ['empty', [], /line 1 is missing/],
      ['no month line', [spend], /line 1 is out of place/],
      ['two month lines', [month, month], /line 2 is out of place/],
      ['two next lines', [month, next, next], /line 3 is out of place/],
      ['a next with no file', [month, next], /2027-01\.jsonl is missing/],
      [
        'a renamed file',
        [{ ...month, month: '2026-11' }],
        /line 1 names another month/
      ],
      [
        'not the first file',
        [{ ...month, previous: '2026-11' }],
        /2026-11\.jsonl is missing/
      ],
      ['not JSON', [month, 'planted-text'], /line 2 is not a ledger line/],
      ['a blank line', [month, '', spend], /line 2 is not a ledger line/],
      ['a list', [month, []], /line 2 is not a ledger line/],
      [
        'an unknown kind',
        [month, { ...spend, kind: 'planted' }],
        /line 2 is not a ledger line/
      ],
      [
        'another version',
        [month, { ...spend, v: 2 }],
        /line 2 is not a ledger line/
      ],
      [
        'an unknown field',
        [month, { ...spend, planted: 1 }],
        /line 2 is not a ledger line/
      ],
      [
        'a missing field',
        [month, { ...spend, feeMicros: undefined }],
        /line 2 is not a ledger line/
      ],
      [
        'a negative fee',
        [month, { ...spend, feeMicros: -5 }],
        /line 2 is not a ledger line/
      ],
      [
        'a time of no form',
        [month, { ...spend, at: 'planted' }],
        /line 2 is not a ledger line/
      ],
      [
        'a day of another month',
        [month, { ...spend, day: '2026-11-30' }],
        /line 2 belongs to another month/
      ],
      ['a sent with no intent', [month, sent], /line 2 is a sent with no/],
      ['a saved with no intent', [month, saved], /line 2 is a saved with no/],
      ['a void with no intent', [month, voided], /line 2 is a void with no/],
      [
        'a sent on another day',
        [month, spend, { ...sent, day: '2026-12-11' }],
        /line 3 is not on its intent's day/
      ],
      ['a saved with no sent', [month, spend, saved], /line 3 saves a payment/],
      [
        'saved twice',
        [month, spend, sent, saved, { ...saved, id: 'other' }],
        /line 5 saves a payment twice/
      ],
      [
        'a sent after a void',
        [month, good[4], voided, { ...sent, intent: other.id }],
        /line 4 follows the void/
      ],
      [
        'voided twice',
        [month, good[4], voided, { ...voided, id: 'other' }],
        /line 4 follows the void/
      ],
      ['a repeated id', [month, spend, spend], /line 3 repeats an id/]
    ]
    for (const [name, lines, pattern] of cases) {
      const text = lines
        .map(l => (typeof l === 'string' ? l : JSON.stringify(l)) + '\n')
        .join('')
      writeFileSync(bench.path(), text)
      const refusal = bench.refusal()
      assert.match(refusal, pattern, name)
      assert.doesNotMatch(refusal, /planted/, name)
      // A refused start changes nothing:
      assert.equal(bench.text(), text, name)
    }
  })

  it('refuses a file or directory that is not private, a link and another name', () => {
    const bench = new Bench()
    chmodSync(bench.path(), 0o644)
    assert.match(bench.refusal(), /^2026-12\.jsonl is open to other users/)
    chmodSync(bench.path(), 0o000)
    assert.equal(bench.refusal(), '2026-12.jsonl cannot be opened')
    chmodSync(bench.path(), 0o600)
    chmodSync(bench.dir, 0o750)
    assert.match(bench.refusal(), /with mode 0700/)
    // One that its owner cannot list, or not even look at:
    const unread = 'The ledger directory cannot be read (EACCES)'
    chmodSync(bench.dir, 0o300)
    assert.equal(bench.refusal(), unread)
    chmodSync(bench.dir, 0o700)
    const above = join(root, 'above')
    mkdirSync(join(above, 'ledger'), { recursive: true, mode: 0o700 })
    chmodSync(above, 0o600)
    assert.throws(() => new Ledger(join(above, 'ledger'), () => new Date()), {
      message: unread
    })
    chmodSync(above, 0o700)
    renameSync(bench.path(), join(root, 'moved'))
    symlinkSync(join(root, 'moved'), bench.path())
    assert.equal(bench.refusal(), '2026-12.jsonl is a link')
    rmSync(bench.path())
    renameSync(join(root, 'moved'), bench.path())
    writeFileSync(bench.path('2026-13'), '')
    assert.match(bench.refusal(), /a file of no month/)
  })

  it('refuses a file cut in its last line, and loads with that line removed', () => {
    for (const torn of ['sent', 'intent'] as const) {
      const bench = new Bench()
      const ledger = bench.open()
      const paid = ledger.append(intent({ source: 'a', feeMicros: 9 }))
      if (torn === 'sent') {
        ledger.append({ kind: 'sent', intent: paid.id, txid: 't' })
      } else {
        ledger.append(intent({ source: 'b', feeMicros: 100 }))
      }
      ledger.close()
      const whole = bench.text()
      // Cut in the middle, and with only the newline gone:
      for (const cut of [30, 1]) {
        writeFileSync(bench.path(), whole.slice(0, -cut))
        assert.equal(
          bench.refusal(),
          '2026-12.jsonl line 3 is unfinished: it has no newline'
        )
      }
      const kept = whole.split('\n').slice(0, 2).join('\n') + '\n'
      writeFileSync(bench.path(), kept)
      const { state } = bench.open()
      assert.equal(state.holdOn('a')?.line.id, paid.id)
      assert.equal(state.holdOn('a')?.sentTxid, undefined)
      assert.equal(state.spentMicros(DAY), 9)
      assert.equal(state.intents.size, 1)
      assert.equal(state.holdOn('b'), undefined)
    }
  })

  it('knows an address in capitals, where it is the same one', () => {
    const { state } = new Bench().open()
    const bench = new Bench()
    const ledger = bench.open()
    for (const [paid, asked, isSame] of [
      ['ltc1qpayee', 'LTC1QPAYEE', true],
      ['0xAbCd', '0XABCD', true],
      ['rPayee1', 'rpayee1', false]
    ] as const) {
      ledger.append(intent({ address: paid }))
      const found = ledger.state.paymentsTo(asked).length
      assert.equal(found, isSame ? 1 : 0, paid)
    }
    assert.equal(state.intents.size, 0)
  })

  it('writes and syncs a line before it counts', t => {
    const bench = new Bench()
    const ledger = bench.open()
    let seen = ''
    const { fsyncSync } = fs
    t.mock.method(fs, 'fsyncSync', (fd: number) => {
      seen = bench.text()
      assert.equal(ledger.state.intents.size, 0)
      fsyncSync(fd)
    })
    const { id } = ledger.append(intent())
    assert.ok(seen.includes(id))
    assert.equal(ledger.state.intents.size, 1)
  })

  it('writes a whole line when the system takes it in parts', t => {
    const bench = new Bench()
    const ledger = bench.open()
    const { writeSync } = fs
    t.mock.method(
      fs,
      'writeSync',
      (fd: number, bytes: Uint8Array, from: number) =>
        writeSync(fd, bytes, from, Math.min(50, bytes.length - from))
    )
    ledger.append(intent())
    t.mock.restoreAll()
    assert.equal(bench.reopen(ledger).state.intents.size, 1)
  })

  it('writes nothing more after a failed write or fsync, until a restart', t => {
    const full = (): never => {
      throw Object.assign(new Error('planted'), { code: 'ENOSPC' })
    }
    for (const call of ['writeSync', 'fsyncSync'] as const) {
      const bench = new Bench()
      const ledger = bench.open()
      t.mock.method(fs, call, full)
      assert.throws(
        () => ledger.append(intent({ source: 'a' })),
        (error: Error) =>
          error instanceof LedgerUnavailable &&
          error.message === 'The ledger could not be written (ENOSPC)'
      )
      t.mock.restoreAll()
      assert.equal(ledger.available, false)
      assert.equal(ledger.state.intents.size, 0)
      const before = bench.text()
      assert.throws(() => ledger.append(intent()), LedgerUnavailable)
      assert.throws(() => {
        ledger.openMonth('2027-01')
      }, LedgerUnavailable)
      assert.equal(bench.text(), before)
      const again = bench.reopen(ledger)
      // The line that was written but not synced is there, and it counts:
      assert.equal(again.state.intents.size, call === 'fsyncSync' ? 1 : 0)
      again.append(intent())
    }
  })

  it('does not start a file again that was removed while it ran', () => {
    const bench = new Bench()
    const ledger = bench.open()
    rmSync(bench.path())
    assert.throws(() => ledger.append(intent()), /could not be written/)
    assert.equal(existsSync(bench.path()), false)
    assert.equal(ledger.available, false)
  })

  it('takes nothing once it is closed', () => {
    const ledger = new Bench().open()
    ledger.close()
    ledger.close()
    assert.throws(() => ledger.append(intent()), LedgerUnavailable)
  })
})

describe('ledger lock', () => {
  const HOLD = join(__dirname, 'test', 'holdLedger.ts')

  /** A process that opens the ledger, and the first line it prints. */
  const hold = async (
    dir: string
  ): Promise<{ said: string; kill: () => Promise<void> }> => {
    const child = spawn(process.execPath, [...TS_CHILD, HOLD, dir], {
      stdio: ['ignore', 'pipe', 'inherit']
    })
    const exited = once(child, 'exit')
    const [data] = await once(child.stdout, 'data')
    return {
      said: String(data).trim(),
      kill: async () => {
        child.kill('SIGKILL')
        await exited
      }
    }
  }

  it('is refused while another process holds it, and free after SIGKILL', async () => {
    const bench = new Bench()
    const holder = await hold(bench.dir)
    try {
      assert.equal(holder.said, 'held')
      assert.equal(bench.refusal(), 'The ledger is in use by another process')
    } finally {
      await holder.kill()
    }
    assert.equal(bench.refusal(), 'loaded')
    const path = join(bench.dir, 'ledger.lock')
    assert.equal(statSync(path).mode & 0o777, 0o600)
  })

  it('is let go by a test’s process whose test was killed', async () => {
    const bench = new Bench()
    // Stands for the test: it starts a holder, and says when that holds it.
    const test = spawn(process.execPath, [
      '-e',
      `const { spawn } = require('node:child_process')
       const args = JSON.parse(process.argv[1])
       spawn(process.execPath, args, { stdio: 'inherit' })`,
      JSON.stringify([...TS_CHILD, HOLD, bench.dir])
    ])
    const ended = once(test, 'exit')
    const [data] = await once(test.stdout, 'data')
    assert.equal(String(data).trim(), 'held')
    test.kill('SIGKILL')
    await ended
    for (let i = 0; i < 50 && bench.refusal() !== 'loaded'; ++i) {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.equal(bench.refusal(), 'loaded')
  })

  it('is free when its file names a live process that does not hold it', () => {
    const bench = new Bench()
    const path = join(bench.dir, 'ledger.lock')
    writeFileSync(path, String(process.pid), { mode: 0o600 })
    assert.equal(bench.refusal(), 'loaded')
  })

  it('goes to exactly one of two that start at once', async () => {
    const bench = new Bench()
    const both = await Promise.all([hold(bench.dir), hold(bench.dir)])
    await Promise.all(
      both.map(async one => {
        await one.kill()
      })
    )
    const said = both.map(one => one.said).sort()
    assert.match(said[0], /in use by another process$/)
    assert.equal(said[1], 'held')
  })

  it('is let go when the files are refused', () => {
    const bench = new Bench()
    const good = bench.text()
    writeFileSync(bench.path(), '')
    assert.match(bench.refusal(), /line 1 is missing/)
    writeFileSync(bench.path(), good)
    assert.equal(bench.refusal(), 'loaded')
  })

  it('refuses a system without the lock, and a lock it cannot open', t => {
    const bench = new Bench()
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    try {
      Object.defineProperty(process, 'platform', { value: 'linux' })
      assert.equal(bench.refusal(), 'The ledger can only be locked on macOS')
    } finally {
      if (platform != null) Object.defineProperty(process, 'platform', platform)
    }
    mkdirSync(join(bench.dir, 'ledger.lock'))
    assert.equal(bench.refusal(), 'The ledger cannot be locked (EISDIR)')
  })
})
