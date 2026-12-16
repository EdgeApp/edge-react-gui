import type { EdgeAccount, EdgeCreateCurrencyWallet } from 'edge-core-js/types'
import {
  hasSecurityAlerts,
  refreshTouchId,
  showNotificationPermissionReminder
} from 'edge-login-ui-rn'
import * as React from 'react'
import { Keyboard } from 'react-native'
import { getCurrencies } from 'react-native-localize'
import performance from 'react-native-performance'
import { sprintf } from 'sprintf-js'

import {
  migrateDenominationSettings,
  readSyncedSettingsForLogin,
  resetSyncedSettingsTrust,
  type SyncedAccountSettings
} from '../actions/SettingsActions'
import { ConfirmContinueModal } from '../components/modals/ConfirmContinueModal'
import { SurveyModal } from '../components/modals/SurveyModal'
import { Airship, showError } from '../components/services/AirshipInstance'
import { getExperimentConfig } from '../experimentConfig'
import { lstrings } from '../locales/strings'
import type { WalletCreateItem } from '../selectors/getCreateWalletList'
import { config } from '../theme/appConfig'
import type { Dispatch, GetState, ThunkAction } from '../types/reduxTypes'
import type {
  EdgeAppSceneProps,
  NavigationBase,
  RootSceneProps
} from '../types/routerTypes'
import type { AppConfig, EdgeAsset } from '../types/types'
import { isAgentTestMode } from '../util/agentTestMode'
import { allPlugins } from '../util/corePlugins'
import {
  currencyCodesToEdgeAssets,
  isKeysOnlyPlugin
} from '../util/CurrencyInfoHelpers'
import { logActivity } from '../util/logger'
import { clearReverseLookupCache } from '../util/nameServices'
import { logEvent, trackError } from '../util/tracking'
import { runWithTimeout } from '../util/utils'
import { resetZnsClient } from '../util/zns'
import {
  loadAccountReferral,
  refreshAccountReferral
} from './AccountReferralActions'
import { getUniqueWalletName } from './CreateWalletActions'
import {
  getDeviceSettings,
  writeIsSurveyDiscoverShown
} from './DeviceSettingsActions'
import {
  readLocalAccountSettings,
  resetLocalAccountSettingsCache
} from './LocalSettingsActions'
import {
  registerNotificationsV2,
  updateNotificationSettings
} from './NotificationActions'

const PER_WALLET_TIMEOUT = 5000
const MIN_CREATE_WALLET_TIMEOUT = 20000

// Plugin loading happens once per core context, so a plugin that is missing at
// the first login stays missing for every later one. Report it a single time.
let missingPluginsReported = false

/**
 * Reports plugins that we asked the core to load but never got back, which
 * happens when a plugin's API keys are absent or malformed. The core leaves
 * such a plugin out of `currencyConfig` / `swapConfig` rather than failing the
 * login, so the app still works without whatever that plugin provides.
 *
 * Keys-only plugins are skipped: they take nothing from the info server, so
 * remote keys can never break them, and the user cannot use them anyway.
 */
function reportMissingPlugins(account: EdgeAccount): void {
  if (missingPluginsReported) return
  missingPluginsReported = true

  const missingPluginIds = Object.keys(allPlugins).filter(pluginId => {
    const init = allPlugins[pluginId]
    if (init === false || init == null) return false
    if (isKeysOnlyPlugin(pluginId)) return false
    return (
      account.currencyConfig[pluginId] == null &&
      account.swapConfig[pluginId] == null
    )
  })
  if (missingPluginIds.length === 0) return

  showError(
    new Error(
      sprintf(
        lstrings.plugins_unavailable_message_1s,
        missingPluginIds.join(', ')
      )
    )
  )
}

