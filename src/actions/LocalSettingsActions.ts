import type { EdgeAccount } from 'edge-core-js'
import React from 'react'
import { makeEvent } from 'yavent'

import { showToast } from '../components/services/AirshipInstance'
import { lstrings } from '../locales/strings'
import { useSelector } from '../types/reactRedux'
import type { ThunkAction } from '../types/reduxTypes'
import {
  asLocalAccountSettings,
  asNotifInfo,
  type LocalAccountSettings,
  type NotifInfo,
  type NotifState,
  type PasswordReminder,
  type SpendingLimits
} from '../types/types'
import { logActivity } from '../util/logger'

export const LOCAL_SETTINGS_FILENAME = 'Settings.json'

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
 * Resets the local account settings cache. Must be called on logout to prevent
 * one account's settings from persisting to a subsequent account's session.
 */
export const resetLocalAccountSettingsCache = (): void => {
  readSettingsFromDisk = false
  localAccountSettings = asLocalAccountSettings({})
}

export const getLocalAccountSettings = async (
  account: EdgeAccount
): Promise<LocalAccountSettings> => {
  if (readSettingsFromDisk) return localAccountSettings
  const settings = await readLocalAccountSettings(account)
  return settings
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
  await getLocalAccountSettings(account).then(async settings => {
    const updatedSettings = { ...settings, passwordReminder }
    return await writeLocalAccountSettings(account, updatedSettings)
  })

const writeAccountBalanceVisibility = async (
  account: EdgeAccount,
  isAccountBalanceVisible: boolean
): Promise<LocalAccountSettings> => {
  return await getLocalAccountSettings(account).then(async settings => {
    const updatedSettings = { ...settings, isAccountBalanceVisible }
    return await writeLocalAccountSettings(account, updatedSettings)
  })
}

const writeDeveloperModeSetting = async (
  account: EdgeAccount,
  developerModeOn: boolean
): Promise<LocalAccountSettings> => {
  return await getLocalAccountSettings(account).then(async settings => {
    const updatedSettings = { ...settings, developerModeOn }
    return await writeLocalAccountSettings(account, updatedSettings)
  })
}

const writeSpamFilterSetting = async (
  account: EdgeAccount,
  spamFilterOn: boolean
): Promise<LocalAccountSettings> => {
  return await getLocalAccountSettings(account).then(async settings => {
    const updatedSettings = { ...settings, spamFilterOn }
    return await writeLocalAccountSettings(account, updatedSettings)
  })
}

/**
 * Remembers that the user answered the contacts permission prompt.
 * Updates redux first so the UI reacts at once, even if the disk write fails.
 */
export function setContactsPermissionShown(
  contactsPermissionShown: boolean
): ThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    const { account } = getState().core
    dispatch({
      type: 'UI/SETTINGS/SET_CONTACTS_PERMISSION_SHOWN',
      data: { contactsPermissionShown }
    })
    try {
      await writeContactsPermissionShown(account, contactsPermissionShown)
    } catch (error: unknown) {
      console.warn(`setContactsPermissionShown failed: ${String(error)}`)
    }
  }
}

export const writeContactsPermissionShown = async (
  account: EdgeAccount,
  contactsPermissionShown: boolean
): Promise<LocalAccountSettings> => {
  return await getLocalAccountSettings(account).then(async settings => {
    const updatedSettings = { ...settings, contactsPermissionShown }
    return await writeLocalAccountSettings(account, updatedSettings)
  })
}

export const writeSpendingLimits = async (
  account: EdgeAccount,
  spendingLimits: SpendingLimits
): Promise<LocalAccountSettings> => {
  return await getLocalAccountSettings(account).then(async settings => {
    const updatedSettings = { ...settings, spendingLimits }
    const out = writeLocalAccountSettings(account, updatedSettings)
    logActivity(
      `Set Spending Limits: ${account.username} -- ${JSON.stringify(
        spendingLimits.transaction
      )}`
    )
    return await out
  })
}

/**
 * Manage the state of account notifications, used by both `NotificationView` and
 * `NotificationCenterScene`
 **/
