import { add } from 'biggystring'

import type { MoonpayTransaction } from './moonpayRampTypes'

/** A buy's fiat total and crypto amount, as decimal strings. */
export interface MoonpayBuyAmounts {
  fiatAmount: string
  cryptoAmount: string
}

/**
 * The amounts MoonPay reports for a buy order. A pending order can carry
 * null fees and a null crypto amount. A total that leaves out a fee would
 * understate what the user paid, so the fiat side stays undefined until
 * every fee is known.
 */
export const getMoonpayBuyApiAmounts = (
  moonpayTx: MoonpayTransaction
): Partial<MoonpayBuyAmounts> => {
  const {
    baseCurrencyAmount,
    extraFeeAmount,
    feeAmount,
    networkFeeAmount,
    quoteCurrencyAmount
  } = moonpayTx
  const fiatAmount =
    feeAmount == null || networkFeeAmount == null || extraFeeAmount == null
      ? undefined
      : [feeAmount, networkFeeAmount, extraFeeAmount].reduce<string>(
          (total, fee) => add(total, fee.toString()),
          baseCurrencyAmount.toString()
        )
  return { fiatAmount, cryptoAmount: quoteCurrencyAmount?.toString() }
}

/** Why a buy order cannot be logged as a purchase. */
export interface MoonpayBuyProblem {
  reason: string
  /** True when MoonPay says the order itself failed. */
  failed: boolean
}

/** Statuses of a buy order MoonPay is still working on. */
const OPEN_BUY_STATUSES = ['waitingPayment', 'waitingAuthorization', 'pending']

/**
 * Why a buy order cannot be logged as a purchase, or undefined when it can.
 * Only an open order may leave out its crypto amount.
 */
export const getMoonpayBuyProblem = (
  moonpayTx: MoonpayTransaction
): MoonpayBuyProblem | undefined => {
  const { quoteCurrencyAmount, status } = moonpayTx
  if (status === 'failed') {
    return { reason: 'Moonpay order failed', failed: true }
  }
  if (quoteCurrencyAmount == null && !OPEN_BUY_STATUSES.includes(status)) {
    return {
      reason: `Moonpay order has no crypto amount in status ${status}`,
      failed: false
    }
  }
}

/**
 * True when an amount MoonPay reports differs from the quoted one. An
 * amount MoonPay has not settled yet is not a mismatch.
 */
export const isMoonpayBuyMismatch = (
  quoted: MoonpayBuyAmounts,
  api: Partial<MoonpayBuyAmounts>
): boolean =>
  (api.fiatAmount != null && api.fiatAmount !== quoted.fiatAmount) ||
  (api.cryptoAmount != null && api.cryptoAmount !== quoted.cryptoAmount)
