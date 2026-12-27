import AsyncStorage from '@react-native-async-storage/async-storage'
import { captureException, withScope } from '@sentry/react-native'
import type { EdgeTokenId } from 'edge-core-js'
import type {
  TrackingEventName as LoginTrackingEventName,
  TrackingValues as LoginTrackingValues
} from 'edge-login-ui-rn'
import PostHog from 'posthog-react-native'
import { getBuildNumber, getVersion } from 'react-native-device-info'
import { checkNotifications } from 'react-native-permissions'

import { getFirstOpenInfo } from '../actions/FirstOpenActions'
import { CONFIG } from '../config'
import { type ExperimentConfig, getExperimentConfig } from '../experimentConfig'
import { KEYS } from '../keys'
import type { ThunkAction } from '../types/reduxTypes'
import { addMetadataToContext } from './addMetadataToContext'
import type { CryptoAmount } from './CryptoAmount'
import { debugLog } from './logger'
import { fetchReferral } from './network'
import { AggregateErrorFix, normalizeError } from './normalizeError'
import { getSwapDollarValueProblem } from './swapConversionValues'
import type { SwapErrorCategory } from './swapErrorCategory'
import { makeErrorLog } from './translateError'
import { monthsBetween } from './utils'

export type TrackingEventName =
  | 'AAA_Failed'
  | 'AAA_Success'
  | 'Activate_Wallet_Cancel'
  | 'Activate_Wallet_Done'
  | 'Activate_Wallet_Select'
  | 'Activate_Wallet_Start'
  | 'Buy_Quote'
  | 'Buy_Quote_Next'
  | 'Buy_Success'
  | 'Buy_Tracking_Mismatch'
  | 'Create_Wallet_Failed'
  | 'Create_Wallet_From_Search_Failed'
  | 'Create_Wallet_From_Search_Success'
  | 'Create_Wallet_Success'
  | 'EdgeProvider_Conversion_Success'
  | 'Exchange_Shift_Failed'
  | 'Exchange_Shift_Quote'
  | 'Exchange_Shift_Start'
  | 'Exchange_Shift_Success'
  | 'Fio_Domain_Register'
  | 'Fio_Domain_Renew'
  | 'Fio_Handle_Register'
  | 'Fio_Handle_Bundled_Tx'
  | 'Load_Install_Reason_Match'
  | 'Load_Install_Reason_Fail'
  | 'Push_Notification_Opened'
  | 'Sell_Quote'
  | 'Sell_Payment_Redirect'
  | 'Sell_Quote_Next'
  | 'Sell_Success'
  | 'Signup_Welcome'
  | 'Welcome_Signin'
  | 'Signup_Wallets_Created_Failed'
  | 'Signup_Wallets_Created_Success'
  | 'Signup_Wallets_Selected_Next'
  | 'Signup_Complete'
  | 'Start_App'
  | 'Start_App_No_Accounts'
  | 'Start_App_With_Accounts'
  | 'Survey_Discover'
  | 'Survey_Discover2'
  | 'purchase'
  | 'Visa_Card_Launch'
  | LoginTrackingEventName
  /** @deprecated No longer used because it violates our privacy policy */
  | 'Buy_Quote_Change_Provider'
  /** @deprecated No longer used because it violates our privacy policy */
  | 'Sell_Quote_Change_Provider'
  /** @deprecated No longer used */
  | 'Earn_Spend_Launch'

export type OnLogEvent = (
  event: TrackingEventName,
  values?: TrackingValues
) => void

/**
 * Analytics: Known dollar amount revenue
 */
export interface DollarConversionValues {
  conversionType: 'dollar'
  dollarRevenue: number
}

/**
 * Analytics: Some unknown revenue based on a send (e.g. FIO handle/domain fees)
 * or swap
 */
export interface CryptoConversionValues {
  conversionType: 'crypto'
  cryptoAmount: CryptoAmount

