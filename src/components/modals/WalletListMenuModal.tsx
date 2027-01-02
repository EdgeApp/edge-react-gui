import type {
  EdgeAccount,
  EdgeCurrencyInfo,
  EdgeCurrencyWallet,
  EdgeTokenId
} from 'edge-core-js'
import React from 'react'
import { ActivityIndicator, View } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { getDeviceSettings } from '../../actions/DeviceSettingsActions'
import {
  walletListMenuAction,
  type WalletListMenuKey
} from '../../actions/WalletListMenuActions'
import { Fontello } from '../../assets/vector'
import {
  isUtxoPluginId,
  SPECIAL_CURRENCY_INFO
} from '../../constants/WalletAndCurrencyConstants'
import { useAsyncEffect } from '../../hooks/useAsyncEffect'
import { useHandler } from '../../hooks/useHandler'
import { useWatch } from '../../hooks/useWatch'
import { lstrings } from '../../locales/strings'
import { useDispatch, useSelector } from '../../types/reactRedux'
import type { WalletsTabSceneProps } from '../../types/routerTypes'
import {
  getCurrencyCode,
  isKeysOnlyPlugin
} from '../../util/CurrencyInfoHelpers'
import { getWalletName } from '../../util/CurrencyWalletHelpers'
import { AnimatedHeight } from '../common/AnimatedHeight'
import { CrossFade } from '../common/CrossFade'
import {
  DEFAULT_ANIMATION_DURATION_MS,
  EdgeAnim,
  fadeIn
} from '../common/EdgeAnim'
import { EdgeTouchableOpacity } from '../common/EdgeTouchableOpacity'
import { CryptoIcon } from '../icons/CryptoIcon'
import { showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { UnscaledText } from '../text/UnscaledText'
import { ModalTitle } from '../themed/ModalParts'
import { VectorIcon } from '../themed/VectorIcon'
import { EdgeModal } from './EdgeModal'

interface Option {
  value: WalletListMenuKey
  label: string
}

interface Props {
  bridge: AirshipBridge<void>
  navigation: WalletsTabSceneProps<'walletList' | 'walletDetails'>['navigation']

  // Wallet identity:
  tokenId: EdgeTokenId
  walletId: string
}

const icons: Record<string, string> = {
  delete: 'warning',
  exportWalletTransactions: 'export',
  getRawKeys: 'lock',
  getSeed: 'key',
  goToParent: 'upcircleo',
  manageTokens: 'plus',
  rawDelete: 'warning',
  signMessage: 'edit',
  walletSettings: 'control-panel-settings',
  resync: 'sync',
  split: 'arrowsalt',
  togglePause: 'pause',
  viewInExplorer: 'earth',
  viewPrivateViewKey: 'eye',
  viewXPub: 'eye'
}

const PRIVACY_PLUGIN_IDS = ['monero', 'piratechain', 'zcash', 'zano']

/**
 * Customizes which coins get which options on the wallet list scene.
 */
export const WALLET_LIST_MENU: Array<{
  pluginIds?: string[]
  label: string
  value: WalletListMenuKey
}> = [
  {
    label: lstrings.wallet_settings_title,
    value: 'walletSettings'
  },
  {
    label: lstrings.string_resync,
    value: 'resync'
  },
  {
    label: lstrings.fragment_wallets_export_transactions,
    value: 'exportWalletTransactions'
  },
  {
    label: lstrings.fragment_wallets_view_in_explorer,
    value: 'viewInExplorer'
  },
  {
    label: lstrings.string_master_private_key,
    value: 'getSeed'
  },
  {
    label: lstrings.string_add_edit_tokens,
    value: 'manageTokens'
  },
  {
    pluginIds: [
      'bitcoincash',
      'bitcoinsv',
      'bitcoin',
      'bitcoingold',
      'dash',
      'digibyte',
      'dogecoin',
      'eboost',
      'eos',
      'zcoin',
      'feathercoin',
      'groestlcoin',
      'litecoin',
      'qtum',
      'ravencoin',
      'smartcash',
      'bitcointestnet',
      'bitcointestnet4',
      'telos',
      'ufo',
      'vertcoin',
      'wax',
      'ecashbitcoin',
      'ecashbitcoinbetanet'
    ],
    label: lstrings.fragment_wallets_view_xpub,
    value: 'viewXPub'
  },
  {
    pluginIds: [
      'badcoin',
      'bitcoin',
      'bitcoincash',
      'bitcoincashtestnet',
      'bitcoingold',
      'bitcoingoldtestnet',
      'bitcoinsv',
      'bitcointestnet',
      'bitcointestnet4',
      'dash',
      'digibyte',
      'dogecoin',
      'eboost',
      'ecash',
      'ecashbitcoin',
      'ecashbitcoinbetanet',
      'feathercoin',
      'groestlcoin',
      'litecoin',
      'pivx',
      'qtum',
      'ravencoin',
      'smartcash',
      'ufo',
      'vertcoin',
      'zcoin'
    ],
    label: lstrings.fragment_wallets_sign_message,
    value: 'signMessage'
  },
  {
    pluginIds: PRIVACY_PLUGIN_IDS,
    label: lstrings.fragment_wallets_view_private_view_key,
    value: 'viewPrivateViewKey'
  },
  {
    label: lstrings.string_get_raw_keys,
    value: 'getRawKeys'
  },
  {
    label: lstrings.fragment_wallets_split_wallet,
    value: 'split'
  },
  {
    label: lstrings.string_archive_wallet,
    value: 'delete'
  }
]

export const WalletListMenuModal: React.FC<Props> = props => {
  const { bridge, tokenId, navigation, walletId } = props

  const dispatch = useDispatch()
  const account = useSelector(state => state.core.account)
  const pausedWallets = useSelector(
    state => state.ui.settings.userPausedWalletsSet
  )
  const developerModeOn = useSelector(
    state => state.ui.settings.developerModeOn
  )

  const wallet = useWatch(account, 'currencyWallets')[walletId]

  // The menu keeps the options it opened with. An action such as pausing
  // changes what they depend on while the menu is still closing:
  const [options] = React.useState<Option[]>(() =>
    getMenuOptions({
      account,
      developerModeOn,
      isPaused: pausedWallets?.has(walletId),
      tokenId,
      wallet
    })
  )
  // The split types take a moment to find, so that option can arrive late:
  const [splitPluginIds, setSplitPluginIds] = React.useState<string[]>([])
  const [loadingOption, setLoadingOption] =
    React.useState<WalletListMenuKey | null>(null)

  const theme = useTheme()
  const styles = getStyles(theme)

  const handleCancel = (): void => {
    props.bridge.resolve()
  }

  const optionAction = useHandler(async (option: WalletListMenuKey) => {
    if (loadingOption != null) return // Prevent multiple actions

    setLoadingOption(option)
    try {
      await dispatch(
        walletListMenuAction(
          navigation,
          walletId,
          option,
          tokenId,
          splitPluginIds
        )
      )
      bridge.resolve()
    } catch (error) {
      setLoadingOption(null)
      showError(error)
    }
  })

  useAsyncEffect(
    async () => {
      if (wallet == null || tokenId != null) return

      const splitTypes = await account.listSplittableWalletTypes(wallet.id)
      const splitPluginIds: string[] = []
      for (const splitType of splitTypes) {
        const pluginId = Object.keys(account.currencyConfig).find(
          pluginId =>
            account.currencyConfig[pluginId].currencyInfo.walletType ===
            splitType
        )
        if (pluginId == null) continue
        if (SPECIAL_CURRENCY_INFO[pluginId]?.isSplittingDisabled === true)
          continue
        splitPluginIds.push(pluginId)
      }
      setSplitPluginIds(splitPluginIds)
    },
    [],
    'WalletListMenuModal'
  )

  return (
    <EdgeModal
      bridge={bridge}
      title={
        wallet == null ? null : (
          <View>
            <ModalTitle paddingRem={[0, 0, 0.5]}>
              {getWalletName(wallet)}
            </ModalTitle>
            <View style={styles.row}>
              <CryptoIcon
                marginRem={[0, 0, 0, 0.5]}
                sizeRem={1}
                tokenId={tokenId}
                pluginId={wallet.currencyInfo.pluginId}
              />
              <ModalTitle>{getCurrencyCode(wallet, tokenId)}</ModalTitle>
            </View>
          </View>
        )
      }
      onCancel={handleCancel}
      scroll
    >
      <AnimatedHeight>
        {options.map(({ label, value }) =>
          value === 'split' && splitPluginIds.length <= 0 ? null : (
            <EdgeAnim
              key={value}
              enter={value === 'split' ? fadeIn : undefined}
            >
              <WalletListMenuRow
                isDisabled={loadingOption != null && loadingOption !== value}
                isLoading={loadingOption === value}
                label={label}
                value={value}
                onPress={optionAction}
              />
            </EdgeAnim>
          )
        )}
      </AnimatedHeight>
    </EdgeModal>
  )
}

interface RowProps extends Option {
  isDisabled: boolean
  isLoading: boolean
  onPress: (value: WalletListMenuKey) => Promise<void>
}

const WalletListMenuRow: React.FC<RowProps> = props => {
  const { isDisabled, isLoading, label, value, onPress } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  const warningStyle = value === 'delete' ? styles.warningColor : undefined

  const opacity = useSharedValue(1)
  React.useEffect(() => {
    opacity.value = withTiming(isDisabled ? 0.5 : 1, {
      duration: getDeviceSettings().disableAnimations
        ? 0
        : DEFAULT_ANIMATION_DURATION_MS
    })
  }, [isDisabled, opacity])
  const opacityStyle = useAnimatedStyle(() => ({ opacity: opacity.value }))

  const handlePress = useHandler(async () => {
    await onPress(value)
  })

  return (
    <Animated.View style={opacityStyle}>
      <EdgeTouchableOpacity
        testID={`walletListMenu.${value}`}
        onPress={handlePress}
        style={styles.row}
        disabled={isDisabled}
      >
        <View style={styles.optionIconFrame}>
          <CrossFade
            activeKey={isLoading ? 'spinner' : 'icon'}
            duration={DEFAULT_ANIMATION_DURATION_MS}
          >
            <View key="icon" style={styles.optionIconCenter}>
              {value === 'walletSettings' ? (
                // Special case for the settings gear to keep it consistent
                // with our side menu.
                // We eventually will move to using our own custom icons for
                // all icons instead of picking from different RN vector icon
                // packs
                <Fontello
                  name={icons[value]}
                  style={styles.optionIcon}
                  size={theme.rem(1)}
                />
              ) : (
                <VectorIcon
                  color={theme.primaryText}
                  font="AntDesign"
                  name={icons[value]} // for split keys like splitBCH, splitETH, etc.
                  size={theme.rem(1)}
                  style={[styles.optionIcon, warningStyle]}
                />
              )}
            </View>
            <View key="spinner" style={styles.optionIconCenter}>
              <ActivityIndicator size="small" color={theme.primaryText} />
            </View>
          </CrossFade>
        </View>
        <UnscaledText style={[styles.optionText, warningStyle]}>
          {label}
        </UnscaledText>
      </EdgeTouchableOpacity>
    </Animated.View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  row: {
    alignItems: 'center',
    flexDirection: 'row'
  },
  optionIcon: {
    color: theme.primaryText
  },
  optionIconCenter: {
    alignItems: 'center',
    flex: 1,
    justifyContent: 'center'
  },
  optionIconFrame: {
    height: theme.rem(1),
    margin: theme.rem(0.5),
    width: theme.rem(1)
  },
  optionText: {
    color: theme.primaryText,
    fontFamily: theme.fontFaceDefault,
    fontSize: theme.rem(1),
    margin: theme.rem(0.5)
  },
  warningColor: {
    color: theme.warningText
  }
}))