export function initializeAccount(
  navigation: RootSceneProps<'login'>['navigation'],
  account: EdgeAccount
): ThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    const { newAccount } = account

    // Load all settings upfront so we can navigate immediately after LOGIN
    const [syncedSettings, localSettings] = await Promise.all([
      // The read that fills Redux, so it is also the one whose outcome
      // `syncedSettingsAreTrusted` reports.
      readSyncedSettingsForLogin(account),
      readLocalAccountSettings(account)
    ])

    // Dispatch LOGIN with all settings - this enables immediate navigation
    dispatch({
      type: 'LOGIN',
      data: {
        account,
        syncedSettings,
        localSettings
      }
    })

    reportMissingPlugins(account)

    const referralPromise = dispatch(loadAccountReferral(account))

    // Navigate immediately - all settings are now in Redux
    if (newAccount) {
      await navigateToNewAccountFlow(
        navigation,
        account,
        syncedSettings,
        referralPromise,
        dispatch,
        getState
      )
    } else {
      navigateToExistingAccountHome(navigation, referralPromise)
    }

    performance.mark('loginEnd', { detail: { isNewAccount: newAccount } })

    // Track whether we showed a non-survey modal or some other interrupting UX.
    // We don't want to pester the user with too many interrupting flows.
    let hideSurvey = false

    // Agent test builds skip every interrupting flow below:
    const agentTestMode = isAgentTestMode()

    // Show a notice for deprecated electrum server settings
    const pluginIdsNeedingUserAction: string[] = []
    for (const pluginId in account.currencyConfig) {
      const currencyConfig = account.currencyConfig[pluginId]
      const { userSettings } = currencyConfig
      if (userSettings == null) continue
      if (
        userSettings.disableFetchingServers === true &&
        userSettings.enableCustomServers == null
      ) {
        userSettings.enableCustomServers = true
        userSettings.blockbookServers = []
        userSettings.electrumServers = []
        pluginIdsNeedingUserAction.push(pluginId)
      }
    }
    if (pluginIdsNeedingUserAction.length > 0) {
      hideSurvey = true
      // The settings write below runs whether or not the notice shows:
      const noticePromise = agentTestMode
        ? Promise.resolve(true)
        : Airship.show<boolean>(bridge => (
            <ConfirmContinueModal
              bridge={bridge}
              title={lstrings.update_notice_deprecate_electrum_servers_title}
              body={sprintf(
                lstrings.update_notice_deprecate_electrum_servers_message,
                config.appName
              )}
            />
          ))
      await noticePromise
        .finally(() => {
          for (const pluginId of pluginIdsNeedingUserAction) {
            const currencyConfig = account.currencyConfig[pluginId]
            const { userSettings = {} } = currencyConfig
            currencyConfig
              .changeUserSettings(userSettings)
              .catch((error: unknown) => {
                showError(error)
              })
          }
        })
        .catch((error: unknown) => {
          showError(error)
        })
    }

    // Check for security alerts:
    if (!agentTestMode && hasSecurityAlerts(account)) {
      // This is not the normal security alerts scene!
      // Since we only have access to the root navigator,
      // this scene exists as a peer of the main app:
      navigation.push('securityAlerts')
      hideSurvey = true
    }

    // Sign up for push notifications:
    dispatch(registerNotificationsV2()).catch((error: unknown) => {
      console.error(error)
    })

    const walletInfos = account.allKeys
    const filteredWalletInfos = walletInfos.map(({ keys, id, ...info }) => info)
    console.log('Wallet Infos:', filteredWalletInfos)

    // Run one-time migration to clean up denomination settings in background
    migrateDenominationSettings(account).catch((error: unknown) => {
      console.log('Failed to migrate denomination settings:', error)
    })

    await dispatch(refreshAccountReferral())

    refreshTouchId(account).catch(() => {
      // We have always failed silently here
    })

    if (
      !agentTestMode &&
      (await showNotificationPermissionReminder({
        appName: config.appName,
        onLogEvent(event, values) {
          dispatch(logEvent(event, values))
        },
        onNotificationPermit(info) {
          dispatch(updateNotificationSettings(info.notificationOptIns)).catch(
            (error: unknown) => {
              trackError(error, 'LoginScene:onLogin:setDeviceSettings')
              console.error(error)
            }
          )
        }
      }))
    ) {
      hideSurvey = true
    }

    // Post login stuff: Survey modal (existing accounts only)
    if (
      !agentTestMode &&
      !newAccount &&
      !hideSurvey &&
      !getDeviceSettings().isSurveyDiscoverShown &&
      config.disableSurveyModal !== true
    ) {
      // Show the survey modal once per app install, only if this isn't the
      // first login of a newly created account and the user didn't get any
      // other modals or scene changes immediately after login.
      await Airship.show(bridge => <SurveyModal bridge={bridge} />)
      await writeIsSurveyDiscoverShown(true)
    }
  }
}

/**
 * Navigate to wallet creation flow for new accounts.
 */
async function navigateToNewAccountFlow(
  navigation: RootSceneProps<'login'>['navigation'],
  account: EdgeAccount,
  syncedSettings: SyncedAccountSettings,
  referralPromise: Promise<void>,
  dispatch: Dispatch,
  getState: GetState
): Promise<void> {
  await referralPromise
  let { defaultFiat } = syncedSettings

  const [phoneCurrency] = getCurrencies()
  if (typeof phoneCurrency === 'string' && phoneCurrency.length >= 3) {
    defaultFiat = phoneCurrency
  }

  // Ensure the creation reason is available before creating wallets:
  const accountReferralCurrencyCodes =
    getState().account.accountReferral.currencyCodes
  const { defaultSelection, prioritySelection } = getNewAccountWalletSelection(
    accountReferralCurrencyCodes == null
      ? undefined
      : currencyCodesToEdgeAssets(account, accountReferralCurrencyCodes),
    config
  )
  const fiatCurrencyCode = 'iso:' + defaultFiat

  // Ensure we have initialized the account settings first so we can begin
  // keeping track of token warnings shown from the initial selected assets
  // during account creation
  await readLocalAccountSettings(account)

  const newAccountFlow = async (
    navigation: EdgeAppSceneProps<
      'createWalletSelectCrypto' | 'createWalletSelectCryptoNewAccount'
    >['navigation'],
    items: WalletCreateItem[]
  ): Promise<void> => {
    navigation.replace('edgeTabs', { screen: 'home' })
    const createWalletsPromise = createCustomWallets(
      account,
      fiatCurrencyCode,
      items,
      dispatch
    ).catch((error: unknown) => {
      showError(error)
    })

    await createWalletsPromise
    dispatch(
      logEvent('Signup_Complete', {
        numAccounts: getState().core.context.localUsers.length
      })
    )
  }

  navigation.replace('edgeApp', {
    screen: 'edgeAppStack',
    params: {
      screen: 'createWalletSelectCryptoNewAccount',
      params: {
        newAccountFlow,
        defaultSelection,
        prioritySelection,
        disableLegacy: true
      }
    }
  })
}