  swapProviderId?: string
  orderId?: string
}

/**
 * Which swap flow placed an order: a wallet-to-wallet swap from the Exchange
 * scene or a swap to an address from the Send scene, each with or without
 * Stealth. A Stealth send that pays out the asset it spends is `stealthSend`,
 * the flow the transaction list titles Stealth Send. The reports server reads
 * it to report each mode on its own.
 */
export type SwapMode =
  | 'swap'
  | 'swapSend'
  | 'stealthSwap'
  | 'stealthSwapSend'
  | 'stealthSend'

/**
 * Analytics: Swap
 */
export interface SwapConversionValues {
  conversionType: 'swap'
  isBuiltInAsset: boolean

  destAmount: CryptoAmount
  sourceAmount: CryptoAmount

  swapProviderId?: string
  orderId?: string
  swapMode?: SwapMode
}

/**
 * Analytics: Sell to fiat
 */
export interface SellConversionValues {
  conversionType: 'sell'

  // The quoted fiat amounts resulting from this sale
  destFiatAmount: string
  destFiatCurrencyCode: string

  sourceAmount: CryptoAmount

  fiatProviderId: string // Fiat provider that provided the conversion
  orderId?: string // Unique order identifier provided by fiat provider
}

/**
 * Analytics: Buy from fiat
 */
export interface BuyConversionValues {
  conversionType: 'buy'

  // The quoted fiat amounts resulting from this sale
  sourceFiatAmount: string
  sourceFiatCurrencyCode: string

  destAmount: CryptoAmount

  fiatProviderId: string // Fiat provider that provided the conversion
  orderId?: string // Unique order identifier provided by fiat provider
}

/**
 * Culmination of defined tracking value types, including those defined in
 * LoginUi.
 */
export interface TrackingValues extends LoginTrackingValues {
  error?: unknown | string // Any error

  createdWalletCurrencyCode?: string
  numSelectedWallets?: number // Number of wallets to be created
  numAccounts?: number // Number of full accounts saved on the device
  surveyCategory2?: string // User's answer to a survey (first tier response)
  surveyResponse2?: string // User's answer to a survey
  appleAdsKeywordId?: string // Apple Search Ads attribution keyword ID
  campaignId?: string // Marketing push campaign identifier (notification opens)

  // Swap attempt details (Exchange_Shift_Start / Exchange_Shift_Failed)
  swapProviderId?: string // Swap plugin that provided the quote
  sourcePluginId?: string // Currency plugin of the wallet being swapped from
  sourceTokenId?: EdgeTokenId // Token being swapped from (null for the native asset)
  destPluginId?: string // Currency plugin of the wallet being swapped to
  destTokenId?: EdgeTokenId // Token being swapped to (null for the native asset)
  errorCategory?: SwapErrorCategory // Coarse bucket for a failed approval

  // Sell payment redirect link (Sell_Payment_Redirect)
  fiatProviderId?: string // Provider the link belongs to
  orderId?: string // Provider order the link points at
  orderStatus?: string // Provider's status for that order, or why the lookup failed

  // Conversion values
  conversionValues?:
    | DollarConversionValues
    | CryptoConversionValues
    | SellConversionValues
    | BuyConversionValues
    | SwapConversionValues

  // Diagnostic: Buy tracking verification fields
  _closureFiatAmount?: string
  _closureCryptoAmount?: string
  _apiFiatAmount?: string
  _apiCryptoAmount?: string
}

// Set up the global Posthog analytics instance at boot.
//
// Host lives in config.json (`POSTHOG_API_HOST`); the api key lives in
// keys.json as top-level `POSTHOG_API_KEY` (KEYS.POSTHOG_API_KEY). Either half
// missing skips PostHog entirely, a realistic misconfiguration after the split.
const posthogApiKey =
  typeof KEYS.POSTHOG_API_KEY === 'string' && KEYS.POSTHOG_API_KEY !== ''
    ? KEYS.POSTHOG_API_KEY
    : undefined
