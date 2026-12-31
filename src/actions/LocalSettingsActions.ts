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
  type PasswordReminder,
  type SpendingLimits
} from '../types/types'
import { errorMessage } from '../util/errorMessage'
import {
  LOCAL_SETTINGS_FILENAME,
  type LocalSettingsStorage,
  readLocalAccountSettingsForWrite,
  readLocalAccountSettingsOrDefaults,
  writeLocalAccountSettingsToDisk
} from '../util/localAccountSettings'
import { logActivity } from '../util/logger'
import { serializeByKey } from '../util/serializeByKey'

export { LOCAL_SETTINGS_FILENAME }

// Long enough to read the instructions in the balance-hidden toast:
const TOAST_HIDE_MS = 5000

let localAccountSettings: LocalAccountSettings = asLocalAccountSettings({})
const [watchAccountSettings, emitAccountSettings] =
  makeEvent<LocalAccountSettings>()
watchAccountSettings(s => {
  localAccountSettings = s
})

/**
 * How much the cached settings can be trusted.
 *
 * Three states, not a boolean, because the write path has to tell "nothing
 * has read the file yet" from "the read ran and could not read the file".
 * The second is the dangerous one: the lenient reader answers it with the
 * defaults, and a read-modify-write built on those persists them over a
 * `Settings.json` that is present and merely unreadable — losing
 * `spendingLimits`, `passwordReminder`, `notifState`, `reviewTrigger`,
 * `developerModeOn`, `isAccountBalanceVisible` and `tokenWarningsShown`.
 *
 * `untrusted` forces a re-read on every read, so a transient failure heals
 * itself; and it sends the write door to the file rather than to this
 * cache, so a persistent one cannot overwrite the file it could not read.
 */
type SettingsTrust = 'unread' | 'trusted' | 'untrusted'
let settingsTrust: SettingsTrust = 'unread'

/**
 * Whose cache this is, by `settingsKey`.
 *
 * The first account to use a free cache takes it, and keeps it until it logs
 * out or `startLocalSettingsSession` gives it to the next login. Any other
 * account goes to its own file, and leaves the cache alone.
 */
let cachedKey: string | undefined

/**
 * Accounts whose session a logout has ended.
 *
 * The cache belongs to whoever is logged in now. Work that outlives its
 * session, whether it was queued before the logout or starts after it, still
 * reads and writes its own account's file and stays out of this cache.
 */
const endedSessions = new WeakSet<EdgeAccount>()

/**
 * Settings that are decided and still on their way to the disk, by
 * `settingsKey`.
 *
 * Until the write lands the file is older than the last change, and a logout
 * clears the cache that knew better. A read that went to the file in between
 * would miss the change, and the next write would then undo it.
 */
const pendingSettings = new Map<string, LocalAccountSettings>()

/**
 * One account's `Settings.json`: where it is, and its name in the maps here.
 */
interface SettingsFile extends LocalSettingsStorage {
  settingsKey: string
}

const settingsFiles = new WeakMap<EdgeAccount, SettingsFile>()

/**
 * Finds an account's `Settings.json`, and remembers it.
 *
 * Every read and write calls this before its first `await`. Once the account
 * has logged out core throws from the `localDisklet` getter, while a disklet
 * taken earlier still works, so queued work can finish after the logout.
 */
const getSettingsFile = (account: EdgeAccount): SettingsFile => {
  const known = settingsFiles.get(account)
  if (known != null) return known

  // A main account and its duress account share a `rootLoginId`, and each has
  // a local disklet of its own.
  const { isDuressAccount, localDisklet, rootLoginId } = account
  const file: SettingsFile = {
    localDisklet,
    settingsKey: `${rootLoginId}:${isDuressAccount ? 'duress' : 'main'}`
  }
  settingsFiles.set(account, file)
  return file
}

/**
 * Resets the local account settings cache. Must be called on logout, with the
 * account that is leaving, to prevent one account's settings from persisting
 * to a subsequent account's session. `undefined` means nobody was logged in.
 */
export const resetLocalAccountSettingsCache = (
  account: EdgeAccount | undefined
): void => {
  if (account != null) endedSessions.add(account)
  settingsTrust = 'unread'
  cachedKey = undefined
  localAccountSettings = asLocalAccountSettings({})
}

