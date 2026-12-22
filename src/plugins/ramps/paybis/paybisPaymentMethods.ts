import { asMaybe, asValue } from 'cleaners'

import type { FiatPaymentType } from '../../gui/fiatPluginTypes'
import type { PaybisBuyMethod, PaybisSellMethod } from './paybisRampTypes'

/**
 * Paybis method IDs of the buy methods mapped by display name, by payment
 * type, then fiat currency code, then crypto currency code. The records by
 * fiat and by crypto have no prototype, as codes from the reply key them.
 */
export type PaybisDisplayNameMethodIds = Partial<
  Record<FiatPaymentType, Record<string, Record<string, string>>>
>

interface DisplayNameMatch {
  paymentType: FiatPaymentType
  /** The display name is the type's own name, with nothing added. */
  isExact: boolean
}

export const asPaymentMethodId = asValue(
  'method-id-credit-card',
  'method-id-credit-card-out',
  'method-id-mass-pay-out',
  'method-id-mass-pay-credit-card-out',
  'method-id_bridgerpay_revolutpay',
  'method-id-trustly',
  'method-id_bridgerpay_directa24_pse',
  'method-id_bridgerpay_directa24_colombia_payout',
  'method-id_bridgerpay_directa24_spei',
  'method-id_bridgerpay_directa24_mexico_payout',
  'method-id_bridgerpay_directa24_pix',
  'method-id_bridgerpay_directa24_pix_payout'
)

export type PaymentMethodId = ReturnType<typeof asPaymentMethodId>

export const PAYMENT_METHOD_MAP: Record<PaymentMethodId, FiatPaymentType> = {
  'method-id-trustly': 'ach',
  'method-id-credit-card': 'credit',
  'method-id-credit-card-out': 'credit',
  'method-id-mass-pay-out': 'credit', // Legacy US card payout slug (now retired by Paybis)
  'method-id-mass-pay-credit-card-out': 'credit', // Current US card payout slug
  'method-id_bridgerpay_revolutpay': 'revolut',
  'method-id_bridgerpay_directa24_pse': 'pse',
  'method-id_bridgerpay_directa24_colombia_payout': 'colombiabank',
  'method-id_bridgerpay_directa24_spei': 'spei',
  'method-id_bridgerpay_directa24_mexico_payout': 'mexicobank',
  'method-id_bridgerpay_directa24_pix': 'pix',
  'method-id_bridgerpay_directa24_pix_payout': 'pix'
}

/**
 * Paybis's own method IDs for the buy payment types Edge quotes under them
 * only where the buy-pairs reply lists the ID for the request's fiat and
 * crypto. Elsewhere Apple Pay and Google Pay quote under the card's ID,
 * and the other types send no quote request.
 */
export const PAYBIS_LISTED_BUY_METHOD_IDS: Partial<
  Record<FiatPaymentType, string>
> = {
  applepay: 'method-id-apple-pay-credit-card',
  googlepay: 'method-id-google-pay-credit-card',
  neteller: 'method-id_bridgerpay_neteller',
  paypal: 'method-id_bridgerpay_paypal',
  sepa: 'method-id-manual-bank-transfer', // SEPA Bank Transfer
  skrill: 'method-id_apm_bridgerpay_skrill',
  wire: 'method-id-swift-bank-transfer' // SWIFT Bank Transfer
}

/**
 * Paybis's method IDs for the payout payment types Edge quotes under them
 * only where the sell-pairs reply lists the ID for the request's crypto
 * and fiat. Elsewhere these types send no quote request.
 */
export const PAYBIS_LISTED_SELL_METHOD_IDS: Partial<
  Record<FiatPaymentType, string>
> = {
  neteller: 'method-id_bridgerpay_sell_neteller',
  sepa: 'method-id-bank-transfer-out', // SEPA Bank Transfer
  skrill: 'method-id_bridgerpay_sell_skrill',
  wire: 'method-id-swift-bank-transfer-out' // SWIFT Bank Transfer
}

/**
 * Payment types Paybis documents by display name only, with no method ID.
 * A buy method whose ID is not a known one maps to the type its display name
 * starts with, once lowercased and stripped to letters and digits. No type
 * may be a prefix of another: the match takes the first type a name starts
 * with, and in this alphabetical list a prefix comes before the types that
 * extend it, so a `bancomat` type would take "Bancomat Pay".
 */
export const PAYBIS_DISPLAY_NAME_TYPES: FiatPaymentType[] = [
  'bancomatpay',
  'bancontact',
  'belfius',
  'blik',
  'eps',
  'ideal',
  'klarna',
  'mbway',
  'multibanco',
  'swish'
]

/**
 * Prefixes, normalized as above, of display names that start with a type's
 * name but name another product. They match as the types do, at the start:
 * a display name that starts with one maps to no type, so neither
 * "iDEAL in3" (in3's pay-in-three credit) nor "iDEAL in3 (EUR)" is iDEAL.
 */
const OTHER_PRODUCT_NAMES = ['idealin3']