const posthogApiHost =
  typeof CONFIG.POSTHOG_API_HOST === 'string' && CONFIG.POSTHOG_API_HOST !== ''
    ? CONFIG.POSTHOG_API_HOST
    : undefined
if (posthogApiKey != null && posthogApiHost != null) {
  try {
    global.posthog = new PostHog(posthogApiKey, {
      host: posthogApiHost,
      // PostHog's own expo-file-system storage can't save here: Expo joins
      // its path by assigning URL.pathname, which React Native's URL ignores.
      customStorage: AsyncStorage,
      // Edge never calls `identify`, so PostHog's default, 'identified_only',
      // would stop every event from creating or updating its person:
      personProfiles: 'always',
      // On by default since 4.0. "Application Opened" carries the URL that
      // launched the app, which can be a payment or WalletConnect link:
      captureAppLifecycleEvents: false,
      disableSurveys: true
    })
  } catch (error: unknown) {
    console.error(error)
  }
}

/**
 * Track error to external reporting service (ie. Sentry).
 *
 * It will take an exception of `unknown` type and normalize it into an error
 * for reporting.
 *
 * All normalization rules should be isolated to `normalizeError` utility.
 */
export function trackError(
  error: unknown,
  nameTag?: string,
  metadata?: Record<string, any>
): { eventId: string } | { aggregateId: string } {
  const err = normalizeError(error)

  if (err instanceof AggregateErrorFix) {
    // Track each error individually using a common group tag:
    const aggregateId = Date.now().toString(16)
    withScope(scope => {
      scope.setTag('aggregate.id', aggregateId)
      err.errors.forEach(e => {
        trackError(e, nameTag, metadata)
      })
    })
    return { aggregateId }
  }

  const eventId = captureException(err, scope => {
    scope.setTag('event.name', nameTag)
    if (metadata != null) {
      const context: Record<string, unknown> = {}
      addMetadataToContext(context, metadata)
      scope.setContext('Metadata', context)
    }
    return scope
  })
  return { eventId }
}

/** The most of a server's error text a log or Sentry report keeps. */
const MAX_ERROR_TEXT_CHARS = 200

/**
 * The events that consume a link-scoped promo id. Reaching any of them means
 * the deep link or promo card that opened the flow has been credited, so the
 * id is retired.
 */
const CONVERSION_EVENTS: TrackingEventName[] = [
  'Buy_Success',
  'Sell_Success',
  'Exchange_Shift_Success'
]

/**
 * Send a raw event to all backends.
 */
