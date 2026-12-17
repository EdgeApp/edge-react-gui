import { asArray, asMaybe, asObject, asOptional, asString } from 'cleaners'

export const asInitOptions = asObject({
  apiKey: asString,
  apiUrl: asOptional(asString, 'https://widget-api.paybis.com'),
  privateKeyB64: asString,
  widgetUrl: asOptional(asString, 'https://widget.paybis.com'),
  widgetTestnetUrl: asOptional(asString, 'https://widget.sandbox.paybis.com')
})

const asCurrencyAndCode = asObject({
  currencyCode: asString
})

const asPaymentMethodPair = asObject({
  from: asString,
  to: asArray(asCurrencyAndCode)
})

export const asPaymentMethodPairs = asObject({
  // Any ID: the methods Edge maps by display name, and the ones it quotes
  // only where the pairs list them, carry IDs that asPaymentMethodId does
  // not list
  name: asMaybe(asString),
  displayName: asMaybe(asString),
  pairs: asArray(asPaymentMethodPair)
})

/**
 * A buy method from Paybis's buy-pairs reply: its method ID (`name`), its
 * display name, and the crypto currencies it buys with each fiat.
 */
export type PaybisBuyMethod = ReturnType<typeof asPaymentMethodPairs>

const asSellPair = asObject({
  fromAssetId: asString,
  to: asArray(asString)
})

export const asSellPaymentMethodPairs = asObject({
  // Any ID, as for the buy pairs: the payouts Edge quotes only where the
  // pairs list them carry IDs that asPaymentMethodId does not list
  name: asMaybe(asString),
  pairs: asArray(asSellPair)
})

/**
 * A payout method from Paybis's sell-pairs reply: its method ID (`name`)
 * and, for each crypto currency it sells, the fiats it pays out in.
 */
export type PaybisSellMethod = ReturnType<typeof asSellPaymentMethodPairs>