/**
 * Gives the cache to an account as it becomes the one logged in, and ends the
 * session of the `previous` one, if no logout has done that yet. Returns the
 * settings to log in with, which are the `loaded` ones or newer.
 *
 * Two logins can overlap, with one still loading its settings while the other
 * finishes, so the cache may hold an account that is not the one Redux is
 * about to show. Call this just before the `LOGIN` dispatch, with no `await`
 * in between, so the cache and Redux always change together.
 */
export const startLocalSettingsSession = (
  account: EdgeAccount,
  previous: EdgeAccount,
  loaded: LocalAccountSettings
): LocalAccountSettings => {
  if (previous !== account) endedSessions.add(previous)
  const { settingsKey } = getSettingsFile(account)
  if (cachedKey !== settingsKey) {
    emitAccountSettings(pendingSettings.get(settingsKey) ?? loaded)
    // The file may have changed since it was loaded, so read it again before
    // building on it:
    settingsTrust = 'untrusted'
    cachedKey = settingsKey
  }
  return localAccountSettings
}

/** True while the cache holds what this file does, or something newer. */
const isFileCached = (file: SettingsFile): boolean =>
  settingsTrust === 'trusted' && cachedKey === file.settingsKey

/** True when a live session may fill the cache from this file. */
const canCacheFile = (file: SettingsFile): boolean =>
  cachedKey == null || cachedKey === file.settingsKey

export const getLocalAccountSettings = async (
  account: EdgeAccount
): Promise<LocalAccountSettings> => {
  return await readLocalAccountSettings(account)
}

/**
 * True while the cache is this account's.
 *
 * A write can finish after a logout. Its caller checks this before it copies
 * the setting into Redux, which by then may show another account.
 */
export const hasCachedLocalSettings = (account: EdgeAccount): boolean =>
  cachedKey === getSettingsFile(account).settingsKey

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
    const isAccountBalanceVisible = !state.ui.settings.isAccountBalanceVisible

    // Flip the UI first: the settings write goes through the core, which
    // can take seconds to answer while a large account is syncing.
    dispatch({
      type: 'UI/SETTINGS/SET_ACCOUNT_BALANCE_VISIBILITY',
      data: { isAccountBalanceVisible }
    })

    // Users often hide their balances by accident and then contact support
    // thinking their funds are gone, so explain how to get them back:
    if (!isAccountBalanceVisible) {
      showToast(lstrings.fragment_wallets_balance_hidden_toast, TOAST_HIDE_MS)
    }

    // A failed save leaves the UI as it is: updateLocalAccountSettings has
    // already cached the new value, so the next settings save persists it.
    await writeAccountBalanceVisibility(account, isAccountBalanceVisible)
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
    if (!hasCachedLocalSettings(account)) return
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
    if (!hasCachedLocalSettings(account)) return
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
  await updateLocalAccountSettings(account, settings => ({
    ...settings,
    passwordReminder
  }))

const writeAccountBalanceVisibility = async (
  account: EdgeAccount,
  isAccountBalanceVisible: boolean
): Promise<LocalAccountSettings> => {
  return await updateLocalAccountSettings(account, settings => ({
    ...settings,
    isAccountBalanceVisible
  }))
}

const writeDeveloperModeSetting = async (
  account: EdgeAccount,
  developerModeOn: boolean
): Promise<LocalAccountSettings> => {
  return await updateLocalAccountSettings(account, settings => ({
    ...settings,
    developerModeOn
  }))
}

const writeSpamFilterSetting = async (
  account: EdgeAccount,
  spamFilterOn: boolean
): Promise<LocalAccountSettings> => {
  return await updateLocalAccountSettings(account, settings => ({
    ...settings,
    spamFilterOn
  }))
}

export const writeContactsPermissionShown = async (
  account: EdgeAccount,
  contactsPermissionShown: boolean
): Promise<LocalAccountSettings> => {
  return await updateLocalAccountSettings(account, settings => ({
    ...settings,
    contactsPermissionShown
  }))
}

export const writeSpendingLimits = async (
  account: EdgeAccount,
  spendingLimits: SpendingLimits
): Promise<LocalAccountSettings> => {
  const out = updateLocalAccountSettings(account, settings => ({
    ...settings,
    spendingLimits
  }))
  logActivity(
    `Set Spending Limits: ${account.username} -- ${JSON.stringify(
      spendingLimits.transaction
    )}`
  )
  return await out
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
  return await updateLocalAccountSettings(account, settings => ({
    ...settings,
    notifState: {
      ...settings.notifState,
      [accountNotifStateKey]: {
        ...(settings.notifState[accountNotifStateKey] ?? asNotifInfo({})),
        ...notifInfo
      }
    }
  }))
}