export function logEvent(
  event: TrackingEventName,
  values: TrackingValues = {}
): ThunkAction<void> {
  return (dispatch, getState) => {
    // Attribute the event to the link promo held when it was dispatched. The
    // params below are built after several awaits, and leaving the flow's tab
    // releases the promo, so reading it later would drop the credit from a
    // conversion the user converted and then navigated away from.
    const { linkPromo } = getState()

    getExperimentConfig()
      .then(async (experimentConfig: ExperimentConfig) => {
        // Persistent & Unchanged params:
        const { isFirstOpen, deviceId, firstOpenEpoch, appleAdsAttribution } =
          await getFirstOpenInfo()

        const {
          error,
          createdWalletCurrencyCode,
          conversionValues,
          ...restValue
        } = values
        const params: any = {
          edgeVersion: getVersion(),
          buildNumber: getBuildNumber(),
          isFirstOpen,
          deviceId,
          firstOpenEpoch,
          appleAdsAttribution,
          ...restValue
        }

        // Populate referral params:
        const state = getState()
        const { exchangeRates, account, deviceReferral, core } = state
        const { accountReferral } = account
        params.refDeviceInstallerId = deviceReferral.installerId
        params.refDeviceCurrencyCodes = deviceReferral.currencyCodes
        // A deep link or promo card that opened this flow attributes its own
        // conversion, overriding the account's promo ids for this one entry.
        params.promoIds =
          linkPromo == null
            ? accountReferral.activePromotions
            : [linkPromo.promoId]

        const { creationDate, installerId, accountAppleAdsAttribution } =
          accountReferral
        params.refAccountDate =
          installerId == null || creationDate == null
            ? undefined
            : creationDate.toISOString().replace(/-\d\dT.*/, '')
        params.refAccountInstallerId = accountReferral.installerId
        params.refAccountCurrencyCodes = accountReferral.currencyCodes

        params.accountAppleAdsAttribution = accountAppleAdsAttribution

        // Get the account age in months:
        const { created: accountCreatedDate } = core.account
        params.accountAgeMonths =
          accountCreatedDate == null
            ? undefined
            : monthsBetween(accountCreatedDate, new Date())

        // Adjust params:
        if (createdWalletCurrencyCode != null)
          params.currency = createdWalletCurrencyCode
        if (error != null) params.error = makeErrorLog(error)

        // Conversion values:
        if (conversionValues != null) {
          const { conversionType } = conversionValues
          if (conversionType === 'dollar') {
            params.currency = 'USD'
            params.dollarRevenue = Math.abs(
              Number(conversionValues.dollarRevenue.toFixed(2))
            )
          } else if (conversionType === 'buy') {
            const {
              destAmount,
              sourceFiatAmount,
              sourceFiatCurrencyCode,
              orderId,
              fiatProviderId
            } = conversionValues

            params.destDollarValue = Math.abs(
              Number(destAmount.displayDollarValue(exchangeRates))
            )
            params.destCryptoAmount = Math.abs(
              Number(destAmount.exchangeAmount)
            )
            params.destCurrencyCode = destAmount.currencyCode
            params.dollarValue = params.destDollarValue

            params.sourceFiatValue = Math.abs(Number(sourceFiatAmount)).toFixed(
              2
            )
            params.sourceFiatCurrencyCode = sourceFiatCurrencyCode

            if (orderId != null) params.orderId = orderId
            if (fiatProviderId != null) params.fiatProviderId = fiatProviderId
          } else if (conversionType === 'sell') {
            const {
              sourceAmount,
              destFiatAmount,
              destFiatCurrencyCode,
              orderId,
              fiatProviderId
            } = conversionValues

            params.sourceDollarValue = Math.abs(
              Number(sourceAmount.displayDollarValue(exchangeRates))
            )
            params.sourceCryptoAmount = Math.abs(
              Number(sourceAmount.exchangeAmount)
            )
            params.sourceCurrencyCode = sourceAmount.currencyCode
            params.dollarValue = params.sourceDollarValue

            params.destFiatValue = Math.abs(Number(destFiatAmount)).toFixed(2)
            params.destFiatCurrencyCode = destFiatCurrencyCode

            if (orderId != null) params.orderId = orderId
            if (fiatProviderId != null) params.fiatProviderId = fiatProviderId
          } else if (conversionType === 'crypto') {
            const { cryptoAmount, swapProviderId, orderId } = conversionValues

            params.cryptoAmount = Math.abs(Number(cryptoAmount.exchangeAmount))
            params.currency = cryptoAmount.currencyCode

            params.dollarValue = Math.abs(
              Number(cryptoAmount.displayDollarValue(exchangeRates))
            )

            if (orderId != null) params.orderId = orderId
            if (swapProviderId != null) params.swapProviderId = swapProviderId
          } else if (conversionType === 'swap') {
            const {
              destAmount,
              sourceAmount,
              swapProviderId,
              orderId,
              swapMode,
              isBuiltInAsset
            } = conversionValues

            params.isBuiltInAsset = isBuiltInAsset

            params.sourceCryptoAmount = Math.abs(
              Number(sourceAmount.exchangeAmount)
            )
            params.sourceCurrencyCode = sourceAmount.currencyCode
            params.sourceDollarValue = Math.abs(
              Number(sourceAmount.displayDollarValue(exchangeRates))
            )

            params.destCryptoAmount = Math.abs(
              Number(destAmount.exchangeAmount)
            )
            params.destCurrencyCode = destAmount.currencyCode
            params.destDollarValue = Math.abs(
              Number(destAmount.displayDollarValue(exchangeRates))
            )

            // Reports and the referral server sum these as swap volume, so a
            // doubtful value is logged as $0 with the reason beside it. The
            // check reads the unrounded values, since a side under half a cent
            // rounds to the $0 that means "no rate":
            const dollarValueProblem = getSwapDollarValueProblem(
              Math.abs(sourceAmount.fiatValue(exchangeRates, 'iso:USD')),
              Math.abs(destAmount.fiatValue(exchangeRates, 'iso:USD')),
              isBuiltInAsset
            )
            if (dollarValueProblem != null) {
              params.dollarValueUnknown = dollarValueProblem
              params.sourceDollarValue = 0
              params.destDollarValue = 0
            }

            if (orderId != null) params.orderId = orderId
            if (swapProviderId != null) params.swapProviderId = swapProviderId
            if (swapMode != null) params.swapMode = swapMode
          }
        }

        // Add all 'sticky' remote config variant values:
        for (const key of Object.keys(experimentConfig))
          params[`svar_${key}`] =
            experimentConfig[key as keyof ExperimentConfig]

        // Notifications
        const notificationPermission = await checkNotifications()
        params.notificationStatus = notificationPermission.status
        debugLog('tracking', { event, params })

        Promise.all([
          logToPosthog(event, params),
          logToUtilServer(event, params)
        ]).catch((error: unknown) => {
          console.warn(error)
        })

        // The link promo attributes exactly one conversion. Retiring it here
        // keeps a later, unrelated buy or swap on the account's own promo ids.
        //
        // Re-read the slice instead of trusting the value captured at dispatch:
        // the event was built across several awaits, and a link that arrived
        // meanwhile owns the attribution now. Compare by identity, not by
        // `promoId`: every link stores a fresh `LinkPromo`, so a newer link
        // for the same campaign is a different entry and must keep its credit.
        if (linkPromo != null && CONVERSION_EVENTS.includes(event)) {
          if (getState().linkPromo === linkPromo) {
            dispatch({ type: 'LINK_PROMO/SET', data: { linkPromo: null } })
          }
        }
      })
      .catch((e: unknown) => {
        console.error(e)
      })
  }
}

