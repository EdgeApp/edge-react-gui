import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import {
  Budget,
  BudgetRefused,
  dayCap,
  MONTH_CAP,
  type ReservedIntent
} from './budget'
import { initLedger, Ledger, LedgerUnavailable } from './ledger'

const root = mkdtempSync(join(tmpdir(), 'fund-pool-budget-'))
const opened: Ledger[] = []
let counter = 0

/** A ledger and its budget, at a time the test can move. */
class Bench {
  readonly dir = join(root, `ledger-${++counter}`)
  ledger: Ledger
  budget: Budget

  constructor(public time: string) {
    initLedger(this.dir, new Date(time))
    this.ledger = this.open()
    this.budget = new Budget(this.ledger, this.now)
  }

  readonly now = (): Date => new Date(this.time)

  private open(): Ledger {
    const ledger = new Ledger(this.dir, this.now)
    opened.push(ledger)
    return ledger
  }

  restart(): void {
    this.ledger.close()
    this.ledger = this.open()
    this.budget = new Budget(this.ledger, this.now)
  }

  /** Enters a cost on a day of its own, past every cap check. */
  spend(feeMicros: number, day: string): void {
    this.ledger.append({
      kind: 'record',
      day,
      what: 'send',
      chain: 'litecoin',
      pluginId: 'litecoin',
      currency: 'litecoin',
      tokenId: null,
      nativeAmount: '1',
      feeNative: '1',
      feeMicros,
      spreadMicros: 0,
      received: null,
      run: null,
      txid: `txid-${++counter}`
    })
  }
}

const intent = (over: Partial<ReservedIntent> = {}): ReservedIntent => ({
  purpose: 'fund',
  key: `fund:${++counter}`,
  leaseId: null,
  chain: 'bitcoin',
  pluginId: 'bitcoin',
  source: `wallet-${counter}`,
  walletId: `wallet-${counter}`,
  address: 'address',
  currency: 'bitcoin',
  tokenId: null,
  nativeAmount: '1',
  feeNative: '1',
  run: null,
  txid: null,
  signedWith: null,
  coins: null,
  ...over
})

const NOON = '2026-12-10T12:00:00.000Z'
const DAY = '2026-12-10'

after(() => {
  for (const ledger of opened) ledger.close()
  rmSync(root, { recursive: true, force: true })
})

