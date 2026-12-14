import { describe, expect, it } from '@jest/globals'

import type { FiatPaymentType } from '../../../../plugins/gui/fiatPluginTypes'
import type { SettlementRange } from '../../../../plugins/ramps/rampPluginTypes'
import { getSettlementRange } from '../../../../plugins/ramps/utils/getSettlementRange'
import { fakeFiatPaymentTypes } from '../../../../util/fake/fakeFiatPaymentTypes'

const domesticSchemes: FiatPaymentType[] = [
  'bancomatpay',
  'bancontact',
  'belfius',
  'blik',
  'eps',
  'mbway',
  'multibanco',
  'swish'
]

const zeroMinutesToADay: SettlementRange = {
  min: { value: 0, unit: 'minutes' },
  max: { value: 24, unit: 'hours' }
}

const fiveMinutesToADay: SettlementRange = {
  min: { value: 5, unit: 'minutes' },
  max: { value: 24, unit: 'hours' }
}

const units = ['minutes', 'hours', 'days']

describe('getSettlementRange', () => {
  it('returns a buy and a sell range for every payment type', () => {
    for (const paymentType of fakeFiatPaymentTypes) {
      for (const direction of ['buy', 'sell'] as const) {
        const range = getSettlementRange(paymentType, direction)
        expect(range.min.value).toBeGreaterThanOrEqual(0)
        expect(range.max.value).toBeGreaterThanOrEqual(0)
        expect(units).toContain(range.min.unit)
        expect(units).toContain(range.max.unit)
      }
    }
  })

  it.each(domesticSchemes)('settles %s like iDEAL both ways', paymentType => {
    expect(getSettlementRange(paymentType, 'buy')).toEqual(zeroMinutesToADay)
    expect(getSettlementRange(paymentType, 'sell')).toEqual(zeroMinutesToADay)
    expect(getSettlementRange(paymentType, 'buy')).toEqual(
      getSettlementRange('ideal', 'buy')
    )
    expect(getSettlementRange(paymentType, 'sell')).toEqual(
      getSettlementRange('ideal', 'sell')
    )
  })

  it('keeps the iDEAL and Klarna ranges', () => {
    expect(getSettlementRange('ideal', 'buy')).toEqual(zeroMinutesToADay)
    expect(getSettlementRange('ideal', 'sell')).toEqual(zeroMinutesToADay)
    expect(getSettlementRange('klarna', 'buy')).toEqual(fiveMinutesToADay)
    expect(getSettlementRange('klarna', 'sell')).toEqual(fiveMinutesToADay)
  })

  it('defaults to the buy direction', () => {
    for (const paymentType of fakeFiatPaymentTypes) {
      expect(getSettlementRange(paymentType)).toEqual(
        getSettlementRange(paymentType, 'buy')
      )
    }
    // Credit settles differently per direction, so the default is visible:
    expect(getSettlementRange('credit')).not.toEqual(
      getSettlementRange('credit', 'sell')
    )
  })
})
