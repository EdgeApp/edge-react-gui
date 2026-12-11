import { describe, expect, it } from '@jest/globals'

import { asRateHistory, MAX_HISTORY_SLOTS } from './rateHistory'

describe('asRateHistory', () => {
  it('expands a range into one row per five-minute slot, floored', () => {
    const docs = asRateHistory([
      {
        from: '2026-12-10T10:03:00Z',
        to: '2026-12-10T10:14:59Z',
        crypto: { bitcoin: 8000 },
        fiat: { EUR: 1.25 }
      }
    ])
    expect(docs.map(doc => doc._id)).toEqual([
      '2026-12-10T10:00:00.000Z',
      '2026-12-10T10:05:00.000Z',
      '2026-12-10T10:10:00.000Z'
    ])
    expect(docs[0]).toEqual({
      _id: '2026-12-10T10:00:00.000Z',
      crypto: { bitcoin: { USD: 8000 } },
      fiat: { EUR: { USD: 1.25 } },
      e2eHistory: true
    })
  })

  it('writes from alone as one slot, and lets a later entry win', () => {
    const docs = asRateHistory([
      { from: '2026-12-10T10:05:00Z', crypto: { bitcoin: 1, ethereum: 2 } },
      {
        from: '2026-12-10T10:00:00Z',
        to: '2026-12-10T10:05:00Z',
        crypto: { bitcoin: 3 }
      }
    ])
    expect(docs.map(doc => [doc._id, doc.crypto])).toEqual([
      ['2026-12-10T10:00:00.000Z', { bitcoin: { USD: 3 } }],
      [
        '2026-12-10T10:05:00.000Z',
        { bitcoin: { USD: 3 }, ethereum: { USD: 2 } }
      ]
    ])
  })

  it('accepts token keys and an empty history', () => {
    expect(
      asRateHistory([
        { from: '2026-12-10T10:00:00Z', crypto: { ethereum_a0b8: 1 } }
      ])[0].crypto
    ).toEqual({ ethereum_a0b8: { USD: 1 } })
    expect(asRateHistory([])).toEqual([])
  })

  it.each([
    [{}, 'history must be an array'],
    [[1], 'history[0] must be an object'],
    [
      [{ from: 'x', crypto: { bitcoin: 1 } }],
      'history[0].from must be an ISO date'
    ],
    [
      [{ from: '2026-12-10T10:00:00Z', to: 'x', crypto: { bitcoin: 1 } }],
      'history[0].to must be an ISO date'
    ],
    [
      [
        {
          from: '2026-12-10T10:00:00Z',
          to: '2026-12-10T09:00:00Z',
          crypto: { bitcoin: 1 }
        }
      ],
      'history[0].to is before its from'
    ],
    [[{ from: '2026-12-10T10:00:00Z' }], 'history[0] names no rate'],
    [
      [{ from: '2026-12-10T10:00:00Z', crypto: [] }],
      'history[0].crypto must be an object'
    ],
    [
      [{ from: '2026-12-10T10:00:00Z', crypto: { Bitcoin: 1 } }],
      'history[0].crypto.Bitcoin is not a valid key'
    ],
    [
      [{ from: '2026-12-10T10:00:00Z', fiat: { eur: 1 } }],
      'history[0].fiat.eur is not a valid key'
    ],
    [
      [{ from: '2026-12-10T10:00:00Z', crypto: { bitcoin: 0 } }],
      'history[0].crypto.bitcoin must be a finite positive number'
    ],
    [
      [
        {
          from: '2026-01-01T00:00:00Z',
          to: '2026-02-01T00:00:00Z',
          crypto: { bitcoin: 1 }
        }
      ],
      `history spans more than ${MAX_HISTORY_SLOTS} five-minute slots`
    ]
  ])('refuses %j', (raw, message) => {
    expect(() => asRateHistory(raw)).toThrow(message)
  })
})
