import type { EdgeAccount } from 'edge-core-js'
import * as React from 'react'
import { Linking, Platform } from 'react-native'
import InAppReview from 'react-native-in-app-review'
import * as StoreReview from 'react-native-store-review'
import { sprintf } from 'sprintf-js'

import { ButtonsModal } from '../components/modals/ButtonsModal'
import { Airship, showDevError } from '../components/services/AirshipInstance'
import { lstrings } from '../locales/strings'
import { config } from '../theme/appConfig'
import type { ThunkAction } from '../types/reduxTypes'
import type { ReviewTriggerData } from '../types/types'
import {
  getLocalAccountSettings,
  updateLocalAccountSettings
} from './LocalSettingsActions'

// Legacy file for backward compatibility
export const SWAP_COUNT_DATA_FILE = 'swapCountData.json' // Legacy file for backward compatibility

// Trigger thresholds
export const SWAP_COUNT_THRESHOLD = 3
export const DEPOSIT_AMOUNT_THRESHOLD = 500 // $500 USD
export const TRANSACTION_COUNT_THRESHOLD = 10
export const FIAT_PURCHASE_COUNT_THRESHOLD = 6
export const ACCOUNT_UPGRADE_DAYS_THRESHOLD = 3

// ReviewTriggerData interface is now defined in types.ts

/**
 * Initialize review trigger data with default values
 */
const initReviewTriggerData = (): ReviewTriggerData => ({
  swapCount: 0,
  depositAmountUsd: 0,
  transactionCount: 0,
  fiatPurchaseCount: 0,
  accountUpgraded: false,
  daysSinceUpgrade: [],
  nextTriggerDate: undefined
})

/**
 * Shows a review request to the user based on the platform
 */
export const requestReview = async (): Promise<boolean> => {
  if (Platform.OS === 'ios') {
    StoreReview.requestReview()
    return true
  } else if (Platform.OS === 'android') {
    if (InAppReview.isAvailable()) {
      // In-app review with comment support
      await InAppReview.RequestInAppReview()
      return true
    } else {
      const title = sprintf(
        lstrings.request_review_question_title,
        config.appNameShort
      )
      const result = await Airship.show<'ok' | 'cancel' | undefined>(bridge => (
        <ButtonsModal
          bridge={bridge}
          title={title}
          message={lstrings.request_review_question_subtitle}
          buttons={{
            ok: { label: lstrings.request_review_answer_yes },
            cancel: { label: lstrings.request_review_answer_no }
          }}
        />
      ))
      if (result === 'ok') {
        await Linking.openURL(lstrings.request_review_android_page_link)
        return true
      }
      return false
    }
  } else {
    console.warn(
      `Unhandled Platform.OS: ${Platform.OS}. Unable to request review from user`
    )
    return false
  }
}

/**
 * Read the current review trigger data from account settings
 * Handles migration from old data file if necessary
 */
export const readReviewTriggerData = async (
  account: EdgeAccount
): Promise<ReviewTriggerData> => {
  const { reviewTrigger } = await getLocalAccountSettings(account)
  if (reviewTrigger != null) return reviewTrigger

  const legacyData = await loadLegacyReviewData(account)
  if (legacyData == null) return initReviewTriggerData()

  try {
    // An update with no changes saves the migrated data:
    return await updateReviewTriggerData(account, () => ({}), legacyData)
  } catch (error: unknown) {
    showDevError(error)
    return legacyData
  }
}

/**
 * Loads the review data from the old swap count file, if there is one.
 */
const loadLegacyReviewData = async (
  account: EdgeAccount
): Promise<ReviewTriggerData | undefined> => {
  try {
    const swapCountDataStr = await account.disklet.getText(SWAP_COUNT_DATA_FILE)
    const swapCountData = JSON.parse(swapCountDataStr)

    const swapCount = parseInt(swapCountData.swapCount)
    const legacyData: ReviewTriggerData = {
      ...initReviewTriggerData(),
      swapCount: Number.isNaN(swapCount) ? 0 : swapCount
    }

    // If user was already asked for review in the old system,
    // set nextTriggerDate to 1 year in the future
    if (swapCountData.hasReviewBeenRequested === true) {
      const nextYear = new Date()
      nextYear.setFullYear(nextYear.getFullYear() + 1)
      legacyData.nextTriggerDate = nextYear
    }
    return legacyData
  } catch {
    // Most accounts have no legacy file, and a damaged one holds nothing to
    // keep.
    return undefined
  }
}

/**
 * Changes some fields of the review trigger data and returns the result.
 * Rejects if the change could not be saved.
 * Settings without any start from the legacy data, which is loaded here unless
 * the caller already has it.
 */
const updateReviewTriggerData = async (
  account: EdgeAccount,
  getChanges: (data: ReviewTriggerData) => Partial<ReviewTriggerData>,
  legacyData?: ReviewTriggerData
): Promise<ReviewTriggerData> => {
  const settings = await updateLocalAccountSettings(
    account,
    async ({ reviewTrigger }) => {
      const data =
        reviewTrigger ??
        legacyData ??
        (await loadLegacyReviewData(account)) ??
        initReviewTriggerData()
      return { reviewTrigger: { ...data, ...getChanges(data) } }
    }
  )
  return settings.reviewTrigger ?? initReviewTriggerData()
}

/**
 * Check if we should trigger a review request
 */
const shouldTriggerReview = (data: ReviewTriggerData): boolean => {
  // If nextTriggerDate is set and is in the future, don't trigger
  if (data.nextTriggerDate != null) {
    const now = new Date()
    if (data.nextTriggerDate > now) return false
  }
  return true
}

/**
 * Picks the next date a review may be requested.
 */
