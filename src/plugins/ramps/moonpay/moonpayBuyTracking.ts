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
      : (
          baseCurrencyAmount +
          feeAmount +
          networkFeeAmount +
          extraFeeAmount
        ).toString()
  return { fiatAmount, cryptoAmount: quoteCurrencyAmount?.toString() }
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