describe('budget', () => {
  it("divides the month's cap by its days, rounded down", () => {
    assert.equal(MONTH_CAP, 2000000000)
    assert.equal(dayCap('2026-02-01'), 71428571)
    assert.equal(dayCap('2028-02-29'), 68965517)
    assert.equal(dayCap('2026-04-30'), 66666666)
    assert.equal(dayCap('2026-12-31'), 64516129)
  })

  it("takes a fee that reaches the day's cap exactly, and refuses one micro-dollar more", () => {
    const bench = new Bench(NOON)
    const cap = dayCap(DAY)
    bench.spend(cap - 100, DAY)
    assert.throws(
      () => bench.budget.reserve({ feeMicros: 101, capped: true }),
      (error: Error) =>
        error instanceof BudgetRefused &&
        error.code === 'blocked: pool budget' &&
        error.message.includes("the day's cap")
    )
    bench.budget.reserve({ feeMicros: 100, capped: true }).enter(intent())
    assert.deepEqual(bench.budget.totals(DAY).day, {
      spent: cap,
      reserved: 0,
      cap,
      remaining: 0
    })
    assert.throws(
      () => bench.budget.reserve({ feeMicros: 1, capped: true }),
      BudgetRefused
    )
  })

  it("takes a fee that reaches the month's cap exactly, and refuses one micro-dollar more", () => {
    const bench = new Bench(NOON)
    bench.spend(MONTH_CAP - 100, '2026-12-01')
    assert.throws(
      () => bench.budget.reserve({ feeMicros: 101, capped: true }),
      /the month's cap/
    )
    bench.budget.reserve({ feeMicros: 100, capped: true }).enter(intent())
    const { day, month } = bench.budget.totals(DAY)
    assert.equal(day.spent, 100)
    assert.equal(month.remaining, 0)
    bench.time = '2026-12-31T23:59:59.999Z'
    assert.throws(
      () => bench.budget.reserve({ feeMicros: 1, capped: true }),
      /the month's cap/
    )
    // A new month in UTC starts from nothing:
    bench.time = '2027-01-01T00:00:00.000Z'
    bench.budget.reserve({ feeMicros: 1, capped: true })
  })

  it('counts a reservation at once, and gives it back once', () => {
    const { budget } = new Bench(NOON)
    const cap = dayCap(DAY)
    const first = budget.reserve({ feeMicros: cap - 10, capped: true })
    assert.equal(budget.totals(DAY).day.reserved, cap - 10)
    assert.equal(budget.totals(DAY).month.reserved, cap - 10)
    // The second of two at once, with room for one:
    assert.throws(
      () => budget.reserve({ feeMicros: 11, capped: true }),
      BudgetRefused
    )
    const second = budget.reserve({ feeMicros: 10, capped: true })
    first.release()
    first.release()
    assert.equal(budget.totals(DAY).day.reserved, 10)
    assert.throws(() => first.enter(intent()), /given back or entered/)
    second.enter(intent())
    second.release()
    assert.throws(() => second.enter(intent()), /given back or entered/)
    const { spent, reserved } = budget.totals(DAY).day
    assert.deepEqual({ spent, reserved }, { spent: 10, reserved: 0 })
  })

  it('keeps a spend on the day it was reserved, over midnight and a restart', () => {
    const bench = new Bench('2026-12-31T23:59:59.999Z')
    const reservation = bench.budget.reserve({ feeMicros: 70, capped: true })
    bench.time = '2027-01-01T00:00:00.000Z'
    const other = bench.budget.reserve({ feeMicros: 5, capped: true })
    assert.equal(reservation.day, '2026-12-31')
    assert.equal(other.day, '2027-01-01')
    assert.equal(bench.budget.totals('2027-01-01').month.reserved, 5)
    const line = reservation.enter(intent())
    assert.equal(line.day, '2026-12-31')
    assert.equal(line.feeMicros, 70)
    assert.equal(line.at, bench.time)
    other.release()
    bench.restart()
    assert.equal(bench.budget.totals('2026-12-31').month.spent, 70)
    assert.equal(bench.budget.totals('2027-01-01').month.spent, 0)
  })

  it('counts a day in UTC', () => {
    const bench = new Bench('2026-12-10T23:59:59.999Z')
    bench.spend(dayCap(DAY), DAY)
    assert.throws(
      () => bench.budget.reserve({ feeMicros: 1, capped: true }),
      BudgetRefused
    )
    bench.time = '2026-12-11T00:00:00.000Z'
    bench.budget.reserve({ feeMicros: 1, capped: true })
  })

  it('never refuses money that comes home, and then refuses the rest', () => {
    const bench = new Bench(NOON)
    const cap = dayCap(DAY)
    bench.spend(cap, DAY)
    bench.budget
      .reserve({ feeMicros: 500, capped: false })
      .enter(intent({ purpose: 'return', key: null }))
    const { spent, remaining } = bench.budget.totals(DAY).day
    assert.deepEqual({ spent, remaining }, { spent: cap + 500, remaining: 0 })
    assert.throws(
      () => bench.budget.reserve({ feeMicros: 0, capped: true }),
      BudgetRefused
    )
  })

  it("counts reserved, open and sent payments against a currency's day, and not void ones", () => {
    const bench = new Bench(NOON)
    const { budget, ledger } = bench
    const one = {
      feeMicros: 1,
      capped: true,
      ration: { currency: 'bitcoin', limit: 3 }
    }
    const sent = budget.reserve(one).enter(intent())
    ledger.append({ kind: 'sent', intent: sent.id, txid: 't' })
    ledger.append({ kind: 'saved', intent: sent.id })
    const open = budget.reserve(one).enter(intent({ purpose: 'topUp' }))
    const reserved = budget.reserve(one)
    assert.throws(
      () => budget.reserve(one),
      (error: Error) =>
        error instanceof BudgetRefused && error.message.includes('3 payments')
    )
    // Another currency has a ration of its own:
    budget.reserve({ ...one, ration: { currency: 'litecoin', limit: 1 } })
    reserved.release()
    budget.reserve(one).release()
    ledger.append({ kind: 'void', intent: open.id, reason: 'settled' })
    budget.reserve(one).enter(intent())
    budget.reserve(one).enter(intent())
    assert.throws(() => budget.reserve(one), BudgetRefused)
    // Also after a restart, and until the day ends:
    bench.restart()
    assert.throws(() => bench.budget.reserve(one), BudgetRefused)
    bench.time = '2026-12-11T00:00:00.000Z'
    bench.budget.reserve(one)
  })

  it('refuses a fee that is no amount, and a ledger that cannot be written', () => {
    const bench = new Bench(NOON)
    for (const feeMicros of [NaN, -1, 0.5, Infinity]) {
      assert.throws(
        () => bench.budget.reserve({ feeMicros, capped: true }),
        TypeError
      )
    }
    const reservation = bench.budget.reserve({ feeMicros: 9, capped: true })
    bench.ledger.close()
    assert.throws(() => reservation.enter(intent()), LedgerUnavailable)
    // Nothing was entered, so it counts until it is given back:
    assert.equal(bench.budget.totals(DAY).day.reserved, 9)
    reservation.release()
    assert.equal(bench.budget.totals(DAY).day.reserved, 0)
    assert.throws(
      () => bench.budget.reserve({ feeMicros: 1, capped: true }),
      LedgerUnavailable
    )
  })
})