const getNextTriggerDate = (reviewed: boolean): Date => {
  const nextTriggerDate = new Date()

  // If user did the review, set next trigger one year later
  // Otherwise, set it one month later
  if (reviewed) {
    nextTriggerDate.setFullYear(nextTriggerDate.getFullYear() + 1)
  } else {
    nextTriggerDate.setMonth(nextTriggerDate.getMonth() + 1)
  }
  return nextTriggerDate
}

/**
 * Accounts with a review request on screen, so two never show at once. An
 * account stays here if the next trigger date could not be saved, so the app
 * does not ask again this session.
 */
const pendingReviews = new WeakSet<EdgeAccount>()

type ReviewCounter =
  | 'swapCount'
  | 'depositAmountUsd'
  | 'transactionCount'
  | 'fiatPurchaseCount'

/**
 * Requests a review once a threshold is reached, unless it is too soon since
 * the last request. The prompt can stay open for a long time, so only the
 * trigger date and the given counter are saved after it. The counter loses the
 * amount that led to the request, and keeps what was added since.
 */
const processReviewTrigger = async (
  account: EdgeAccount,
  data: ReviewTriggerData,
  counter?: ReviewCounter
): Promise<void> => {
  if (!shouldTriggerReview(data) || pendingReviews.has(account)) return
  pendingReviews.add(account)
  const reviewed = await requestReview().catch((error: unknown) => {
    pendingReviews.delete(account)
    throw error
  })
  await updateReviewTriggerData(account, latest => ({
    ...(counter == null ? {} : { [counter]: latest[counter] - data[counter] }),
    nextTriggerDate: getNextTriggerDate(reviewed)
  }))
  pendingReviews.delete(account)
}

/**
 * Handle the swap trigger
 */
export const updateSwapCount = (): ThunkAction<Promise<void>> => {
  return async (_dispatch, getState) => {
    const state = getState()
    const { account } = state.core

    const data = await updateReviewTriggerData(account, data => ({
      swapCount: data.swapCount + 1
    }))
    if (data.swapCount >= SWAP_COUNT_THRESHOLD) {
      await processReviewTrigger(account, data, 'swapCount')
    }
  }
}

/**
 * Handle the deposit trigger - tracks deposits in USD
 */
export const updateDepositAmount = (
  amountUsd: number
): ThunkAction<Promise<void>> => {
  return async (_dispatch, getState) => {
    const state = getState()
    const { account } = state.core

    const data = await updateReviewTriggerData(account, data => ({
      depositAmountUsd: data.depositAmountUsd + amountUsd
    }))
    if (data.depositAmountUsd >= DEPOSIT_AMOUNT_THRESHOLD) {
      await processReviewTrigger(account, data, 'depositAmountUsd')
    }
  }
}

/**
 * Handle the transaction trigger - counts send/receive transactions
 * Note: This increments the counter for each new transaction notification
 * or send operation, avoiding double counting for swaps/sells.
 */
export const updateTransactionCount = (): ThunkAction<Promise<void>> => {
  return async (_dispatch, getState) => {
    const state = getState()
    const { account } = state.core

    const data = await updateReviewTriggerData(account, data => ({
      transactionCount: data.transactionCount + 1
    }))
    if (data.transactionCount >= TRANSACTION_COUNT_THRESHOLD) {
      await processReviewTrigger(account, data, 'transactionCount')
    }
  }
}

/**
 * Handle the fiat purchase trigger - counts fiat purchases/sells
 */
export const updateFiatPurchaseCount = (): ThunkAction<Promise<void>> => {
  return async (_dispatch, getState) => {
    const state = getState()
    const { account } = state.core

    const data = await updateReviewTriggerData(account, data => ({
      fiatPurchaseCount: data.fiatPurchaseCount + 1
    }))
    if (data.fiatPurchaseCount >= FIAT_PURCHASE_COUNT_THRESHOLD) {
      await processReviewTrigger(account, data, 'fiatPurchaseCount')
    }
  }
}

/**
 * Mark account as upgraded from light to full account
 */
export const markAccountUpgraded = (): ThunkAction<Promise<void>> => {
  return async (_dispatch, getState) => {
    const state = getState()
    const { account } = state.core

    // Read current data
    const data = await readReviewTriggerData(account)

    // Mark account as upgraded if it wasn't already
    if (!data.accountUpgraded) {
      await updateReviewTriggerData(account, () => ({
        accountUpgraded: true,
        daysSinceUpgrade: []
      }))
    }
  }
}

/**
 * Track app usage after account upgrade
 * Call this when app is launched to potentially record a new day
 */
export const trackAppUsageAfterUpgrade = (
  testDate?: Date
): ThunkAction<Promise<void>> => {
  return async (_dispatch, getState) => {
    const state = getState()
    const { account } = state.core

    // Read current data
    const data = await readReviewTriggerData(account)

    // If account is not upgraded, nothing to do
    if (!data.accountUpgraded) {
      return
    }

    // Get today's date as YYYY-MM-DD string for comparison
    const today =
      testDate?.toISOString().split('T')[0] ??
      new Date().toISOString().split('T')[0]

    // Check if we already recorded this day
    if (data.daysSinceUpgrade.includes(today)) return

    const updatedData = await updateReviewTriggerData(account, data => ({
      daysSinceUpgrade: [
        ...data.daysSinceUpgrade.filter(day => day !== today),
        today
      ]
    }))
    if (updatedData.daysSinceUpgrade.length >= ACCOUNT_UPGRADE_DAYS_THRESHOLD) {
      // Don't reset this counter, so we just trigger once
      await processReviewTrigger(account, updatedData)
    }
  }
}
