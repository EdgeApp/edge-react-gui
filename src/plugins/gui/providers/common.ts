import { asObject, asString } from 'cleaners'
import type { EdgeCurrencyWallet, EdgeTokenId } from 'edge-core-js'

import { trackError } from '../../../util/tracking'
import type { FiatPluginRegionCode } from '../fiatPluginTypes'
import {
  FiatProviderError,
  type FiatProviderExactRegions,
  type FiatProviderSupportedRegions
} from '../fiatProviderTypes'

// Ramp redirect base hosts. Derive both the outbound `RETURN_URL_*` constants
// and the inbound `isReturnUrl` matcher from these two so a host migration is a
// single edit that can never leave the hand-off and match sides out of sync.
// `deep.edge.app` is claimed as a universal link on iOS and Android (the apex
// `edge.app` is NOT), matching the buy redirects. The legacy apex host lingers
// only on orders created before the switch.
const CLAIMED_REDIRECT_HOST = 'https://deep.edge.app/redirect/'
const LEGACY_REDIRECT_HOST = 'https://edge.app/redirect/'

// These URLs are handed to the ramp providers as sell redirect / callback URLs
// and can be reflected back to the user outside the app (provider email or
// order-history "complete payment" button), so they must live on the claimed
// host: an external click opens the app and the deep-link parser routes it
// (PAYMENT to the pre-filled Send scene; the terminal states to a harmless
// no-op). We always hand providers the claimed-host URL going forward.
export const RETURN_URL_SUCCESS = `${CLAIMED_REDIRECT_HOST}success/`
export const RETURN_URL_FAIL = `${CLAIMED_REDIRECT_HOST}fail/`
export const RETURN_URL_CANCEL = `${CLAIMED_REDIRECT_HOST}cancel/`
export const RETURN_URL_PAYMENT = `${CLAIMED_REDIRECT_HOST}payment/`

// Match a ramp redirect URL as it appears inside the provider WebView. Orders
// created before the host switch still carry the legacy apex `edge.app` host —
// MoonPay persists the payment redirect server-side and can resurface it days
// later — so the in-WebView interceptors match BOTH the claimed and legacy hosts
// to keep catching a legacy order resumed after an app update. Use this in place
// of a raw `startsWith`/`===` against a single constant.
const RETURN_URL_REDIRECT_HOSTS = [CLAIMED_REDIRECT_HOST, LEGACY_REDIRECT_HOST]
export const isReturnUrl = (
  uri: string,
  kind: 'payment' | 'success' | 'fail' | 'cancel'
): boolean =>
  RETURN_URL_REDIRECT_HOSTS.some(host => uri.startsWith(`${host}${kind}/`))

export const NOT_SUCCESS_TOAST_HIDE_MS = 5000

/**
 * @param providerId Unique providerId to filter.
 * @param regionCode FiatPluginRegionCode object with country & state/province
 * @param supportedRegions FiatProviderSupportedRegions object
 * @returns void if supported, throws otherwise
 */
export const validateRegion = (
  providerId: string,
  regionCode: FiatPluginRegionCode,
  supportedRegions: FiatProviderSupportedRegions
): void => {
  const { countryCode, stateProvinceCode } = regionCode
  const countryInfo = supportedRegions[countryCode]
  if (countryInfo == null) return

  const { forStateProvinces, notStateProvinces } = countryInfo

  if (stateProvinceCode != null) {
    if (notStateProvinces?.includes(stateProvinceCode) === true) {
      throw new FiatProviderError({ providerId, errorType: 'regionRestricted' })
    }
    if (forStateProvinces?.includes(stateProvinceCode) === false) {
      throw new FiatProviderError({ providerId, errorType: 'regionRestricted' })
    }
  }
}

/**
 * Validates if the provided region code is supported by the given provider.
 *
 * @param providerId - The unique identifier of the provider.
 * @param regionCode - The region code to validate, containing the country and state/province codes.
 * @param supportedRegions - The object containing the supported regions for the provider.
 * @throws {FiatProviderError} - If the region is not supported, with an error type of 'regionRestricted'.
 */
export const validateExactRegion = (
  providerId: string,
  regionCode: FiatPluginRegionCode,
  supportedRegions: FiatProviderExactRegions
): void => {
  const { countryCode, stateProvinceCode } = regionCode
  const countryInfo = supportedRegions[countryCode]
  if (countryInfo == null || countryInfo === false) {
    throw new FiatProviderError({ providerId, errorType: 'regionRestricted' })
  }

  if (countryInfo === true) {
    return
  }

  const { forStateProvinces, notStateProvinces } = countryInfo

  if (stateProvinceCode != null) {
    if (notStateProvinces?.includes(stateProvinceCode) === true) {
      throw new FiatProviderError({ providerId, errorType: 'regionRestricted' })
    }
    if (forStateProvinces?.includes(stateProvinceCode) === false) {
      throw new FiatProviderError({ providerId, errorType: 'regionRestricted' })
    }
  }
}

