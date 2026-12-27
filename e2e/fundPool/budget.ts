// The caps on what the pool may lose to network fees and swap spreads, and the
// one step that checks them and reserves. It has no `await` in it, so two
// requests at once can never both take the last of a cap. A reservation lives
// in memory until its intent is in the ledger, which counts it from then on.

import {
  dayOf,
  type IntentLine,
  type Ledger,
  monthOf,
  type NewEntry
} from './ledger'
import { asMicros } from './money'

/** USD 2,000 in a UTC month, in micro-dollars. */
export const MONTH_CAP = 2_000_000_000

/** A day's even share of the month's cap, rounded down. */
export function dayCap(day: string): number {
  const [year, month] = day.split('-').map(Number)
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return Math.floor(MONTH_CAP / daysInMonth)
}

/** A payment the caps do not allow. */
export class BudgetRefused extends Error {
  readonly code = 'blocked: pool budget'
}

export interface Ration {
  currency: string
  /** The most `fund`s and lease top-ups of the currency in a day. */
  limit: number
}

export interface Reservation {
  /** The UTC day the spend counts on, however late it is sent. */
  readonly day: string
  /** Appends the spend's intent, which takes the reservation's place. */
  enter: (intent: ReservedIntent) => IntentLine
  /** Gives the reservation back. After `enter`, or a second time, does nothing. */
  release: () => void
}

/** An intent without what its reservation already fixed. */
export type ReservedIntent = Omit<
  Extract<NewEntry, { kind: 'intent' }>,
  'kind' | 'day' | 'feeMicros'
>

export interface Total {
  /** Micro-dollars in the ledger, open spends included. */
  spent: number
  /** Micro-dollars of spends with no intent yet. */
  reserved: number
  cap: number
  remaining: number
}

interface Held {
  day: string
  feeMicros: number
  currency?: string
}

export class Budget {
  private readonly held = new Set<Held>()

  constructor(
    private readonly ledger: Ledger,
    private readonly now: () => Date
  ) {}

  /** Refuses a fee that would take today's or this month's total past its cap. */
  checkCaps(feeMicros: number, day = dayOf(this.now())): void {
    const totals = this.totals(day)
    for (const period of ['day', 'month'] as const) {
      const { spent, reserved, cap } = totals[period]
      if (spent + reserved + feeMicros > cap) {
        throw new BudgetRefused(`The fee would pass the ${period}'s cap`)
      }
    }
  }

  /**
   * Reserves a fee, and one of the day's rations when there is a `ration`.
   * A spend that is not `capped` brings money home: it is counted, never
   * refused.
   */
  reserve(opts: {
    feeMicros: number
    capped: boolean
    ration?: Ration
  }): Reservation {
    const { capped, ration } = opts
    const feeMicros = asMicros(opts.feeMicros)
    const day = dayOf(this.now())
    // First, so that no intent is left without a file to go in:
    this.ledger.openMonth(monthOf(day))

    if (capped) this.checkCaps(feeMicros, day)
    if (ration != null) {
      const { currency, limit } = ration
      const reserved = [...this.held].filter(
        held => held.day === day && held.currency === currency
      ).length
      if (this.ledger.state.fundsOn(day, currency) + reserved >= limit) {
        throw new BudgetRefused(
          `The day's ${limit} payments of ${currency} are made`
        )
      }
    }

    const held: Held = { day, feeMicros, currency: ration?.currency }
    this.held.add(held)
    return {
      day,
      enter: intent => {
        if (!this.held.has(held)) {
          throw new Error('The reservation was already given back or entered')
        }
        const line = this.ledger.append({
          ...intent,
          kind: 'intent',
          day,
          feeMicros
        }) as IntentLine
        this.held.delete(held)
        return line
      },
      release: () => {
        this.held.delete(held)
      }
    }
  }

  /** What a day and its month have used, and what is left of each cap. */
  totals(day: string): { day: Total; month: Total } {
    const month = monthOf(day)
    const total = (
      period: string,
      cap: number,
      counts: (held: Held) => boolean
    ): Total => {
      const spent = this.ledger.state.spentMicros(period)
      let reserved = 0
      for (const held of this.held) {
        if (counts(held)) reserved += held.feeMicros
      }
      return {
        spent,
        reserved,
        cap,
        remaining: Math.max(0, cap - spent - reserved)
      }
    }
    return {
      day: total(day, dayCap(day), held => held.day === day),
      month: total(month, MONTH_CAP, held => monthOf(held.day) === month)
    }
  }
}