const writeAccountNotifState = async (
  account: EdgeAccount,
  notifState: NotifState
): Promise<LocalAccountSettings> => {
  const localSettings = await getLocalAccountSettings(account)
  return await writeLocalAccountSettings(account, {
    ...localSettings,
    // Merge with existing notifState to prevent concurrent writes from
    // overwriting each other's keys
    notifState: {
      ...localSettings.notifState,
      ...notifState
    }
  })
}

/**
 * Overwrite the values of account notifications or create new values per specific
 * `notifState` key
 **/
export const writeAccountNotifInfo = async (
  account: EdgeAccount,
  accountNotifStateKey: string,
  notifInfo: Partial<NotifInfo>
): Promise<LocalAccountSettings> => {
  const settings = await getLocalAccountSettings(account)
  return await writeAccountNotifState(account, {
    ...settings.notifState,
    [accountNotifStateKey]: {
      ...(settings.notifState[accountNotifStateKey] ?? asNotifInfo({})),
      ...notifInfo
    }
  })
}

/**
 * Persists the user's acknowledgment of the Nym multi-asset performance
 * warning so it is only shown once per account.
 */
export const writeNymWarningShown = async (
  account: EdgeAccount
): Promise<LocalAccountSettings> => {
  const settings = await getLocalAccountSettings(account)
  const updatedSettings = { ...settings, isNymWarningShown: true }
  return await writeLocalAccountSettings(account, updatedSettings)
}

/**
 * Persists the user's acknowledgment of the QR scanner scam warning so it is
 * only shown once per account, on the first use of the camera.
 */
export const writeCameraScamWarningShown = async (
  account: EdgeAccount
): Promise<LocalAccountSettings> => {
  const settings = await getLocalAccountSettings(account)
  const updatedSettings = { ...settings, cameraScamWarningShown: true }
  return await writeLocalAccountSettings(account, updatedSettings)
}

/**
 * Persists the user's close of the Large Tx History card, so it stays hidden
 * for every wallet on this account.
 */
export const writeLargeTxHistoryCardDismissed = async (
  account: EdgeAccount
): Promise<LocalAccountSettings> => {
  const settings = await getLocalAccountSettings(account)
  const updatedSettings = { ...settings, largeTxHistoryCardDismissed: true }
  return await writeLocalAccountSettings(account, updatedSettings)
}

/**
 * Tracks whether a token gas requirement warning has been shown per a
 * particular currency plugin. If the plugin id exists in this array, the
 * warning will not be shown again for that currency plugin.
 */
export const writeTokenWarningsShown = async (
  account: EdgeAccount,
  pluginId: string
): Promise<LocalAccountSettings> => {
  const settings = await getLocalAccountSettings(account)
  // Use a Set to ensure there's no duplicates when adding to this info
  const updatedSettings = {
    ...settings,
    tokenWarningsShown: Array.from(
      new Set([...settings.tokenWarningsShown, pluginId])
    )
  }

  return await writeLocalAccountSettings(account, updatedSettings)
}

export const readLocalAccountSettings = async (
  account: EdgeAccount
): Promise<LocalAccountSettings> => {
  // If we've already read from disk, return the cached settings.
  // This prevents stale disk reads from overwriting newer in-memory writes
  // that may not have been persisted to disk yet.
  if (readSettingsFromDisk) {
    return localAccountSettings
  }

  try {
    const text = await account.localDisklet.getText(LOCAL_SETTINGS_FILENAME)
    const json = JSON.parse(text)
    const settings = asLocalAccountSettings(json)
    emitAccountSettings(settings)
    readSettingsFromDisk = true
    return settings
  } catch (error: unknown) {
    // If Settings.json doesn't exist yet, return defaults without writing.
    // Defaults can be derived from cleaners. Only write when values change.
    const defaults = asLocalAccountSettings({})
    emitAccountSettings(defaults)
    readSettingsFromDisk = true
    return defaults
  }
}

export const writeLocalAccountSettings = async (
  account: EdgeAccount,
  settings: LocalAccountSettings
): Promise<LocalAccountSettings> => {
  // Refresh cache, notify callers
  emitAccountSettings(settings)

  const text = JSON.stringify(settings)
  await account.localDisklet.setText(LOCAL_SETTINGS_FILENAME, text)

  return settings
}
