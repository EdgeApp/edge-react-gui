import { describe, expect, it } from '@jest/globals'

import { priceAlertHistory, priceAlertRate } from './priceAlert'
import { rateHistoryDocs } from './rateHistory'

const NOW = Date.UTC(2026, 11, 13, 20, 7, 30)
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

describe('priceAlertHistory', () => {
  it('stores the price around an hour and a day before now, and not now', () => {
    const history = priceAlertHistory(NOW, 'bitcoin', 10000)
    expect(history).toEqual([
      {
        from: new Date(NOW - 3 * HOUR).toISOString(),
        to: new Date(NOW - 30 * MINUTE).toISOString(),
        crypto: { bitcoin: 10000 }
      },
      {
        from: new Date(NOW - 26 * HOUR).toISOString(),
        to: new Date(NOW - 23.5 * HOUR).toISOString(),
        crypto: { bitcoin: 10000 }
      }
    ])

    // The daemon asks for the rate an hour and a day back, floored to five
    // minutes; each of those slots is a stored row, and now's slot is not:
    const slot = (time: number): string =>
      new Date(Math.floor(time / (5 * MINUTE)) * 5 * MINUTE).toISOString()
    const ids = rateHistoryDocs(history).map(doc => doc._id)
    for (const lag of [0, 10 * MINUTE, 25 * MINUTE]) {
      expect(ids).toContain(slot(NOW + lag - HOUR))
      expect(ids).toContain(slot(NOW + lag - 24 * HOUR))
      expect(ids).not.toContain(slot(NOW + lag))
    }
  })
})

describe('priceAlertRate', () => {
  it('moves the price twice the threshold up', () => {
    expect(priceAlertRate(10000, 3)).toBe(10600)
    expect(priceAlertRate(2500, 0.5)).toBe(2525)
  })

  it('refuses a missing or empty threshold', () => {
    expect(() => priceAlertRate(10000, NaN)).toThrow(
      "the alert's hourlyChange must be positive, not NaN"
    )
    expect(() => priceAlertRate(10000, 0)).toThrow('not 0')
  })
})
