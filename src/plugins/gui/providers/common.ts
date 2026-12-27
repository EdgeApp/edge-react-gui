import { asObject, asString } from 'cleaners'

import type { EdgeAsset } from '../../../types/types'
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

/**
 * Build a payment redirect URL that names the provider and the asset being
 * sold: `<RETURN_URL_PAYMENT><providerId>/<pluginId>[_<tokenId>]/`. A provider
 * that persists the redirect and resurfaces it outside the app (an email or
 * order-history "Send with Edge" button) then hands the deep-link handler the
 * order's network, which a bare ticker in the query cannot identify. The asset
 * segment uses the same `<pluginId>[_<tokenId>]` spec as the other deep links.
 * The result still starts with `RETURN_URL_PAYMENT`, so `isReturnUrl` matches
 * it inside the provider WebView.
 */
export const makePaymentReturnUrl = (
  providerId: string,
  asset: EdgeAsset
): string => {
  const { pluginId, tokenId } = asset
  const assetSpec =
    tokenId == null ? pluginId : `${pluginId}_${encodeURIComponent(tokenId)}`
  return `${RETURN_URL_PAYMENT}${encodeURIComponent(providerId)}/${assetSpec}/`
}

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
 * Wraps an action so that a call made while another is still running, such as
 * a second tap on its button, does nothing.
 */
export const ignoreWhileRunning = <Args extends unknown[]>(
  action: (...args: Args) => Promise<void>
): ((...args: Args) => Promise<void>) => {
  let running = false
  return async (...args) => {
    if (running) return
    running = true
    try {
      await action(...args)
    } finally {
      running = false
    }
  }
}

export interface FailureTracker {
  fail: (error: unknown) => void
  /** Call when the task works, and when it stops. */
  finish: () => void
}

/**
 * Follows the failures of a repeating task. For each run of failures, the log
 * gets each cause once, and the number of failures when the run ends. The
 * customer sees each cause once, after `showAfter` failures in a row.
 */
export const makeFailureTracker = (params: {
  /** What failed, for the log. */
  name: string
  show: (error: unknown) => void | Promise<void>
  showAfter?: number
  /** Failures that are logged, but neither shown nor counted for showing. */
  isQuiet?: (error: unknown) => boolean
  /** Describes an error for the log. */
  describe?: (error: unknown) => string
}): FailureTracker => {
  const {
    describe = String,
    isQuiet = () => false,
    name,
    show,
    showAfter = 1
  } = params
  const logged = new Set<string>()
  const shown = new Set<string>()
  let failures = 0
  let loudFailures = 0

  const showCause = async (error: unknown): Promise<void> => {
    await show(error)
  }

  return {
    fail(error) {
      ++failures
      const cause = String(error)
      if (!logged.has(cause)) {
        logged.add(cause)
        console.warn(`${name} failed: ${describe(error)}`)
      }
      if (isQuiet(error)) return
      ++loudFailures
      if (loudFailures < showAfter || shown.has(cause)) return
      shown.add(cause)
      showCause(error).catch((showFailure: unknown) => {
        console.warn(`${name} failure not shown: ${String(showFailure)}`)
      })
    },
    finish() {
      if (failures > 0) {
        console.log(`${name} ended after ${failures} failures in a row`)
      }
      failures = 0
      loudFailures = 0
      logged.clear()
    }
  }
}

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