/**
 * Adds an exact region to the list of allowed country codes for a Fiat provider.
 *
 * @param allowedCountryCodes - The object containing the allowed country codes and state/province codes.
 * @param countryCode - The country code to add.
 * @param stateProvinceCode - The optional state/province code to add.
 * @returns void
 */
export const addExactRegion = (
  allowedCountryCodes: FiatProviderExactRegions,
  countryCode: string,
  stateProvinceCode?: string
): void => {
  if (stateProvinceCode == null) {
    allowedCountryCodes[countryCode] = true
  } else {
    const oldCountry = allowedCountryCodes[countryCode]
    let newCountry: FiatProviderExactRegions['cc'] = {}
    if (typeof oldCountry === 'object') newCountry = { ...oldCountry }
    if (newCountry.forStateProvinces == null) {
      newCountry.forStateProvinces = [stateProvinceCode]
    } else {
      if (!newCountry.forStateProvinces.includes(stateProvinceCode)) {
        newCountry.forStateProvinces.push(stateProvinceCode)
      }
    }
    allowedCountryCodes[countryCode] = newCountry
  }
}

/**
 * Returns the wallet's `publicAddress` entry, or its first address when the
 * wallet has no entry of that type.
 */
export const getPublicAddress = async (
  wallet: EdgeCurrencyWallet,
  tokenId: EdgeTokenId
): Promise<string> => {
  const addresses = await wallet.getAddresses({ tokenId })
  const address =
    addresses.find(address => address.addressType === 'publicAddress') ??
    addresses[0]
  if (address == null) throw new Error('No addresses available')
  return address.publicAddress
}

/**
 * Reports a failure in the steps after a sell's payment is sent. The seller has
 * nothing left to do, so this logs and tracks the error without an alert.
 */
export const reportSentSellError = (
  providerId: string,
  step: string,
  error: unknown
): void => {
  console.warn(`Failed to ${step} the ${providerId} sell:`, error)
  trackError(error, 'reportSentSellError', { providerId, step })
}

/**
 * Saves the details of a sell whose payment is already sent. A failure is
 * reported instead of thrown, so the caller never treats a paid order as
 * unpaid.
 */
export const saveSentTxAction = async (
  providerId: string,
  save: () => Promise<void>
): Promise<void> => {
  try {
    await save()
  } catch (error: unknown) {
    reportSentSellError(providerId, 'save the details of', error)
  }
}

export interface ErrorFilter {
  /** Tells whether an error is the first with its message since a success. */
  isNewError: (error: unknown) => boolean

  /** Logs how many errors stayed hidden, and lets each one show again. */
  handleSuccess: () => void
}

/**
 * Lets a poll that keeps failing report each cause once per outage.
 */
export const makeErrorFilter = (label: string): ErrorFilter => {
  const messages = new Set<string>()
  let hiddenCount = 0
  return {
    isNewError(error) {
      const message = String(error)
      if (messages.has(message)) {
        ++hiddenCount
        return false
      }
      messages.add(message)
      return true
    },
    handleSuccess() {
      if (hiddenCount > 0) {
        console.warn(`${label} recovered after ${hiddenCount} repeated errors`)
      }
      messages.clear()
      hiddenCount = 0
    }
  }
}

const shownWarnings = new Set<string>()

/** Logs a warning the first time it comes up. */
export const warnOnce = (message: string): void => {
  if (shownWarnings.has(message)) return
  shownWarnings.add(message)
  console.warn(message)
}

export const asStandardApiKeys = asObject({
  apiKey: asString
})

const DAILY_INTERVAL_MS = 1000 * 60 * 60 * 24 // 1 day
/**
 * Checks if a daily check is due based on the last check time.
 *
 * @param lastCheck - The timestamp of the last check, in milliseconds since the Unix epoch.
 * @returns `true` if the daily check interval has elapsed since the last check, `false` otherwise.
 */
export const isDailyCheckDue = (lastCheck: number): boolean => {
  const now = Date.now()
  const last = new Date(lastCheck).getTime()
  return now - last > DAILY_INTERVAL_MS
}

/**
 * Checks if a interval has passed based on the last check time. If the check
 * is due, the last check time is updated to the current time.
 *
 * @param interval the interval in milliseconds
 * @returns a "check-due" function which will return `true` if the check interval
 * has elapsed since the last check, `false` otherwise. Also allows for an override
 * to reset the last check time.
 */
export const makeCheckDue = (interval: number) => {
  let last: number = 0
  /**
   * Checks if a interval has passed based on the last check time. If the check
   * is due, the last check time is updated to the current time.
   * Also allows for an override to reset the last check time.
   */
  return function checkDue(override?: boolean): boolean {
    if (override != null) {
      last = override ? last : 0
      return override
    }
    const now = Date.now()
    if (now - last > interval) {
      last = now
      return true
    }
    return false
  }
}