/**
 * Persists the user's acknowledgment of the Nym multi-asset performance
 * warning so it is only shown once per account.
 */
export const writeNymWarningShown = async (
  account: EdgeAccount
): Promise<LocalAccountSettings> => {
  return await updateLocalAccountSettings(account, settings => ({
    ...settings,
    isNymWarningShown: true
  }))
}

/**
 * Persists the user's acknowledgment of the QR scanner scam warning so it is
 * only shown once per account, on the first use of the camera.
 */
export const writeCameraScamWarningShown = async (
  account: EdgeAccount
): Promise<LocalAccountSettings> => {
  return await updateLocalAccountSettings(account, settings => ({
    ...settings,
    cameraScamWarningShown: true
  }))
}

/**
 * Persists the user's close of the Large Tx History card, so it stays hidden
 * for every wallet on this account.
 */
export const writeLargeTxHistoryCardDismissed = async (
  account: EdgeAccount
): Promise<LocalAccountSettings> => {
  return await updateLocalAccountSettings(account, settings => ({
    ...settings,
    largeTxHistoryCardDismissed: true
  }))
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
  // Use a Set to ensure there's no duplicates when adding to this info
  return await updateLocalAccountSettings(account, settings => ({
    ...settings,
    tokenWarningsShown: Array.from(
      new Set([...settings.tokenWarningsShown, pluginId])
    )
  }))
}

export const readLocalAccountSettings = async (
  account: EdgeAccount
): Promise<LocalAccountSettings> => {
  // If we've already read from disk, return the cached settings.
  // This prevents stale disk reads from overwriting newer in-memory writes
  // that may not have been persisted to disk yet.
  const file = getSettingsFile(account)
  const isCached = (): boolean =>
    isFileCached(file) && !endedSessions.has(account)
  if (isCached()) return localAccountSettings

  // Behind any change that is still being settled, which may be one asked for
  // before a logout: reading beside it would cache the file without it.
  return await serializeByKey(`localSettings:${file.settingsKey}`, async () => {
    if (isCached()) return localAccountSettings

    // Lenient: this is the GUI's read-only cached reader, reached from
    // `initializeAccount`, and a `Settings.json` that is present but
    // unreadable must not stop the login. The trust state records that it
    // could not be read, which does two things: this reader tries again on
    // the next call, and `updateLocalAccountSettings` reads the file for
    // itself rather than building on these defaults, the loss the strict
    // reader exists to prevent.
    const pending = pendingSettings.get(file.settingsKey)
    const { settings, trusted } =
      pending != null
        ? { settings: pending, trusted: true }
        : await readLocalAccountSettingsOrDefaults(file)
    if (!endedSessions.has(account) && canCacheFile(file)) {
      emitAccountSettings(settings)
      settingsTrust = trusted ? 'trusted' : 'untrusted'
      cachedKey = file.settingsKey
    }
    return settings
  })
}

/**
 * Change the local settings, starting from what the file really holds.
 *
 * The one write door, and it takes the change rather than a finished
 * object. A finished object built from the cache while it is `untrusted`
 * would be the defaults plus one field, and writing it over a file that
 * then read cleanly would lose `spendingLimits`, `passwordReminder`,
 * `notifState` and the rest. Here the change is applied to the base this
 * call established, so it always lands on the real file.
 */
export const updateLocalAccountSettings = async (
  account: EdgeAccount,
  update: (settings: LocalAccountSettings) => LocalAccountSettings
): Promise<LocalAccountSettings> => {
  const file = getSettingsFile(account)
  const key = file.settingsKey
  // The base and the change are settled one at a time per account, in call
  // order. Two writers racing on an unreadable file would both fail their
  // reads and both recover it, and the second could remove or overwrite the
  // file the first had just written, losing the first change.
  const settings = await serializeByKey(`localSettings:${key}`, async () => {
    const settled = await settleLocalAccountSettings(account, file, update)
    pendingSettings.set(key, settled)
    return settled
  })
  // The disk writes go one at a time per account too, in the same order, so
  // the last write is the last change. Settling does not wait for them: two
  // quick changes are both decided at once, before a logout can come between
  // them, and only their writes wait.
  await serializeByKey(`localSettingsWrite:${key}`, async () => {
    try {
      await writeLocalAccountSettingsToDisk(file, settings)
    } finally {
      // A later change may be waiting to be written by now:
      if (pendingSettings.get(key) === settings) pendingSettings.delete(key)
    }
  })
  return settings
}

