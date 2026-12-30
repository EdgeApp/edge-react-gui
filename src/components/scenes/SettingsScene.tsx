import { useQuery, useQueryClient } from '@tanstack/react-query'
import { asMaybe } from 'cleaners'
import type { EdgeLogType } from 'edge-core-js'
import {
  disableTouchId,
  enableTouchId,
  getSupportedBiometryType,
  isTouchEnabled
} from 'edge-login-ui-rn'
import * as React from 'react'
import { Appearance, InteractionManager, Platform } from 'react-native'
import { check } from 'react-native-permissions'
import { sprintf } from 'sprintf-js'

import { showBackupModal } from '../../actions/BackupModalActions'
import {
  getDeviceSettings,
  writeDisableAnimations,
  writeForceLightAccountCreate,
  writeSlidersAsButtons,
  writeThemeMode
} from '../../actions/DeviceSettingsActions'
import {
  setDeveloperModeOn,
  setSpamFilterOn
} from '../../actions/LocalSettingsActions'
import { showClearLogsModal, showSendLogsModal } from '../../actions/LogActions'
import { logoutRequest } from '../../actions/LoginActions'
import {
  setAutoLogoutTimeInSecondsRequest,
  showReEnableOtpModal,
  showUnlockSettingsModal
} from '../../actions/SettingsActions'
import { CONFIG } from '../../config'
import { useAsyncEffect } from '../../hooks/useAsyncEffect'
import { useHandler } from '../../hooks/useHandler'
import { useWatch } from '../../hooks/useWatch'
import { lstrings } from '../../locales/strings'
import { permissionNames } from '../../reducers/PermissionsReducer'
import { getDefaultFiat } from '../../selectors/SettingsSelectors'
import { config } from '../../theme/appConfig'
import { useState } from '../../types/reactHooks'
import { useDispatch, useSelector } from '../../types/reactRedux'
import type { EdgeAppSceneProps, NavigationBase } from '../../types/routerTypes'
import type { ThemeMode } from '../../types/types'
import { secondsToDisplay } from '../../util/displayTime'
import { getMigrateWalletItemList } from '../../util/getMigrateWalletItemList'
import { getDisplayUsername, removeIsoPrefix } from '../../util/utils'
import { ButtonsView } from '../buttons/ButtonsView'
import { EdgeCard } from '../cards/EdgeCard'
import { SceneWrapper } from '../common/SceneWrapper'
import { TextDropdown } from '../common/TextDropdown'
import { SectionView } from '../layout/SectionView'
import { AutoLogoutModal } from '../modals/AutoLogoutModal'
import { ConfirmContinueModal } from '../modals/ConfirmContinueModal'
import { RadioListModal } from '../modals/RadioListModal'
import { TextInputModal } from '../modals/TextInputModal'
import { Airship, showDevError, showError } from '../services/AirshipInstance'
import {
  hasContactsAccess,
  requestContactsPermission
} from '../services/PermissionsManager'
import { changeTheme, useTheme } from '../services/ThemeContext'
import { SettingsHeaderRow } from '../settings/SettingsHeaderRow'
import { SettingsLabelRow } from '../settings/SettingsLabelRow'
import { SettingsSwitchRow } from '../settings/SettingsSwitchRow'
import { SettingsTappableRow } from '../settings/SettingsTappableRow'
import { asPrivateNetworkingSetting } from '../themed/MaybePrivateNetworkingSetting'
import { VectorIcon } from '../themed/VectorIcon'

type Props = EdgeAppSceneProps<'settingsOverview'>

// Shared query key so the query definition and the optimistic cache update
// can never drift apart.
const biometricStateQueryKey = (accountId: string): [string, string] => [
  'biometricState',
  accountId
]