interface MenuOptionInputs {
  account: EdgeAccount
  developerModeOn: boolean
  /** Undefined until the paused wallets are known */
  isPaused: boolean | undefined
  tokenId: EdgeTokenId
  /** Undefined if the wallet has not loaded */
  wallet: EdgeCurrencyWallet | undefined
}

/**
 * Lists the options for a wallet or token. This includes `split`, which the
 * menu only draws once it knows the wallet can split.
 */
function getMenuOptions(inputs: MenuOptionInputs): Option[] {
  const { account, developerModeOn, isPaused, tokenId, wallet } = inputs

  if (wallet == null) {
    return [
      { label: lstrings.string_get_raw_keys, value: 'getRawKeys' },
      { label: lstrings.string_archive_wallet, value: 'rawDelete' }
    ]
  }

  const { pluginId } = wallet.currencyInfo
  const hasExplorer = canViewInExplorer(wallet.currencyInfo)

  if (tokenId != null) {
    const out: Option[] = [
      { label: lstrings.go_to_parent_wallet, value: 'goToParent' },
      { label: lstrings.string_resync, value: 'resync' },
      {
        label: lstrings.fragment_wallets_export_transactions,
        value: 'exportWalletTransactions'
      }
    ]
    if (hasExplorer) {
      out.push({
        label: lstrings.fragment_wallets_view_in_explorer,
        value: 'viewInExplorer'
      })
    }
    out.push({ label: lstrings.fragment_wallets_delete_token, value: 'delete' })
    return out
  }

  const out: Option[] = []
  for (const option of WALLET_LIST_MENU) {
    const { pluginIds, label, value } = option

    if (value === 'viewInExplorer' && !hasExplorer) continue

    if (Array.isArray(pluginIds) && !pluginIds.includes(pluginId)) continue

    // Special case for `manageTokens`. Only allow pluginsIds that have metatokens
    if (
      value === 'manageTokens' &&
      Object.keys(account.currencyConfig[pluginId].builtinTokens).length === 0
    )
      continue

    // Special case for light accounts. Don't allow `getSeed` or `getRawKeys`
    if (
      account.username == null &&
      (value === 'getSeed' || value === 'getRawKeys')
    )
      continue

    // A view-only wallet has no private key to show or to sign with:
    if ((value === 'getSeed' || value === 'signMessage') && !wallet.canSign)
      continue

    // Hide `getRawKeys` behind Developer Mode. Wallets that fail to load
    // still expose raw keys via the `wallet == null` branch above, so a
    // broken wallet can always be recovered regardless of this setting.
    if (value === 'getRawKeys' && !developerModeOn) continue

    out.push({ label, value })

    // Pausing comes right after the wallet settings:
    if (
      value === 'walletSettings' &&
      isPaused != null &&
      !isKeysOnlyPlugin(pluginId)
    ) {
      out.push({
        label: isPaused
          ? lstrings.fragment_wallets_unpause_wallet
          : lstrings.fragment_wallets_pause_wallet,
        value: 'togglePause'
      })
    }
  }
  return out
}

/**
 * Only wallets whose plugin has an explorer template get the explorer entry,
 * and only where one stable address stands for the whole wallet. Privacy
 * wallets are excluded because their address pages reveal little or nothing.
 * UTXO wallets are excluded because the entry opens the current receive
 * address, which rotates and usually holds none of the wallet's balance or
 * history. Keys-only account-based wallets keep the entry: they show no live
 * balance, so the explorer is the only place to see what is left on chain.
 */
function canViewInExplorer(currencyInfo: EdgeCurrencyInfo): boolean {
  const { addressExplorer, pluginId } = currencyInfo
  return (
    addressExplorer !== '' &&
    !PRIVACY_PLUGIN_IDS.includes(pluginId) &&
    !isUtxoPluginId(pluginId)
  )
}