/**
 * The settings `update` makes, applied to the file's real contents, and
 * cached unless the cache is another account's, or a logout has ended this
 * account's session: the cache then belongs to the next session.
 */
const settleLocalAccountSettings = async (
  account: EdgeAccount,
  file: SettingsFile,
  update: (settings: LocalAccountSettings) => LocalAccountSettings
): Promise<LocalAccountSettings> => {
  if (endedSessions.has(account)) {
    return settleEndedSession(
      file,
      update(await readLocalAccountSettingsBase(file))
    )
  }
  let base = localAccountSettings
  if (!isFileCached(file)) {
    base = await readLocalAccountSettingsBase(file)
    // A logout can land while the file is being read, too.
    if (endedSessions.has(account)) {
      return settleEndedSession(file, update(base))
    }
    if (!canCacheFile(file)) return update(base)
    settingsTrust = 'trusted'
    cachedKey = file.settingsKey
  }
  const settings = update(base)
  // Refresh cache, notify callers
  emitAccountSettings(settings)
  return settings
}

/**
 * A change from a session that has ended. When the same account has logged in
 * again the cache holds this very file, so it takes the change too: the new
 * session's next write starts from the cache and would undo it otherwise.
 */
const settleEndedSession = (
  file: SettingsFile,
  settings: LocalAccountSettings
): LocalAccountSettings => {
  if (isFileCached(file)) emitAccountSettings(settings)
  return settings
}

/**
 * What the file holds, or is about to: read strictly for a write, recovering
 * it when it is unreadable.
 */
const readLocalAccountSettingsBase = async (
  file: SettingsFile
): Promise<LocalAccountSettings> => {
  const pending = pendingSettings.get(file.settingsKey)
  if (pending != null) return pending

  // Strictly, because this is a write path: an unreadable file must not be
  // answered with the defaults and written back, and an absent one is
  // answered with those defaults exactly as the lenient reader would.
  //
  // `untrusted` is the same call rather than a refusal. A refusal would
  // never clear: a `Settings.json` that is present and broken does not
  // repair itself, so every later write would fail the same way, spending
  // limits included. The user cannot fix the file either: it is on
  // `account.localDisklet` inside the app's private container, and
  // `ios/edge/Info.plist` sets neither `UIFileSharingEnabled` nor
  // `LSSupportsOpeningDocumentsInPlace`, so it is not in the Files app and
  // on Android it is app-private.
  //
  // So the reader tries twice and then moves the file aside, which loses
  // nothing a caller could have read anyway and leaves the bytes on the
  // disklet for support; a file that will not decrypt has no bytes to keep
  // and is deleted. The error below is for the case where even that fails:
  // a disklet that cannot be read or written at all.
  try {
    const { settings, recovery } = await readLocalAccountSettingsForWrite(file)
    if (recovery?.kind === 'moved') {
      logActivity(
        `Moved unreadable ${LOCAL_SETTINGS_FILENAME} to ${recovery.to}`
      )
    } else if (recovery?.kind === 'deleted') {
      logActivity(
        `Deleted ${LOCAL_SETTINGS_FILENAME}, which would not decrypt: ${recovery.reason}`
      )
    }
    return settings
  } catch (error: unknown) {
    // The door itself did not open, so there is no writable file to
    // recover to. Logged first, because the translated message below is
    // all the user sees and says nothing about the cause. Translated,
    // because this one reaches the user — every writer in this module
    // funnels through here, `SpendingLimitsScene` hands the rejection to
    // `showError`, and `translateError` has no arm for a bare `Error`, so
    // it renders `message` verbatim in the drop-down.
    logActivity(
      `Could not open ${LOCAL_SETTINGS_FILENAME} for writing: ${errorMessage(
        error
      )}`
    )
    throw new Error(lstrings.settings_not_saved_unreadable_file)
  }
}