/**
 * Files the method ID of every buy method mapped by display name under its
 * payment type, each fiat it pays with and each crypto it buys with that
 * fiat. A method without an ID is left out, since Edge quotes and orders by
 * method ID, and so is a method with a known ID, which Edge offers under
 * that ID. Where two methods share a type, a fiat and a crypto, the one
 * whose display name is the type's own name wins ("iDEAL" over
 * "iDEAL | Wero"), and otherwise the first listed.
 */
export const getPaybisDisplayNameMethodIds = (
  methods: PaybisBuyMethod[]
): PaybisDisplayNameMethodIds => {
  const matches: Array<
    DisplayNameMatch & { methodId: string; pairs: PaybisBuyMethod['pairs'] }
  > = []
  for (const { name, displayName, pairs } of methods) {
    if (name == null || asMaybe(asPaymentMethodId)(name) != null) continue
    const match = matchDisplayName(displayName)
    if (match == null) continue
    matches.push({ ...match, methodId: name, pairs })
  }
  // Exact names first, each group in listed order (the sort is stable):
  matches.sort((a, b) => Number(b.isExact) - Number(a.isExact))

  const methodIds: PaybisDisplayNameMethodIds = {}
  for (const { paymentType, methodId, pairs } of matches) {
    for (const { from, to } of pairs) {
      const typeMethodIds = (methodIds[paymentType] ??=
        makeNullPrototypeRecord())
      const fiatMethodIds = (typeMethodIds[from] ??= makeNullPrototypeRecord())
      for (const { currencyCode } of to) {
        fiatMethodIds[currencyCode] ??= methodId
      }
    }
  }
  return methodIds
}

/**
 * The method ID a buy of the crypto with the fiat quotes under, for a
 * payment type in PAYBIS_LISTED_BUY_METHOD_IDS, when the buy pairs list
 * that type's method for both. Undefined for any other type, fiat or crypto.
 */
export const getPaybisListedBuyMethodId = (
  methods: PaybisBuyMethod[],
  paymentType: FiatPaymentType,
  fiat: string,
  crypto: string
): string | undefined => {
  const methodId = PAYBIS_LISTED_BUY_METHOD_IDS[paymentType]
  if (methodId == null) return undefined
  const isListed = methods.some(
    method => method.name === methodId && hasPaybisBuyPair(method, fiat, crypto)
  )
  return isListed ? methodId : undefined
}

/**
 * The method ID a sell of the crypto for the fiat quotes under, for a
 * payment type in PAYBIS_LISTED_SELL_METHOD_IDS, when the sell pairs list
 * that type's payout for both. Undefined for any other type, fiat or crypto.
 */
export const getPaybisListedSellMethodId = (
  methods: PaybisSellMethod[],
  paymentType: FiatPaymentType,
  fiat: string,
  crypto: string
): string | undefined => {
  const methodId = PAYBIS_LISTED_SELL_METHOD_IDS[paymentType]
  if (methodId == null) return undefined
  const isListed = methods.some(
    method =>
      method.name === methodId && hasPaybisSellPair(method, fiat, crypto)
  )
  return isListed ? methodId : undefined
}

/**
 * The payment type a payout method of the sell-pairs reply pays out to: the
 * type of a known method ID, or the type whose listed payout it is.
 * Undefined for a method with any other ID, or with none.
 */
export const getPaybisSellPaymentType = (
  methodId: string | undefined
): FiatPaymentType | undefined => {
  const knownId = asMaybe(asPaymentMethodId)(methodId)
  if (knownId != null) return PAYMENT_METHOD_MAP[knownId]
  if (methodId == null) return undefined
  const listedTypes = Object.keys(
    PAYBIS_LISTED_SELL_METHOD_IDS
  ) as FiatPaymentType[]
  return listedTypes.find(
    paymentType => PAYBIS_LISTED_SELL_METHOD_IDS[paymentType] === methodId
  )
}

/**
 * Whether the buy method has a pair that buys the crypto with the fiat.
 */
export const hasPaybisBuyPair = (
  method: PaybisBuyMethod,
  fiat: string,
  crypto: string
): boolean =>
  method.pairs.some(
    ({ from, to }) =>
      from === fiat && to.some(({ currencyCode }) => currencyCode === crypto)
  )

/**
 * Whether the payout method has a pair that pays out the fiat for the
 * crypto.
 */
export const hasPaybisSellPair = (
  method: PaybisSellMethod,
  fiat: string,
  crypto: string
): boolean =>
  method.pairs.some(
    ({ fromAssetId, to }) => fromAssetId === crypto && to.includes(fiat)
  )

/**
 * An empty record with no prototype, for keys a reply gives: "__proto__",
 * "constructor" and the other names Object.prototype holds are then keys
 * like any other, so a write to one cannot reach Object.prototype or Object.
 */
const makeNullPrototypeRecord = <T>(): Record<string, T> => Object.create(null)

const matchDisplayName = (
  displayName: string | undefined
): DisplayNameMatch | undefined => {
  if (displayName == null) return undefined
  const normalized = displayName.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (OTHER_PRODUCT_NAMES.some(name => normalized.startsWith(name))) {
    return undefined
  }
  const paymentType = PAYBIS_DISPLAY_NAME_TYPES.find(type =>
    normalized.startsWith(type)
  )
  if (paymentType == null) return undefined
  return { paymentType, isExact: normalized === paymentType }
}
