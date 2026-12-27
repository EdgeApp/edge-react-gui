import { asJSON } from 'cleaners'
import type { EdgeAccount } from 'edge-core-js'
import React from 'react'
import { makeEvent } from 'yavent'

import { showError, showToast } from '../components/services/AirshipInstance'
import { lstrings } from '../locales/strings'
import { useSelector } from '../types/reactRedux'
import type { ThunkAction } from '../types/reduxTypes'
import {
  asLocalAccountSettings,
  asNotifInfo,
  type LocalAccountSettings,
  type NotifInfo,
  type PasswordReminder,
  type SpendingLimits
} from '../types/types'
import { readBackedUpFile, writeBackedUpFile } from '../util/backedUpFile'
import { logActivity } from '../util/logger'
import { makeSerialQueue, type SerialQueue } from '../util/serialQueue'

export const LOCAL_SETTINGS_FILENAME = 'Settings.json'

const asSettingsFile = asJSON(asLocalAccountSettings)

// Long enough to read the instructions in the balance-hidden toast:
const TOAST_HIDE_MS = 5000

let localAccountSettings: LocalAccountSettings = asLocalAccountSettings({})
const [watchAccountSettings, emitAccountSettings] =
  makeEvent<LocalAccountSettings>()
watchAccountSettings(s => {
  localAccountSettings = s
})

let readSettingsFromDisk = false

/**
 * Accounts that have logged out. The cache may already belong to the next
 * account, so work that finishes late for one of these must not touch it.
 */
const closedAccounts = new WeakSet<EdgeAccount>()

/** Accounts whose last settings read failed, so each failure shows once. */
const unreadableAccounts = new WeakSet<EdgeAccount>()

/** Runs the read-modify-write cycles on each settings file one at a time. */
const settingsQueues = new WeakMap<EdgeAccount, SerialQueue>()

/**
 * Resets the local account settings cache. Must be called on logout to prevent
 * one account's settings from persisting to a subsequent account's session.
 */
export const resetLocalAccountSettingsCache = (account: EdgeAccount): void => {
  closedAccounts.add(account)
  readSettingsFromDisk = false
  localAccountSettings = asLocalAccountSettings({})
}

/**
 * Returns the account settings, or defaults if the disk cannot be read.
 */
export const getLocalAccountSettings = async (
  account: EdgeAccount
): Promise<LocalAccountSettings> => {
  try {
    const settings = await openLocalAccountSettings(account)
    unreadableAccounts.delete(account)
    return settings
  } catch (error: unknown) {
    // The app can run on defaults. They stay out of the cache, so the next
    // read tries the disk again.
    if (!unreadableAccounts.has(account)) {
      unreadableAccounts.add(account)
      showError(error)
    }
    return asLocalAccountSettings({})
  }
}

export function useAccountSettings(): LocalAccountSettings {
  const [accountSettings, setAccountSettings] =
    React.useState(localAccountSettings)
  React.useEffect(() => watchAccountSettings(setAccountSettings), [])
  return accountSettings
}

/**
 * Returns a notification indicator number for the badge:
 * - undefined: no badge (all notifications completed)
 * - 0: show dot (has ANY priority notifications)
 * - number: show count (has ONLY non-priority notifications)
 */
export function useNotifCount(): number | undefined {
  const { notifState } = useAccountSettings()
  const isDuressAccount = useSelector(
    state => state.core.account.isDuressAccount
  )
  return React.useMemo(() => {
    const priorityCount = Object.entries(notifState)
      .filter(
        ([type]) =>
          !(
            isDuressAccount &&
            ['pwReminder', 'otpReminder', 'ip2FaReminder'].includes(type)
          )
      )
      .filter(
        ([, notifInfo]) => notifInfo.isPriority && !notifInfo.isCompleted
      ).length
    const incompleteCount = Object.entries(notifState)
      .filter(
        ([type]) =>
          !(
            isDuressAccount &&
            ['pwReminder', 'otpReminder', 'ip2FaReminder'].includes(type)
          )
      )
      .filter(([, notifInfo]) => !notifInfo.isCompleted).length

    return priorityCount === 0 && incompleteCount === 0
      ? undefined
      : priorityCount > 0
      ? 0
      : incompleteCount
  }, [notifState, isDuressAccount])
}

