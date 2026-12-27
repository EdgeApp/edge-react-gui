import { describe, expect, it } from '@jest/globals'

import {
  getMoonpayBuyApiAmounts,
  isMoonpayBuyMismatch
} from '../../../plugins/ramps/moonpay/moonpayBuyTracking'
import { asMoonpayTransaction } from '../../../plugins/ramps/moonpay/moonpayRampTypes'

// GET /v1/transactions/:id right after the widget redirect: MoonPay has not
// settled the crypto amount or the fees yet.
const pendingReply = {
  id: 'test-pending-transaction-id',
  status: 'pending',
  baseCurrencyAmount: 96.01,
  quoteCurrencyAmount: null,
  feeAmount: null,
  extraFeeAmount: null,
  networkFeeAmount: null
}

const completedReply = {
  id: 'test-completed-transaction-id',
  status: 'completed',
  baseCurrencyAmount: 96.01,
  quoteCurrencyAmount: 0.0012,
  feeAmount: 3.99,
  extraFeeAmount: 0,
  networkFeeAmount: 0
}

const quoted = { fiatAmount: '100', cryptoAmount: '0.0012' }

describe('getMoonpayBuyApiAmounts', () => {
  it('leaves out both amounts of a pending order', () => {
    const api = getMoonpayBuyApiAmounts(asMoonpayTransaction(pendingReply))

    expect(api).toEqual({ fiatAmount: undefined, cryptoAmount: undefined })
    expect(isMoonpayBuyMismatch(quoted, api)).toBe(false)
  })

  it('leaves out the fiat total while any fee is unsettled', () => {
    const api = getMoonpayBuyApiAmounts(
      asMoonpayTransaction({ ...completedReply, networkFeeAmount: null })
    )

    expect(api).toEqual({ fiatAmount: undefined, cryptoAmount: '0.0012' })
    expect(isMoonpayBuyMismatch(quoted, api)).toBe(false)
  })

  it('totals the base amount and every fee of a settled order', () => {
    const api = getMoonpayBuyApiAmounts(asMoonpayTransaction(completedReply))

    expect(api).toEqual({ fiatAmount: '100', cryptoAmount: '0.0012' })
    expect(isMoonpayBuyMismatch(quoted, api)).toBe(false)
  })
})

describe('isMoonpayBuyMismatch', () => {
  it('flags a settled amount that differs from the quote', () => {
    expect(
      isMoonpayBuyMismatch(quoted, {
        fiatAmount: '100',
        cryptoAmount: '0.0011'
      })
    ).toBe(true)
    expect(
      isMoonpayBuyMismatch(quoted, {
        fiatAmount: '101',
        cryptoAmount: undefined
      })
    ).toBe(true)
  })
})
