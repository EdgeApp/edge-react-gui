import { lstrings } from '../locales/strings'

/**
 * Payment type display names, read at call time.
 *
 * A module-scope `Record` would freeze all twenty-eight strings to whatever
 * `lstrings` held when this module first evaluated, and `applyLocale`
 * mutates `lstrings` in place, so they would be correct only if the locale
 * boot had already run, which is an ordering dependency on a module nothing
 * here imports. Read lazily there is no order in which it can be wrong,
 * which is what `txActionLabels.ts` says about the same hazard.
 */
const paymentTypeDisplayNames = (): Record<string, string> => ({
  ach: lstrings.ach_bank_transfer,
  applepay: lstrings.apple_pay,
  bancomatpay: lstrings.bancomat_pay,
  bancontact: lstrings.bancontact,
  bank: lstrings.bank_transfer,
  belfius: lstrings.belfius,
  blik: lstrings.blik,
  cash: lstrings.in_person_cash_and_debit_card,
  cashapp: lstrings.cash_app_pay,
  colombiabank: lstrings.colombia_bank_transfer,
  credit: lstrings.credit_and_debit_card,
  debit: lstrings.debit_card,
  directtobank: lstrings.direct_to_bank,
  eps: lstrings.eps,
  fasterpayments: lstrings.faster_payments,
  googlepay: lstrings.google_pay,
  iach: lstrings.instant_ach_bank_transfer,
  ideal: lstrings.ideal,
  interac: lstrings.interac_e_transfer,
  iobank: lstrings.bank_transfer,
  klarna: lstrings.klarna,
  mbway: lstrings.mb_way,
  mexicobank: lstrings.mexico_bank_transfer,
  multibanco: lstrings.multibanco,
  neteller: lstrings.neteller,
  payid: lstrings.payid,
  paypal: lstrings.paypal,
  pix: lstrings.pix,
  pse: lstrings.pse_payment,
  revolut: lstrings.revolut,
  sepa: lstrings.sepa_bank_transfer,
  skrill: lstrings.skrill,
  spei: lstrings.spei_bank_transfer,
  swish: lstrings.swish,
  turkishbank: lstrings.turkish_bank_transfer,
  venmo: lstrings.venmo,
  vietqr: lstrings.vietqr,
  wire: lstrings.bank_wire_transfer
})

/**
 * Get the display name for a payment type
 * @param paymentType - The payment type identifier
 * @returns The human-readable display name
 */
export const getPaymentTypeDisplayName = (paymentType: string): string => {
  return paymentTypeDisplayNames()[paymentType] ?? paymentType
}

/**
 * Format multiple payment types into a display string
 * @param paymentTypes - Array of payment type identifiers
 * @returns Formatted string of payment type display names
 */
export const formatPaymentTypes = (paymentTypes: string[]): string => {
  if (paymentTypes.length === 0) return ''

  const displayNames = paymentTypes.map(type => getPaymentTypeDisplayName(type))

  if (displayNames.length === 1) return displayNames[0]
  if (displayNames.length === 2) return displayNames.join(' or ')

  // For 3+ items: "Item1, Item2, or Item3"
  const lastItem = displayNames.pop()
  return `${displayNames.join(', ')}, or ${lastItem}`
}
