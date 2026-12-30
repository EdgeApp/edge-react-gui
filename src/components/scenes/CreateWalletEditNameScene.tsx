import * as React from 'react'
import { type ListRenderItemInfo, View } from 'react-native'
import { FlatList } from 'react-native-gesture-handler'
import { sprintf } from 'sprintf-js'

import {
  createWallet,
  enableTokensAcrossWallets,
  getUniqueWalletName
} from '../../actions/CreateWalletActions'
import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import {
  getSpecialCurrencyInfo,
  SPECIAL_CURRENCY_INFO,
  type WalletSetting
} from '../../constants/WalletAndCurrencyConstants'
import { useHandler } from '../../hooks/useHandler'
import { useWatch } from '../../hooks/useWatch'
import { lstrings } from '../../locales/strings'
import {
  splitCreateWalletItems,
  type WalletCreateItem
} from '../../selectors/getCreateWalletList'
import { useDispatch, useSelector } from '../../types/reactRedux'
import type { EdgeAppSceneProps } from '../../types/routerTypes'
import { getWalletName } from '../../util/CurrencyWalletHelpers'
import { ECASH_BITCOIN_PLUGIN_IDS } from '../../util/ecashSplit'
import { logEvent } from '../../util/tracking'
import { ButtonsView } from '../buttons/ButtonsView'
import { SceneWrapper } from '../common/SceneWrapper'
import { ChevronRightIcon } from '../icons/ThemedIcons'
import { ButtonsModal } from '../modals/ButtonsModal'
import {
  WalletSettingsModal,
  type WalletSettingsResult
} from '../modals/WalletSettingsModal'
import { Airship, showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { CreateWalletSelectCryptoRow } from '../themed/CreateWalletSelectCryptoRow'
import { EdgeText, Paragraph } from '../themed/EdgeText'
import { SceneHeader } from '../themed/SceneHeader'

export interface CreateWalletEditNameParams {
  createWalletList: WalletCreateItem[]
  splitSourceWalletId?: string
}

interface Props extends EdgeAppSceneProps<'createWalletEditName'> {}

const CreateWalletEditNameComponent: React.FC<Props> = props => {
  const { navigation, route } = props
  const { createWalletList, splitSourceWalletId } = route.params
  const isSplit = splitSourceWalletId != null

  const dispatch = useDispatch()
  const theme = useTheme()
  const styles = getStyles(theme)

  const account = useSelector(state => state.core.account)
  const defaultIsoFiat = useSelector(state => state.ui.settings.defaultIsoFiat)
  const currencyWallets = useWatch(account, 'currencyWallets')

  const splitDescription = React.useMemo(() => {
    if (splitSourceWalletId == null) return undefined
    const sourceWallet = currencyWallets[splitSourceWalletId]
    if (sourceWallet == null) return lstrings.split_description
    const { pluginId } = sourceWallet.currencyInfo
    const specialInfo = getSpecialCurrencyInfo(pluginId)
    const namespace = specialInfo.walletConnectV2ChainId?.namespace
    if (namespace === 'eip155') return lstrings.split_description_evm
    if (namespace == null || namespace === 'bip122')
      return lstrings.split_description_utxo
    return lstrings.split_description
  }, [splitSourceWalletId, currencyWallets])

  const { newWalletItems, newTokenItems } = React.useMemo(
    () => splitCreateWalletItems(createWalletList),
    [createWalletList]
  )

  const [walletNames, setWalletNames] = React.useState(() =>
    createWalletList.reduce<Record<string, string>>((map, item) => {
      const maybeSplitFrom = isSplit
        ? ` (${sprintf(
            lstrings.split_from_1s,
            getWalletName(currencyWallets[splitSourceWalletId])
          )})`
        : ''
      map[item.key] = `${getUniqueWalletName(
        account,
        item.pluginId
      )}${maybeSplitFrom}`
      return map
    }, {})
  )

  const [walletSettingValues, setWalletSettingValues] = React.useState<
    Record<string, Record<string, string>>
  >(() =>
    createWalletList.reduce<Record<string, Record<string, string>>>(
      (map, item) => {
        if (item.walletType == null) return map

        const settings =
          SPECIAL_CURRENCY_INFO[item.pluginId]?.walletSettings ?? []
        if (settings.length === 0) return map

        map[item.key] = settings.reduce<Record<string, string>>((out, ws) => {
          const defaultValue = ws.options[0]?.value
          if (defaultValue != null) out[ws.optionName] = defaultValue
          return out
        }, {})

        return map
      },
      {}
    )
  )

  // Tapping a row opens the wallet settings modal, which only shows a name
  // field unless the asset declares its own settings (Monero's backend picker).
  // Promise settings in the instructions only when a listed wallet has some,
  // otherwise the tap does nothing but rename. Splits never qualify, since no
  // splittable asset declares wallet settings.
  const hasWalletSettings = React.useMemo(
    () =>
      createWalletList.some(item => {
        if (item.walletType == null) return false
        const settings = SPECIAL_CURRENCY_INFO[item.pluginId]?.walletSettings
        return settings != null && settings.length > 0
      }),
    [createWalletList]
  )

  const handleEditWalletName = useHandler(
    async (key: string, currentName: string, pluginId: string) => {
      const result = await Airship.show<WalletSettingsResult | undefined>(
        bridge => (
          <WalletSettingsModal
            bridge={bridge}
            pluginId={pluginId}
            initialName={currentName}
            initialSettings={walletSettingValues[key]}
            onNavigate={navigationPath => {
              if (navigationPath === 'currencySettings') {
                navigation.navigate('currencySettings', {
                  currencyInfo: account.currencyConfig[pluginId]?.currencyInfo
                })
              }
            }}
          />
        )
      )
      if (result != null) {
        setWalletNames({ ...walletNames, [key]: result.name })
        if (Object.keys(result.settings).length > 0) {
          setWalletSettingValues(prev => ({
            ...prev,
            [key]: result.settings
          }))
        }
      }
    }
  )

  const handleCreate = useHandler(async () => {
    // If only creating one wallet, do it now and return to home screen
    if (newWalletItems.length === 1 && newTokenItems.length === 0) {
      const item = newWalletItems[0]
      try {
        const itemSettings = walletSettingValues[item.key]
        await dispatch(
          createWallet(account, {
            fiatCurrencyCode: defaultIsoFiat,
            keyOptions: item.keyOptions,
            name: walletNames[item.key],
            walletType: item.walletType,
            walletSettings:
              itemSettings != null ? { ...itemSettings } : undefined
          })
        )
        dispatch(logEvent('Create_Wallet_Success'))
      } catch (error: any) {
        showError(error)
        dispatch(logEvent('Create_Wallet_Failed', { error: String(error) }))
      }
      navigation.navigate('edgeTabs', {
        screen: 'walletsTab',
        params: { screen: 'walletList' }
      })
      return
    }
    // Any other combination goes to the completion scene
    navigation.navigate('createWalletCompletion', {
      createWalletList,
      walletNames,
      walletSettingValues
    })
  })

  const handleSplit = useHandler(async () => {
    if (splitSourceWalletId == null) return
    const sourceWallet = account.currencyWallets[splitSourceWalletId]
    if (sourceWallet == null) return

    // An eCash (ECX) wallet sweeps its funds to itself after the split, which
    // costs a fee and leaves the Bitcoin wallet unsafe to send from until it
    // confirms:
    const isEcashSplit = newWalletItems.some(item =>
      ECASH_BITCOIN_PLUGIN_IDS.includes(item.pluginId)
    )
    if (isEcashSplit) {
      const choice = await Airship.show<'split' | 'cancel' | undefined>(
        bridge => (
          <ButtonsModal
            bridge={bridge}
            title={lstrings.ecash_split_confirm_title}
            message={lstrings.ecash_split_confirm_message}
            buttons={{
              split: { label: lstrings.fragment_wallets_split_wallet },
              cancel: { label: lstrings.string_cancel_cap }
            }}
          />
        )
      )
      if (choice !== 'split') return
    }

    const splitItems = newWalletItems.map(item => ({
      fiatCurrencyCode: sourceWallet.fiatCurrencyCode,
      name: walletNames[item.key],
      walletType: account.currencyConfig[item.pluginId].currencyInfo.walletType
    }))
    const results = await sourceWallet.split(splitItems)
    for (const result of results) {
      if (!result.ok) {
        showError(result.error)
        break // Don't spam the user
      }
    }

    navigation.navigate('edgeTabs', {
      screen: 'walletsTab',
      params: { screen: 'walletList' }
    })
  })

  const handleImport = useHandler(async () => {
    // Create copy that we can mutate
    const newWalletItemsCopy = [...newWalletItems]

    // Remove items that cannot be imported
    const importNotSupportedItems: WalletCreateItem[] = []
    for (let i = newWalletItemsCopy.length - 1; i >= 0; i--) {
      const { isImportKeySupported = false } =
        SPECIAL_CURRENCY_INFO[newWalletItemsCopy[i].pluginId] ?? {}
      if (!isImportKeySupported) {
        const removedItem = newWalletItemsCopy.splice(i, 1)
        importNotSupportedItems.push(removedItem[0])
      }
    }

    // Check if any remaining selected assets can be imported
    if (newWalletItemsCopy.length === 0 && newTokenItems.length === 0) {
      await Airship.show<'cancel' | undefined>(bridge => (
        <ButtonsModal
          bridge={bridge}
          title={lstrings.create_wallet_failed_import_header}
          message={lstrings.create_wallet_all_disabled_import}
          buttons={{
            cancel: { label: lstrings.string_cancel_cap }
          }}
        />
      ))

      return
    }

    // If items remain that can be imported/enabled, show a warning that some assets will cannot be imported
    if (importNotSupportedItems.length > 0) {
      const displayNames = importNotSupportedItems
        .map(item => item.displayName)
        .join(', ')
      const resolveValue = await Airship.show<
        'continue' | 'cancel' | undefined
      >(bridge => (
        <ButtonsModal
          bridge={bridge}
          title={lstrings.create_wallet_failed_import_header}
          message={sprintf(
            lstrings.create_wallet_some_disabled_import,
            displayNames
          )}
          buttons={{
            continue: { label: lstrings.legacy_address_modal_continue },
            cancel: { label: lstrings.string_cancel_cap }
          }}
        />
      ))

      if (resolveValue === 'cancel' || resolveValue == null) {
        return
      }
    }

    // If all remaining create items are tokens just go enable them and return home
    if (newWalletItemsCopy.length === 0 && newTokenItems.length > 0) {
      await dispatch(enableTokensAcrossWallets(newTokenItems))
      navigation.navigate('edgeTabs', {
        screen: 'walletsTab',
        params: { screen: 'walletList' }
      })
      return
    }

    // Validate the chosen backend for imported wallets. Some currencies (e.g.
    // Monero) forbid imported wallets from using Edge's own servers. If an
    // override is required, ask the user to either configure a custom server or
    // continue with the full node before letting them into the import scene.
    let importSettingValues = walletSettingValues
    const overrideItems = newWalletItemsCopy.flatMap(item => {
      const check =
        SPECIAL_CURRENCY_INFO[item.pluginId]?.checkImportedWalletSettings
      if (check == null) return []
      const override = check(
        walletSettingValues[item.key] ?? {},
        account.currencyConfig[item.pluginId]?.userSettings ?? {}
      )
      return override == null ? [] : [{ item, settings: override.settings }]
    })

    if (overrideItems.length > 0) {
      const { pluginId } = overrideItems[0].item
      const proceed = await Airship.show<
        'useFullNode' | 'moreSettings' | undefined
      >(bridge => (
        <ButtonsModal
          bridge={bridge}
          title={lstrings.create_wallet_imported_backend_title}
          message={lstrings.create_wallet_imported_backend_message}
          buttons={{
            useFullNode: {
              label: lstrings.create_wallet_imported_backend_use_full_node
            },
            moreSettings: {
              label: lstrings.create_wallet_imported_backend_more_settings,
              onPress: async () => {
                navigation.navigate('currencySettings', {
                  currencyInfo: account.currencyConfig[pluginId]?.currencyInfo
                })
                return true
              }
            }
          }}
        />
      ))
      // Only proceed when the user explicitly chooses the full node. Choosing
      // "More Settings" navigates to the asset's currency settings instead.
      if (proceed !== 'useFullNode') return

      importSettingValues = { ...walletSettingValues }
      for (const { item, settings } of overrideItems) {
        importSettingValues[item.key] = settings
      }
      setWalletSettingValues(importSettingValues)
    }

    navigation.navigate('createWalletImport', {
      createWalletList: [...newWalletItemsCopy, ...newTokenItems],
      walletNames,
      walletSettingValues: importSettingValues
    })
  })

  const getSettingsSummary = (
    pluginId: string,
    currentSettings?: Record<string, string>
  ): string | undefined => {
    const settings: WalletSetting[] =
      SPECIAL_CURRENCY_INFO[pluginId]?.walletSettings ?? []
    if (settings.length === 0) return undefined
    return settings
      .map(ws => {
        const value = currentSettings?.[ws.optionName] ?? ws.options[0]?.value
        const option = ws.options.find(o => o.value === value)
        return option?.label ?? value
      })
      .join(', ')
  }

  const renderCurrencyRow = useHandler(
    (data: ListRenderItemInfo<WalletCreateItem>) => {
      const { key, pluginId, tokenId, walletType, createWalletIds } = data.item

      if (walletType != null) {
        // New mainchain wallet
        const walletName = walletNames[key]
        const chevron = (
          <ChevronRightIcon size={theme.rem(1.5)} color={theme.iconTappable} />
        )

        return (
          <CreateWalletSelectCryptoRow
            pluginId={pluginId}
            tokenId={tokenId}
            walletName={walletName}
            settingsSummary={getSettingsSummary(
              pluginId,
              walletSettingValues[key]
            )}
            onPress={async () => {
              await handleEditWalletName(key, walletName, pluginId)
            }}
            rightSide={chevron}
          />
        )
      } else if (
        createWalletIds != null &&
        createWalletIds.length === 1 &&
        createWalletIds[0] !== 'NEW_WALLET_UNIQUE_STRING'
      ) {
        // Token added to existing wallet
        const walletName = getWalletName(currencyWallets[createWalletIds[0]])

        return (
          <CreateWalletSelectCryptoRow
            pluginId={pluginId}
            tokenId={tokenId}
            walletName={walletName}
          />
        )
      } else {
        // Token added to new wallet
        const newWalletItem = createWalletList.find(
          item => item.pluginId === pluginId && item.walletType != null
        )
        if (newWalletItem == null) return null
        const walletName = walletNames[newWalletItem.key]

        return (
          <CreateWalletSelectCryptoRow
            pluginId={pluginId}
            tokenId={tokenId}
            walletName={walletName}
          />
        )
      }
    }
  )

  const keyExtractor = useHandler((item: WalletCreateItem) => item.key)

  return (
    <SceneWrapper>
      <SceneHeader
        title={
          isSplit
            ? lstrings.fragment_wallets_split_wallet
            : lstrings.title_create_wallet
        }
        withTopMargin
      />
      <View style={styles.content}>
        {splitDescription != null && (
          <Paragraph marginRem={[0, 0.5, 1.5, 0.5]}>
            {splitDescription}
          </Paragraph>
        )}
        <EdgeText style={styles.instructionalText} numberOfLines={1}>
          {hasWalletSettings
            ? lstrings.fragment_create_wallet_edit_settings_instructions
            : lstrings.fragment_create_wallet_instructions}
        </EdgeText>
        <FlatList
          automaticallyAdjustContentInsets={false}
          data={createWalletList}
          extraData={{ walletNames, walletSettingValues }}
          keyExtractor={keyExtractor}
          renderItem={renderCurrencyRow}
          scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
        />
        {isSplit ? (
          <ButtonsView
            primary={{
              label: lstrings.fragment_wallets_split_wallet,
              onPress: handleSplit,
              testID: 'splitWalletConfirmButton'
            }}
          />
        ) : (
          <ButtonsView
            primary={{
              label: lstrings.title_create_wallets,
              onPress: handleCreate,
              testID: 'createWalletEditName.createButton'
            }}
            secondary={{
              label: lstrings.create_wallet_imports_title,
              onPress: handleImport,
              testID: 'createWalletEditName.importButton'
            }}
          />
        )}
      </View>
    </SceneWrapper>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  content: {
    flex: 1,
    margin: theme.rem(0.5),
    marginTop: theme.rem(0)
  },
  cryptoTypeLogo: {
    width: theme.rem(2),
    height: theme.rem(2),
    borderRadius: theme.rem(1),
    marginLeft: theme.rem(0.25)
  },
  instructionalText: {
    fontSize: theme.rem(0.75),
    color: theme.primaryText,
    paddingHorizontal: theme.rem(0.5),
    textAlign: 'left'
  }
}))

export const CreateWalletEditNameScene = React.memo(
  CreateWalletEditNameComponent
)
