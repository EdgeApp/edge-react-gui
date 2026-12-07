import { describe, expect, test } from '@jest/globals'

import { getQuoteMarketDelta } from '../../../../plugins/ramps/utils/getQuoteMarketDelta'

describe('getQuoteMarketDelta', () => {
  test('quote above market', () => {
    expect(getQuoteMarketDelta(102, 100)).toEqual({
      direction: 'above',
      percentText: '2%'
    })
  })

  test('quote below market', () => {
    expect(getQuoteMarketDelta(98.5, 100)).toEqual({
      direction: 'below',
      percentText: '1.5%'
    })
  })

  test('differences that round to zero read as at market', () => {
    expect(getQuoteMarketDelta(100.04, 100)).toEqual({
      direction: 'at',
      percentText: '0%'
    })
    expect(getQuoteMarketDelta(100, 100)?.direction).toBe('at')
  })

  test('unknown rates hide the comparison', () => {
    expect(getQuoteMarketDelta(100, 0)).toBeUndefined()
    expect(getQuoteMarketDelta(0, 100)).toBeUndefined()
    expect(getQuoteMarketDelta(-1, 100)).toBeUndefined()
    expect(getQuoteMarketDelta(NaN, 100)).toBeUndefined()
    expect(getQuoteMarketDelta(100, Infinity)).toBeUndefined()
  })
})