export function toggleAccountBalanceVisibility(): ThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    const state = getState()
    const { account } = state.core
    const currentAccountBalanceVisibility =
      state.ui.settings.isAccountBalanceVisible
    const isAccountBalanceVisible = !currentAccountBalanceVisibility
    await writeAccountBalanceVisibility(account, isAccountBalanceVisible)
    dispatch({
      type: 'UI/SETTINGS/SET_ACCOUNT_BALANCE_VISIBILITY',
      data: { isAccountBalanceVisible }
    })

    // Users often hide their balances by accident and then contact support
    // thinking their funds are gone, so explain how to get them back:
    if (!isAccountBalanceVisible) {
      showToast(lstrings.fragment_wallets_balance_hidden_toast, TOAST_HIDE_MS)
    }
  }
}

export function setPasswordReminder(
  passwordReminder: PasswordReminder
): ThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    const state = getState()
    const account = state.core.account
    await writePasswordReminderSetting(account, passwordReminder)
  }
}

export function setDeveloperModeOn(
  developerModeOn: boolean
): ThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    const state = getState()
    const { account } = state.core
    await writeDeveloperModeSetting(account, developerModeOn)
    if (developerModeOn) {
      dispatch({ type: 'DEVELOPER_MODE_ON' })
    } else {
      dispatch({ type: 'DEVELOPER_MODE_OFF' })
    }
  }
}

export function setSpamFilterOn(
  spamFilterOn: boolean
): ThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    const state = getState()
    const { account } = state.core
    await writeSpamFilterSetting(account, spamFilterOn)
    if (spamFilterOn) {
      dispatch({ type: 'SPAM_FILTER_ON' })
    } else {
      dispatch({ type: 'SPAM_FILTER_OFF' })
    }
  }
}

const writePasswordReminderSetting = async (
  account: EdgeAccount,
  passwordReminder: PasswordReminder
): Promise<LocalAccountSettings> =>
  await updateLocalAccountSettings(account, () => ({ passwordReminder }))

const writeAccountBalanceVisibility = async (
  account: EdgeAccount,
  isAccountBalanceVisible: boolean
): Promise<LocalAccountSettings> =>
  await updateLocalAccountSettings(account, () => ({ isAccountBalanceVisible }))

const writeDeveloperModeSetting = async (
  account: EdgeAccount,
  developerModeOn: boolean
): Promise<LocalAccountSettings> =>
  await updateLocalAccountSettings(account, () => ({ developerModeOn }))

const writeSpamFilterSetting = async (
  account: EdgeAccount,
  spamFilterOn: boolean
): Promise<LocalAccountSettings> =>
  await updateLocalAccountSettings(account, () => ({ spamFilterOn }))

export const writeContactsPermissionShown = async (
  account: EdgeAccount,
  contactsPermissionShown: boolean
): Promise<LocalAccountSettings> =>
  await updateLocalAccountSettings(account, () => ({ contactsPermissionShown }))

export const writeSpendingLimits = async (
  account: EdgeAccount,
  spendingLimits: SpendingLimits
): Promise<LocalAccountSettings> => {
  const update = updateLocalAccountSettings(account, () => ({ spendingLimits }))
  logActivity(
    `Set Spending Limits: ${account.username} -- ${JSON.stringify(
      spendingLimits.transaction
    )}`
  )
  return await update
}

/**
 * Overwrite the values of account notifications or create new values per specific
 * `notifState` key. Used by both `NotificationView` and
 * `NotificationCenterScene`.
 **/
export const writeAccountNotifInfo = async (
  account: EdgeAccount,
  accountNotifStateKey: string,
  notifInfo: Partial<NotifInfo>
): Promise<LocalAccountSettings> =>
  await updateLocalAccountSettings(account, ({ notifState }) => ({
    notifState: {
      ...notifState,
      [accountNotifStateKey]: {
        ...(notifState[accountNotifStateKey] ?? asNotifInfo({})),
        ...notifInfo
      }
    }
  }))

