import { describe, expect, it } from '@jest/globals'

import { formatPriceChange, getPriceChangeRatio } from '../util/priceChange'

describe('getPriceChangeRatio', () => {
  it('measures from the first to the last price, ignoring the high and low', () => {
    const prices = [{ y: 100 }, { y: 150 }, { y: 50 }, { y: 110 }]
    expect(getPriceChangeRatio(prices)).toBeCloseTo(0.1)
  })

  it('reports a drop as a negative ratio', () => {
    expect(getPriceChangeRatio([{ y: 200 }, { y: 150 }])).toBeCloseTo(-0.25)
  })

  it('returns undefined without two points or a positive start price', () => {
    expect(getPriceChangeRatio([])).toBeUndefined()
    expect(getPriceChangeRatio([{ y: 100 }])).toBeUndefined()
    expect(getPriceChangeRatio([{ y: 0 }, { y: 10 }])).toBeUndefined()
    expect(getPriceChangeRatio([{ y: NaN }, { y: 10 }])).toBeUndefined()
  })
})

describe('formatPriceChange', () => {
  it('signs and rounds gains to two decimals', () => {
    expect(formatPriceChange(0.04321)).toEqual({
      direction: 'up',
      text: '+4.32%'
    })
  })

  it('keeps the minus sign on losses', () => {
    expect(formatPriceChange(-0.125)).toEqual({
      direction: 'down',
      text: '-12.5%'
    })
  })

  it('shows a flat window as 0%', () => {
    expect(formatPriceChange(0)).toEqual({ direction: 'flat', text: '0%' })
  })

  it('marks a change below the display precision', () => {
    expect(formatPriceChange(0.00004)).toEqual({
      direction: 'up',
      text: '<0.01%'
    })
    expect(formatPriceChange(-0.00004).direction).toBe('down')
  })

  it('does not group large gains', () => {
    expect(formatPriceChange(12.3456).text).toBe('+1234.56%')
  })
})
