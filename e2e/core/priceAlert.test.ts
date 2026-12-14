import { describe, expect, it } from '@jest/globals'

import {
  priceAlertHistory,
  priceAlertRate,
  publishFailures
} from './priceAlert'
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
    expect(priceAlertRate(10000, 3)).toBeCloseTo(10600)
    expect(priceAlertRate(2500, 0.5)).toBeCloseTo(2525)
  })

  it('moves a low price by the same share, unrounded', () => {
    expect(priceAlertRate(10, 3)).toBeCloseTo(10.6)
    expect(priceAlertRate(0.4, 3)).toBeCloseTo(0.424)
  })

  it('refuses a missing or empty threshold', () => {
    expect(() => priceAlertRate(10000, undefined)).toThrow(
      'the alert has no hourlyChange'
    )
    expect(() => priceAlertRate(10000, NaN)).toThrow(
      "the alert's hourlyChange must be positive, not NaN"
    )
    expect(() => priceAlertRate(10000, 0)).toThrow('not 0')
  })
})

describe('publishFailures', () => {
  const sent = '{"level":30,"msg":"Send to device: mine"}'

  it('finds nothing in a send that logged no outcome', () => {
    expect(publishFailures(`${sent}\n`, 'mine')).toEqual([])
  })

  it("finds any capture, and the device's own send errors", () => {
    const captured = '{"level":30,"captureId":"c1","msg":"Captured push"}'
    const unknown = '{"level":30,"deviceId":"mine","msg":"Unknown error"}'
    const disabled = '{"level":30,"msg":"Disabling device: mine"}'
    const other = '{"level":30,"deviceId":"stale","msg":"Unknown error"}'
    expect(
      publishFailures(
        [sent, captured, unknown, disabled, other].join('\n'),
        'mine'
      )
    ).toEqual([captured, unknown, disabled])
  })

  it("finds the device's message the daemon failed to handle, not another's", () => {
    // As the publish daemon's catch logs it: the queued message as text,
    // with the device id inside, then the error:
    const failedLine = (deviceId: string): string =>
      JSON.stringify({
        level: 40,
        msg: 'Failed to handle message',
        body: JSON.stringify({ deviceId, message: { title: 'BTC' } }),
        error: { message: 'Failed to parse private key' }
      })
    const failed = failedLine('mine')
    expect(
      publishFailures([sent, failed, failedLine('stale')].join('\n'), 'mine')
    ).toEqual([failed])
  })
})
