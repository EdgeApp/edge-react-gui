import {
  asArray,
  asEither,
  asMaybe,
  asNull,
  asNumber,
  asObject,
  asOptional,
  asString
} from 'cleaners'

import { attestedJsonHeaders } from '../../../../util/attestation'
import { fetchInfo } from '../../../../util/network'

export interface BtcDirectQuoteParams {
  currencyPair: string
  paymentMethod: string
  fiatAmount: number
}

export interface BtcDirectCheckoutParams {
  baseCurrency: string
  quoteCurrency: string
  paymentMethod: string
  quoteCurrencyAmount: number
  walletAddress: string
  returnUrl: string
  partnerOrderIdentifier: string
}

export interface BtcDirectApi {
  fetchCurrencyPairs: () => Promise<BtcDirectCurrencyPair[]>
  fetchPaymentMethods: () => Promise<BtcDirectPaymentMethods>
  fetchQuote: (params: BtcDirectQuoteParams) => Promise<BtcDirectQuote>
  createCheckout: (
    params: BtcDirectCheckoutParams
  ) => Promise<BtcDirectCheckout>
}

// The info server answers within 8 seconds. A shorter timeout would send the
// same checkout to the second info server as well:
const FETCH_TIMEOUT_MS = 10 * 1000

// -----------------------------------------------------------------------------
// Cleaners
// -----------------------------------------------------------------------------

const asBtcDirectLimit = asObject({
  amount: asNumber,
  currencyCode: asString
})

export type BtcDirectCurrencyPair = ReturnType<typeof asBtcDirectCurrencyPair>
export const asBtcDirectCurrencyPair = asObject({
  currencyPair: asString,
  baseCurrency: asObject({
    code: asString,
    caip19: asOptional(asEither(asString, asNull))
  }),
  quoteCurrency: asObject({
    code: asString
  }),
  buy: asObject({
    status: asString,
    min: asOptional(asBtcDirectLimit),
    max: asOptional(asBtcDirectLimit)
  })
})

// Skip pairs we cannot parse instead of failing the whole list:
const asBtcDirectCurrencyPairs = asArray(asMaybe(asBtcDirectCurrencyPair))

export type BtcDirectPaymentMethod = ReturnType<typeof asBtcDirectPaymentMethod>
const asBtcDirectPaymentMethod = asObject({
  code: asString,
  limit: asOptional(asNumber)
})

export type BtcDirectPaymentMethods = ReturnType<
  typeof asBtcDirectPaymentMethods
>
const asBtcDirectPaymentMethods = asObject({
  paymentMethods: asArray(asBtcDirectPaymentMethod),
  /** Lowercase country code -> payment method codes */
  countries: asObject(asArray(asString))
})

export type BtcDirectQuote = ReturnType<typeof asBtcDirectQuote>
const asBtcDirectQuote = asObject({
  fiatAmount: asNumber,
  cryptoAmount: asNumber,
  expiryDate: asOptional(asString)
})

export type BtcDirectCheckout = ReturnType<typeof asBtcDirectCheckout>
const asBtcDirectCheckout = asObject({
  checkoutUrl: asString
})

// -----------------------------------------------------------------------------
// API
// -----------------------------------------------------------------------------

/**
 * Caches a pending request, so parallel calls share one fetch.
 * A failed request is forgotten, so the next call retries.
 */
export function makeCachedPromise<T>(
  fetcher: () => Promise<T>,
  ttlMs: number
): { get: () => Promise<T> } {
  let cached: Promise<T> | undefined
  let timestamp = 0

  return {
    async get() {
      if (cached != null && Date.now() - timestamp < ttlMs) {
        return await cached
      }
      const pending = fetcher()
      cached = pending
      timestamp = Date.now()
      pending.catch(() => {
        if (cached === pending) cached = undefined
      })
      return await pending
    }
  }
}

/**
 * Talks to BTC Direct through the info server, which holds the partner
 * credentials and allows only these four calls, and only from an attested app.
 */
export function makeBtcDirectApi(): BtcDirectApi {
  async function fetchProxy(path: string, body?: object): Promise<unknown> {
    const headers = {
      Accept: 'application/json',
      ...(await attestedJsonHeaders())
    }
    const response = await fetchInfo(
      `v1/btcdirect/${path}`,
      body == null
        ? { headers }
        : { method: 'POST', headers, body: JSON.stringify(body) },
      FETCH_TIMEOUT_MS
    )
    if (!response.ok) {
      const text = await response.text()
      throw new Error(
        `Failed to fetch BTC Direct ${path}: ${response.status} - ${text}`
      )
    }
    return await response.json()
  }

  return {
    async fetchCurrencyPairs() {
      const data = await fetchProxy('api/v1/system/currency-pairs')
      const pairs: BtcDirectCurrencyPair[] = []
      for (const pair of asBtcDirectCurrencyPairs(data)) {
        if (pair != null) pairs.push(pair)
      }
      return pairs
    },

    async fetchPaymentMethods() {
      const data = await fetchProxy('api/v1/buy/payment-methods/preferred')
      return asBtcDirectPaymentMethods(data)
    },

    async fetchQuote(params) {
      const data = await fetchProxy('api/v1/buy/quote', params)
      return asBtcDirectQuote(data)
    },

    async createCheckout(params) {
      const data = await fetchProxy('api/v2/buy/checkout', params)
      return asBtcDirectCheckout(data)
    }
  }
}