/**
 * Persists the user's acknowledgment of the Nym multi-asset performance
 * warning so it is only shown once per account.
 */
export const writeNymWarningShown = async (
  account: EdgeAccount
): Promise<LocalAccountSettings> =>
  await updateLocalAccountSettings(account, () => ({ isNymWarningShown: true }))

/**
 * Persists the user's acknowledgment of the QR scanner scam warning so it is
 * only shown once per account, on the first use of the camera.
 */
export const writeCameraScamWarningShown = async (
  account: EdgeAccount
): Promise<LocalAccountSettings> =>
  await updateLocalAccountSettings(account, () => ({
    cameraScamWarningShown: true
  }))

/**
 * Tracks whether a token gas requirement warning has been shown per a
 * particular currency plugin. If the plugin id exists in this array, the
 * warning will not be shown again for that currency plugin.
 */
export const writeTokenWarningsShown = async (
  account: EdgeAccount,
  pluginId: string
): Promise<LocalAccountSettings> =>
  await updateLocalAccountSettings(account, ({ tokenWarningsShown }) => ({
    // Use a Set to ensure there's no duplicates when adding to this info
    tokenWarningsShown: Array.from(new Set([...tokenWarningsShown, pluginId]))
  }))

/**
 * Returns the cached settings, or reads them from disk. Throws when the disk
 * fails, so that an update never replaces saved settings with defaults.
 */
const openLocalAccountSettings = async (
  account: EdgeAccount
): Promise<LocalAccountSettings> => {
  // The cache no longer belongs to a closed account:
  if (closedAccounts.has(account)) {
    return await loadLocalAccountSettings(account)
  }

  // If we've already read from disk, return the cached settings.
  if (readSettingsFromDisk) {
    return localAccountSettings
  }

  const settings = await loadLocalAccountSettings(account)
  // The account may have logged out, or another read may have finished and the
  // settings changed since, while the disk was busy:
  if (closedAccounts.has(account)) return settings
  if (readSettingsFromDisk) return localAccountSettings

  emitAccountSettings(settings)
  readSettingsFromDisk = true
  return settings
}

/**
 * Changes some of the account settings and returns the result. Changes run one
 * at a time, each on the settings the previous one saved, so changes made at
 * the same moment do not undo each other. A change that finishes after logout
 * is still saved for that account.
 *
 * `getChanges` must not wait on another settings update.
 */
export const updateLocalAccountSettings = async (
  account: EdgeAccount,
  getChanges: (
    settings: LocalAccountSettings
  ) => Partial<LocalAccountSettings> | Promise<Partial<LocalAccountSettings>>
): Promise<LocalAccountSettings> => {
  const queueSettingsUpdate = settingsQueues.get(account) ?? makeSerialQueue()
  settingsQueues.set(account, queueSettingsUpdate)

  return await queueSettingsUpdate(async () => {
    const settings = await openLocalAccountSettings(account)
    const changes = await getChanges(settings)
    const updatedSettings: LocalAccountSettings = { ...settings, ...changes }

    // Nothing to save:
    const text = JSON.stringify(updatedSettings)
    if (text === JSON.stringify(settings)) return settings

    await writeBackedUpFile(account.localDisklet, LOCAL_SETTINGS_FILENAME, text)

    // Refresh cache, notify callers
    if (!closedAccounts.has(account)) emitAccountSettings(updatedSettings)
    return updatedSettings
  })
}

const loadLocalAccountSettings = async (
  account: EdgeAccount
): Promise<LocalAccountSettings> => {
  const settings = await readBackedUpFile(
    account.localDisklet,
    LOCAL_SETTINGS_FILENAME,
    asSettingsFile
  )
  // If Settings.json doesn't exist yet, return defaults without writing.
  // Defaults can be derived from cleaners. Only write when values change.
  return settings ?? asLocalAccountSettings({})
}
