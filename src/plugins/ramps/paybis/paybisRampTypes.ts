import { asArray, asMaybe, asObject, asOptional, asString } from 'cleaners'

import { asPaymentMethodId } from './paybisPaymentMethods'

export const asInitOptions = asObject({
  apiKey: asString,
  apiUrl: asOptional(asString, 'https://widget-api.paybis.com'),
  privateKeyB64: asString,
  widgetUrl: asOptional(asString, 'https://widget.paybis.com'),
  widgetTestnetUrl: asOptional(asString, 'https://widget.sandbox.paybis.com')
})

const asCurrencyAndCode = asObject({
  currency: asString,
  currencyCode: asString
})

const asPaymentMethodPair = asObject({
  from: asString,
  to: asArray(asCurrencyAndCode)
})

export const asPaymentMethodPairs = asObject({
  name: asMaybe(asPaymentMethodId),
  pairs: asArray(asPaymentMethodPair)
})
