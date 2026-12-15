import {
  asFiatPaymentType,
  type FiatPaymentType
} from '../../plugins/gui/fiatPluginTypes'

/**
 * Every payment type, as a record so that `tsc` fails when
 * `asFiatPaymentType` gains a type this list lacks.
 */
const allFiatPaymentTypes: Record<FiatPaymentType, true> = {
  ach: true,
  applepay: true,
  bancomatpay: true,
  bancontact: true,
  belfius: true,
  blik: true,
  cash: true,
  cashapp: true,
  colombiabank: true,
  credit: true,
  directtobank: true,
  eps: true,
  fasterpayments: true,
  googlepay: true,
  iach: true,
  ideal: true,
  interac: true,
  iobank: true,
  klarna: true,
  mbway: true,
  mexicobank: true,
  multibanco: true,
  neteller: true,
  payid: true,
  paypal: true,
  pix: true,
  pse: true,
  revolut: true,
  sepa: true,
  skrill: true,
  spei: true,
  swish: true,
  turkishbank: true,
  venmo: true,
  vietqr: true,
  wire: true
}

export const fakeFiatPaymentTypes: FiatPaymentType[] = Object.keys(
  allFiatPaymentTypes
).map(paymentType => asFiatPaymentType(paymentType))