export const SettingsScene: React.FC<Props> = props => {
  const { navigation } = props
  const theme = useTheme()
  const dispatch = useDispatch()

  const autoLogoutTimeInSeconds = useSelector(
    state => state.ui.settings.autoLogoutTimeInSeconds
  )
  const defaultFiat = useSelector(state => getDefaultFiat(state))
  const developerModeOn = useSelector(
    state => state.ui.settings.developerModeOn
  )
  const isLocked = useSelector(state => state.ui.settings.changesLocked)
  const spamFilterOn = useSelector(state => state.ui.settings.spamFilterOn)

  const account = useSelector(state => state.core.account)

  const queryClient = useQueryClient()

  // Load biometric state locally (not from Redux). The toggle renders
  // directly off this query so its on-screen value can never diverge from the
  // cache; handleUpdateTouchId keeps the cache correct via an optimistic
  // setQueryData.
  const { data: biometricState } = useQuery({
    queryKey: biometricStateQueryKey(account.id),
    queryFn: async () => {
      const [touchEnabled, supportedType] = await Promise.all([
        isTouchEnabled(account),
        getSupportedBiometryType()
      ])
      return {
        isTouchEnabled: touchEnabled,
        isTouchSupported: supportedType !== false,
        biometryType: supportedType
      }
    },
    enabled: account != null
  })

  const supportsTouchId = biometricState?.isTouchSupported ?? false
  const username = useWatch(account, 'username')
  const allKeys = useWatch(account, 'allKeys')
  const hasRestoreWallets =
    allKeys != null &&
    allKeys.filter(key => key.archived || key.deleted).length > 0

  const currencyWallets = useWatch(account, 'currencyWallets')
  const hasMigrateWallets = React.useMemo(
    () => getMigrateWalletItemList(currencyWallets).length > 0,
    [currencyWallets]
  )

  const context = useSelector(state => state.core.context)
  const logSettings = useWatch(context, 'logSettings')

  // Load pin login state locally (not from Redux) and make it mutable
  const [pinLoginEnabled, setPinLoginEnabled] = React.useState<boolean>(
    () =>
      context?.localUsers?.some(
        userInfo =>
          userInfo.loginId === account.rootLoginId && userInfo.pinLoginEnabled
      ) ?? false
  )

  const [localContactPermissionOn, setLocalContactsPermissionOn] =
    React.useState(false)
  const [themeMode, setThemeMode] = useState<ThemeMode>(
    getDeviceSettings().themeMode
  )
  const [defaultLogLevel, setDefaultLogLevel] = React.useState<
    EdgeLogType | 'silent'
  >(logSettings.defaultLogLevel)
  const [disableAnim, setDisableAnim] = useState<boolean>(
    getDeviceSettings().disableAnimations
  )
  const [forceLightAccountCreate, setForceLightAccountCreate] =
    useState<boolean>(getDeviceSettings().forceLightAccountCreate)
  const [slidersAsButtons, setSlidersAsButtons] = useState<boolean>(
    getDeviceSettings().slidersAsButtons
  )
  const [touchIdText, setTouchIdText] = React.useState<string>(
    lstrings.settings_button_use_touchID
  )
  const [validatedPassword, setValidatedPassword] = React.useState<string>()

  const iconSize = theme.rem(1.25)
  const isLightAccount = username == null
  const displayUsername = getDisplayUsername(account.rootLoginId, username)

  const autoLogout = secondsToDisplay(autoLogoutTimeInSeconds)
  const timeStrings = {
    seconds: lstrings.settings_seconds,
    minutes: lstrings.settings_minutes,
    hours: lstrings.settings_hours,
    days: lstrings.settings_days
  }
  const autoLogoutRightText =
    autoLogout.value === 0
      ? lstrings.string_disable
      : `${autoLogout.value} ${timeStrings[autoLogout.measurement]}`

  const handleUpgrade = useHandler(async () => {
    await showBackupModal({ navigation: navigation as NavigationBase })
  })

  /**
   * Prompts for the password and returns it once validated.
   * `showUnlockSettingsModal` unlocks the settings on success.
   */
  const unlockSettings = async (): Promise<string | undefined> => {
    const password = await handleShowUnlockSettingsModal().catch(
      (error: unknown) => {
        showError(error)
        return undefined
      }
    )
    setValidatedPassword(password)
    return password
  }

  const handleLockUnlock = useHandler(async () => {
    if (!isLocked) {
      dispatch({
        type: 'UI/SETTINGS/SET_SETTINGS_LOCK',
        data: true
      })
      setValidatedPassword(undefined)
    } else {
      await unlockSettings()
    }
  })

  /** Returns true if the settings are locked. Otherwise false if they're unlocked. */
  const hasLock = async (): Promise<boolean> => {
    if (!isLocked) return false
    return (await unlockSettings()) == null
  }

  const handleUpdateTouchId = useHandler(async () => {
    if (biometricState == null) return
    const newValue = !biometricState.isTouchEnabled
    const queryKey = biometricStateQueryKey(account.id)
    // Cancel any in-flight refetch first: a background fetch started on mount
    // reads the pre-toggle keychain value, and if it resolves after we persist
    // it would clobber the cache back to the old state and flip the switch.
    await queryClient.cancelQueries({ queryKey })
    // Optimistically flip the cache so the toggle (which renders off the
    // query) updates immediately and stays correct when Settings is left and
    // re-entered. Without this the cached value stays stale and re-entry shows
    // the previous state.
    queryClient.setQueryData(queryKey, {
      ...biometricState,
      isTouchEnabled: newValue
    })
    try {
      if (newValue) {
        await enableTouchId(account)
      } else {
        await disableTouchId(account)
      }
    } catch (error: unknown) {
      // Revert the optimistic update on failure.
      queryClient.setQueryData(queryKey, {
        ...biometricState,
        isTouchEnabled: !newValue
      })
      showError(error)
    }
  })

  const handleClearLogs = useHandler(async () => {
    await dispatch(showClearLogsModal())
  })

  const handleSendLogs = useHandler(async () => {
    await dispatch(showSendLogsModal())
  })

  const handleTogglePinLoginEnabled = useHandler(async () => {
    const newValue = !pinLoginEnabled
    setPinLoginEnabled(newValue)
    try {
      await account.changePin({ enableLogin: newValue })
    } catch (error: unknown) {
      // Revert on error
      setPinLoginEnabled(!newValue)
      showError(error)
    }
  })

  // Apply the correct theme based on mode and system preference
  // Deferred to avoid "Cannot update a component while rendering" errors

  // Note: System theme change listener is registered globally in app.ts
  const applyTheme = React.useCallback((mode: ThemeMode) => {
    InteractionManager.runAfterInteractions(() => {
      if (mode === 'system') {
        const systemIsDark = Appearance.getColorScheme() === 'dark'
        changeTheme(systemIsDark ? config.darkTheme : config.lightTheme)
      } else {
        changeTheme(mode === 'light' ? config.lightTheme : config.darkTheme)
      }
    })
  }, [])

  const handleSelectTheme = useHandler(async () => {
    const themeModeLabels: Record<ThemeMode, string> = {
      light: lstrings.settings_theme_light,
      dark: lstrings.settings_theme_dark,
      system: lstrings.settings_theme_system
    }

    const items = (['light', 'dark', 'system'] as ThemeMode[]).map(mode => ({
      icon: null,
      name: themeModeLabels[mode],
      value: mode,
      testKey: mode
    }))

    // Rows carry the mode as their value, so the modal matches `selected`
    // against it and resolves with it:
    const result = await Airship.show<string | undefined>(bridge => (
      <RadioListModal
        bridge={bridge}
        title={lstrings.settings_theme}
        items={items}
        selected={themeMode}
      />
    ))

    const newMode = items.find(item => item.value === result)?.value
    if (newMode != null && newMode !== themeMode) {
      setThemeMode(newMode)
      applyTheme(newMode)
      await writeThemeMode(newMode)
    }
  })

  const handleSetAutoLogoutTime = useHandler(async () => {
    const newAutoLogoutTimeInSeconds = await Airship.show<number | undefined>(
      bridge => (
        <AutoLogoutModal
          autoLogoutTimeInSeconds={autoLogoutTimeInSeconds}
          bridge={bridge}
        />
      )
    )
    if (typeof newAutoLogoutTimeInSeconds === 'number') {
      await dispatch(
        setAutoLogoutTimeInSecondsRequest(newAutoLogoutTimeInSeconds)
      )
    }
  })

  const handleDefaultFiat = useHandler(() => {
    navigation.navigate('defaultFiatSetting')
  })

  const handleShowRestoreWalletsModal = useHandler(async () => {
    navigation.navigate('walletRestore')
  })

  const handleShowUnlockSettingsModal = useHandler(async () => {
    return await dispatch(showUnlockSettingsModal())
  })

  const handleToggleDisableAnimations = useHandler(async () => {
    const newDisableAnim = !disableAnim
    setDisableAnim(newDisableAnim)
    await writeDisableAnimations(newDisableAnim)
  })

  const handleToggleSpamFilter = useHandler(async () => {
    await dispatch(setSpamFilterOn(!spamFilterOn))
  })

  const handleChangePassword = useHandler(async (): Promise<void> => {
    if (await hasLock()) return
    navigation.navigate('changePassword')
  })

  const handleChangePin = useHandler(async (): Promise<void> => {
    if (await hasLock()) return
    navigation.navigate('changePin')
  })

  const handleChangeUsername = useHandler(async (): Promise<void> => {
    // A remounted scene can be unlocked without holding the password, and the
    // held password goes stale if the password changes while this scene stays
    // mounted. Renaming rebuilds the login from the value passed here, and a
    // stale value would restore the old password. This prompts whenever the
    // settings show locked or the held password is missing or stale.
    const isCurrent =
      !isLocked &&
      validatedPassword != null &&
      (await account.checkPassword(validatedPassword))
    const password = isCurrent ? validatedPassword : await unlockSettings()
    if (password == null) return

    navigation.navigate('changeUsername', { password })
  })

  const handleChangeOtp = useHandler(async (): Promise<void> => {
    if (await hasLock()) return
    navigation.navigate('otpSetup')
  })

  const handleChangeRecovery = useHandler(async (): Promise<void> => {
    if (await hasLock()) return
    navigation.navigate('passwordRecovery')
  })

  const handleDeleteAccount = useHandler(async () => {
    if (await hasLock()) return

    const approveDelete = await Airship.show<boolean>(bridge => (
      <ConfirmContinueModal
        bridge={bridge}
        body={sprintf(
          lstrings.delete_account_body,
          config.appName,
          config.supportSite
        )}
        title={lstrings.delete_account_title}
        isSkippable
        warning
      />
    ))

    if (!approveDelete) return

    const { username, rootLoginId } = account
    await Airship.show<string | undefined>(bridge => (
      <TextInputModal
        bridge={bridge}
        submitLabel={lstrings.string_delete}
        message={sprintf(lstrings.delete_account_verification_body, username)}
        title={lstrings.delete_account_title}
        warning
        autoCorrect={false}
        autoCapitalize="none"
        onSubmit={async text => {
          if (text !== username)
            return lstrings.delete_account_verification_error
          await account.deleteRemoteAccount()
          await dispatch(logoutRequest(navigation as NavigationBase))
          await context.forgetAccount(rootLoginId)
          Airship.show(bridge => (
            <TextDropdown
              bridge={bridge}
              message={sprintf(lstrings.delete_account_feedback, username)}
            />
          )).catch((error: unknown) => {
            showDevError(error)
          })
          return true
        }}
      />
    ))
  })

  const handleDuressMode = useHandler(async () => {
    if (await hasLock()) return
    navigation.navigate('duressModeSetting')
  })

  const handleExchangeSettings = useHandler((): void => {
    navigation.navigate('swapSettings')
  })

  const handleOpenDebugSettings = useHandler((): void => {
    navigation.navigate('debugSettings')
  })

  const handleSpendingLimits = useHandler(async (): Promise<void> => {
    if (await hasLock()) return
    navigation.navigate('spendingLimits')
  })

  const handleTermsOfService = useHandler(() => {
    navigation.navigate('webView', {
      title: lstrings.title_terms_of_service,
      uri: config.termsOfServiceSite
    })
  })

  const handleToggleContactsPermission = useHandler(async () => {
    setLocalContactsPermissionOn(
      await requestContactsPermission(!localContactPermissionOn)
    )
  })

  const handleNotificationSettings = useHandler(() => {
    navigation.navigate('notificationSettings')
  })

  const handlePromotionSettings = useHandler(() => {
    navigation.navigate('promotionSettings')
  })

  const handleToggleVerboseLogging = useHandler(() => {
    const newDefaultLogLevel = defaultLogLevel === 'info' ? 'warn' : 'info'
    setDefaultLogLevel(newDefaultLogLevel)
    context
      .changeLogSettings({
        defaultLogLevel: newDefaultLogLevel,
        sources: {}
      })
      .catch((error: unknown) => {
        showError(error)
      })
  })

  // Developer settings:
  const handleToggleDeveloperMode = useHandler(async () => {
    await dispatch(setDeveloperModeOn(!developerModeOn))
  })
  const handleToggleForceLightAccountCreate = useHandler(async () => {
    setForceLightAccountCreate(!forceLightAccountCreate)
    await writeForceLightAccountCreate(!forceLightAccountCreate)
  })
  const handleToggleSlidersAsButtons = useHandler(async () => {
    setSlidersAsButtons(!slidersAsButtons)
    await writeSlidersAsButtons(!slidersAsButtons)
  })

  useAsyncEffect(
    async () => {
      const currentContactsPermission = await check(permissionNames.contacts)
      setLocalContactsPermissionOn(hasContactsAccess(currentContactsPermission))
    },
    [],
    'SettingsScene'
  )

  // Update biometry text based on loaded biometry type
  React.useEffect(() => {
    if (biometricState == null) return

    if (Platform.OS === 'ios') {
      switch (biometricState.biometryType) {
        case 'FaceID':
          setTouchIdText(lstrings.settings_button_use_faceID)
          break
        case 'TouchID':
          setTouchIdText(lstrings.settings_button_use_touchID)
          break
        case false:
          break
      }
    } else {
      setTouchIdText(lstrings.settings_button_use_biometric)
    }
  }, [biometricState])

  // Watch for logSettings changes
  React.useEffect(() => {
    const cleanup = context.watch('logSettings', logSettings => {
      setDefaultLogLevel(logSettings.defaultLogLevel)
    })

    return () => {
      if (cleanup != null) cleanup()
    }
  }, [context])

  // Show a modal if we have a pending OTP resent when we enter the scene:
  React.useEffect(() => {
    return navigation.addListener('focus', () => {
      if (account.otpResetDate != null) {
        showReEnableOtpModal(account).catch((error: unknown) => {
          showError(error)
        })
      }
    })
  }, [account, navigation])

  // Get list of pluginIds that support network privacy
  const supportedPluginIds = React.useMemo(() => {
    return Object.keys(account.currencyConfig).filter(pluginId => {
      const config = account.currencyConfig[pluginId]
      const defaultSetting = asMaybe(asPrivateNetworkingSetting)(
        config.currencyInfo.defaultSettings
      )
      return defaultSetting != null
    })
  }, [account.currencyConfig])

  return (
    <SceneWrapper scroll>
      <SectionView extendRight marginRem={0.5}>
        <>
          <SettingsHeaderRow
            icon={
              <VectorIcon
                color={theme.icon}
                font="FontAwesome"
                name="user-o"
                size={iconSize}
              />
            }
            label={`${lstrings.settings_account_title_cap}: ${displayUsername}`}
            testID="settings.accountHeader"
          />
          {isLightAccount ? (
            <EdgeCard>
              <SettingsTappableRow
                label={lstrings.backup_account}
                onPress={handleUpgrade}
                testID="settings.backupAccountRow"
              />
            </EdgeCard>
          ) : (
            <EdgeCard sections>
              <SettingsTappableRow
                action={isLocked ? 'lock' : 'unlock'}
                label={
                  isLocked
                    ? lstrings.settings_button_unlock_settings
                    : lstrings.settings_button_lock_settings
                }
                onPress={handleLockUnlock}
                testID="settings.lockUnlockRow"
              />
              <SettingsTappableRow
                disabled={isLocked}
                label={lstrings.settings_button_change_password}
                onPress={handleChangePassword}
                testID="settings.changePasswordRow"
              />
              <SettingsTappableRow
                disabled={isLocked}
                label={lstrings.settings_button_pin}
                onPress={handleChangePin}
                testID="settings.changePinRow"
              />
              <SettingsTappableRow
                disabled={isLocked}
                label={lstrings.settings_button_change_username}
                onPress={handleChangeUsername}
                testID="settings.changeUsernameRow"
              />
              <SettingsTappableRow
                disabled={isLocked}
                label={lstrings.settings_button_setup_two_factor}
                onPress={handleChangeOtp}
                testID="settings.twoFactorRow"
              />
              <SettingsTappableRow
                disabled={isLocked}
                label={lstrings.settings_button_password_recovery}
                onPress={handleChangeRecovery}
                testID="settings.passwordRecoveryRow"
              />
              <SettingsTappableRow
                disabled={isLocked}
                label={lstrings.spending_limits}
                onPress={handleSpendingLimits}
                testID="settings.spendingLimitsRow"
              />
              <SettingsTappableRow
                disabled={isLocked}
                label={lstrings.title_duress_mode}
                onPress={handleDuressMode}
                testID="settings.duressModeRow"
              />
              <SettingsTappableRow
                disabled={isLocked}
                dangerous
                label={lstrings.delete_account_title}
                onPress={handleDeleteAccount}
                testID="settings.deleteAccountRow"
              />
            </EdgeCard>
          )}
        </>
        <>
          <SettingsHeaderRow
            icon={
              <VectorIcon
                color={theme.icon}
                font="Ionicons"
                name="options"
                size={iconSize}
              />
            }
            label={lstrings.settings_options_title_cap}
            testID="settings.optionsHeader"
          />
          <EdgeCard sections>
            {supportedPluginIds.length > 0 ? (
              <SettingsTappableRow
                label={lstrings.settings_privacy_settings}
                onPress={() => {
                  navigation.push('privacySettings')
                }}
                testID="settings.privacyRow"
              />
            ) : null}
            {config.disableSwaps !== true ? (
              <SettingsTappableRow
                label={lstrings.settings_exchange_settings}
                onPress={handleExchangeSettings}
                testID="settings.swapSettingsRow"
              />
            ) : null}
            <SettingsLabelRow
              right={autoLogoutRightText}
              label={lstrings.settings_title_auto_logoff}
              onPress={handleSetAutoLogoutTime}
              testID="settings.autoLogoffRow"
            />
            <SettingsLabelRow
              right={removeIsoPrefix(defaultFiat)}
              label={lstrings.settings_title_currency}
              onPress={handleDefaultFiat}
              testID="settings.defaultFiatRow"
            />

            {!isLightAccount ? (
              <SettingsSwitchRow
                key="pinRelogin"
                label={lstrings.settings_title_pin_login}
                value={pinLoginEnabled}
                onPress={handleTogglePinLoginEnabled}
                testID="settings.pinLoginRow"
              />
            ) : null}
            {supportsTouchId && !isLightAccount && biometricState != null ? (
              <SettingsSwitchRow
                key="useTouchID"
                label={touchIdText}
                value={biometricState.isTouchEnabled}
                onPress={handleUpdateTouchId}
                testID="settings.biometricLoginRow"
              />
            ) : null}

            <SettingsSwitchRow
              label={lstrings.settings_button_contacts_access_permission}
              value={localContactPermissionOn ?? false}
              onPress={handleToggleContactsPermission}
              testID="settings.contactsAccessRow"
            />
            <SettingsSwitchRow
              key="spamFilter"
              label={lstrings.settings_hide_spam_transactions}
              value={spamFilterOn}
              onPress={handleToggleSpamFilter}
              testID="settings.hideSpamTransactionsRow"
            />
            <SettingsTappableRow
              label={lstrings.settings_notifications}
              onPress={handleNotificationSettings}
              testID="settings.notificationsRow"
            />
            <SettingsTappableRow
              label={lstrings.settings_asset_settings}
              onPress={() => {
                navigation.push('assetSettings')
              }}
              testID="settings.assetSettingsRow"
            />
            <SettingsTappableRow
              label={lstrings.title_promotion_settings}
              onPress={handlePromotionSettings}
              testID="settings.promotionsRow"
            />

            <SettingsSwitchRow
              key="disableAnim"
              label={lstrings.button_disable_animations}
              value={disableAnim}
              onPress={handleToggleDisableAnimations}
              testID="settings.disableAnimationsRow"
            />
            <SettingsTappableRow
              label={lstrings.restore_wallets_modal_title}
              onPress={
                hasRestoreWallets ? handleShowRestoreWalletsModal : undefined
              }
              disabled={!hasRestoreWallets}
              testID="settings.restoreWalletsRow"
            />
            <SettingsTappableRow
              label={lstrings.migrate_wallets_title}
              onPress={
                hasMigrateWallets
                  ? () => {
                      navigation.push('migrateWalletSelectCrypto', {})
                    }
                  : undefined
              }
              disabled={!hasMigrateWallets}
              testID="settings.migrateWalletsRow"
            />
            <SettingsTappableRow
              label={lstrings.title_terms_of_service}
              onPress={handleTermsOfService}
              testID="settings.termsOfServiceRow"
            />
            <SettingsSwitchRow
              key="verboseLogging"
              label={lstrings.settings_verbose_logging}
              value={defaultLogLevel === 'info'}
              onPress={handleToggleVerboseLogging}
              testID="settings.verboseLoggingRow"
            />
          </EdgeCard>
        </>
        {CONFIG.ALLOW_DEVELOPER_MODE && (
          <EdgeCard sections>
            <SettingsSwitchRow
              key="developerMode"
              label={lstrings.settings_developer_mode}
              value={developerModeOn}
              onPress={handleToggleDeveloperMode}
              testID="settings.developerModeRow"
            />

            {developerModeOn && (
              <SettingsSwitchRow
                key="forceLightAccount"
                label={lstrings.settings_developer_options_force_la}
                value={forceLightAccountCreate}
                onPress={handleToggleForceLightAccountCreate}
                testID="settings.forceLightAccountRow"
              />
            )}
            {developerModeOn && (
              <SettingsSwitchRow
                key="slidersAsButtons"
                label={lstrings.settings_developer_options_sliders_as_buttons}
                value={slidersAsButtons}
                onPress={handleToggleSlidersAsButtons}
                testID="settings.slidersAsButtonsRow"
              />
            )}
            {developerModeOn && (
              <SettingsLabelRow
                right={
                  themeMode === 'light'
                    ? lstrings.settings_theme_light
                    : themeMode === 'dark'
                    ? lstrings.settings_theme_dark
                    : lstrings.settings_theme_system
                }
                label={lstrings.settings_theme}
                onPress={handleSelectTheme}
                testID="settings.themeRow"
              />
            )}
            {developerModeOn && (
              <SettingsTappableRow
                label={lstrings.gift_card_account_info_title}
                onPress={() => {
                  navigation.navigate('giftCardAccountInfo', {})
                }}
                testID="settings.giftCardAccountInfoRow"
              />
            )}
            {developerModeOn && (
              <SettingsTappableRow
                label={lstrings.settings_debug_title}
                onPress={handleOpenDebugSettings}
                testID="settings.debugRow"
              />
            )}
          </EdgeCard>
        )}
      </SectionView>
      <ButtonsView
        layout="column"
        primary={{
          onPress: handleSendLogs,
          label: lstrings.settings_button_export_logs
        }}
        secondary={{
          onPress: handleClearLogs,
          label: lstrings.settings_button_clear_logs
        }}
      />
    </SceneWrapper>
  )
}