/**
 * Send a raw event to Posthog
 */
async function logToPosthog(
  event: TrackingEventName,
  values: TrackingValues
): Promise<void> {
  if (global.posthog == null) return

  // PostHog only takes JSON values, and only ever sent the JSON form, which
  // leaves out undefined values:
  const properties: Parameters<PostHog['capture']>[1] = JSON.parse(
    JSON.stringify(values)
  )
  global.posthog.capture(event, properties)
}

/**
 * Send a tracking event to the util server.
 */
async function logToUtilServer(
  event: TrackingEventName,
  values: TrackingValues
): Promise<void> {
  const body = JSON.stringify({ ...values, event })

  try {
    const response = await fetchReferral(`api/v1/event`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body
    })
    if (!response.ok) {
      // An error page can be long, so only its start is logged:
      const text = (await response.text()).slice(0, MAX_ERROR_TEXT_CHARS)
      console.warn(
        `logToUtilServer:fetch ${event} ${text} body length: ${body.length}`
      )
      captureException(
        new Error(`logToUtilServer:fetch !ok ${event} ${text}`),
        { event_id: 'logToUtilServer', data: body }
      )
    }
  } catch (e: unknown) {
    console.warn(`logToUtilServer:fetch ${event}`)
    console.warn(e)
    captureException(e, { event_id: 'logToUtilServer', data: body })
  }
}