/**
 * Picks the assets the new-account wallet picker selects and pins.
 * A referral's assets replace the app defaults and get no pinned extras.
 */
export function getNewAccountWalletSelection(
  referralAssets: EdgeAsset[] | undefined,
  appConfig: Pick<AppConfig, 'defaultWallets' | 'priorityWallets'>
): { defaultSelection: EdgeAsset[]; prioritySelection: EdgeAsset[] } {
  if (referralAssets != null) {
    return { defaultSelection: referralAssets, prioritySelection: [] }
  }
  return {
    defaultSelection: appConfig.defaultWallets,
    prioritySelection: appConfig.priorityWallets ?? []
  }
}

/**
 * Navigate to home screen for existing accounts.
 */
function navigateToExistingAccountHome(
  navigation: RootSceneProps<'login'>['navigation'],
  referralPromise: Promise<void>
): void {
  const { defaultScreen } = getDeviceSettings()
  navigation.replace('edgeApp', {
    screen: 'edgeAppStack',
    params: {
      screen: 'edgeTabs',
      params:
        defaultScreen === 'home'
          ? { screen: 'home' }
          : { screen: 'walletsTab', params: { screen: 'walletList' } }
    }
  })
  referralPromise.catch(() => {
    console.log(`Failed to load account referral info`)
  })
}

// TODO: Remove NavigationBase dependency. Requires inversion of navigation
// control for v7 migration.
export function getRootNavigation(navigation: NavigationBase): NavigationBase {
  while (true) {
    const parent: NavigationBase = navigation.getParent()
    if (parent == null) return navigation
    navigation = parent
  }
}

// TODO: Remove NavigationBase dependency. Requires inversion of navigation
// control for v7 migration.
export function logoutRequest(
  navigation: NavigationBase,
  opts: {
    nextLoginId?: string
    passwordRecoveryKey?: string
  } = {}
): ThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    const { nextLoginId, passwordRecoveryKey } = opts
    const state = getState()
    const { account } = state.core
    Keyboard.dismiss()
    Airship.clear()
    resetLocalAccountSettingsCache()
    // The synced twin of the same state, for the same reason: one account's
    // login read must not decide whether the next account's export is
    // trusted.
    resetSyncedSettingsTrust()
    resetZnsClient()
    clearReverseLookupCache()

    dispatch({ type: 'LOGOUT' })
    if (typeof account.logout === 'function') await account.logout()
    const rootNavigation = getRootNavigation(navigation)
    rootNavigation.replace('login', {
      experimentConfig: await getExperimentConfig(),
      nextLoginId,
      passwordRecoveryKey
    })
  }
}

/**
 * Creates wallets inside a new account.
 */
async function createCustomWallets(
  account: EdgeAccount,
  fiatCurrencyCode: string,
  items: WalletCreateItem[],
  dispatch: Dispatch
): Promise<void> {
  // Maps pluginId's to core options:
  const optionsMap = new Map<string, EdgeCreateCurrencyWallet>()
  for (const item of items) {
    const { keyOptions, pluginId, tokenId } = item

    // Ensure we create the wallet:
    let createWallet = optionsMap.get(pluginId)
    if (createWallet == null) {
      const { walletType } = account.currencyConfig[pluginId].currencyInfo
      createWallet = {
        fiatCurrencyCode,
        keyOptions,
        name: getUniqueWalletName(account, pluginId),
        walletType
      }
      optionsMap.set(pluginId, createWallet)
    }

    // If this is a token, add it:
    if (tokenId != null) {
      createWallet.enabledTokenIds ??= []
      createWallet.enabledTokenIds.push(tokenId)
    }
  }

  // Actually create the wallets:
  const options = [...optionsMap.values()]
  const timeoutMs = Math.max(
    options.length * PER_WALLET_TIMEOUT,
    MIN_CREATE_WALLET_TIMEOUT
  )
  const results = await runWithTimeout(
    account.createCurrencyWallets(options),
    timeoutMs,
    new Error(lstrings.error_creating_wallets)
  ).catch((error: unknown) => {
    dispatch(logEvent('Signup_Wallets_Created_Failed', { error }))
    throw error
  })

  for (let i = 0; i < results.length; ++i) {
    const result = results[i]
    if (!result.ok) continue
    const { walletType, name } = options[i]
    logActivity(
      `Create Wallet (login): ${account.username} -- ${walletType} -- ${
        fiatCurrencyCode ?? ''
      } -- ${name}`
    )
  }

  dispatch(logEvent('Signup_Wallets_Created_Success'))
}
