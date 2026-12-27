import { lt } from 'biggystring'
import type {
  EdgeCurrencyWallet,
  EdgeSpendInfo,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'
import * as React from 'react'
import { ActivityIndicator, type ListRenderItemInfo, View } from 'react-native'
import { FlatList } from 'react-native-gesture-handler'
import { sprintf } from 'sprintf-js'

import {
  readSyncedSettingsToUpdate,
  writeSyncedSettings
} from '../../actions/SettingsActions'
import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { getSpecialCurrencyInfo } from '../../constants/WalletAndCurrencyConstants'
import { useAsyncEffect } from '../../hooks/useAsyncEffect'
import { useHandler } from '../../hooks/useHandler'
import { useWatch } from '../../hooks/useWatch'
import { lstrings } from '../../locales/strings'
import { useSelector } from '../../types/reactRedux'
import type { EdgeAppSceneProps } from '../../types/routerTypes'
import { getWalletName } from '../../util/CurrencyWalletHelpers'
import {
  addMigrationFee,
  getMigrationSendAmount,
  type MaxSpendMethods,
  showMigrationError
} from '../../util/migrationFees'
import { saveSentTransaction } from '../../util/sentTransactions'
import { convertNativeToDenomination, zeroString } from '../../util/utils'
import { SceneButtons } from '../buttons/SceneButtons'
import { SceneWrapper } from '../common/SceneWrapper'
import { showError } from '../services/AirshipInstance'
import { useTheme } from '../services/ThemeContext'
import { CreateWalletSelectCryptoRow } from '../themed/CreateWalletSelectCryptoRow'
import { SceneHeader } from '../themed/SceneHeader'
import { VectorIcon } from '../themed/VectorIcon'
import type { MigrateWalletItem } from './MigrateWalletSelectCryptoScene'

export interface MigrateWalletCompletionParams {
  migrateWalletList: MigrateWalletItem[]
}

interface Props extends EdgeAppSceneProps<'migrateWalletCompletion'> {}

interface MigrateWalletTokenItem extends MigrateWalletItem {
  tokenId: string
}

const MigrateWalletCompletionComponent: React.FC<Props> = props => {
  const { navigation, route } = props
  const { migrateWalletList } = route.params

  const theme = useTheme()

  const account = useSelector(state => state.core.account)
  const defaultIsoFiat = useSelector(state => state.ui.settings.defaultIsoFiat)
  const currencyWallets = useWatch(account, 'currencyWallets')

  const sortedMigrateWalletListBundles = React.useMemo(() => {
    return migrateWalletList.reduce((bundles: MigrateWalletItem[][], asset) => {
      const { createWalletId: walletId } = asset

      // Find the bundle with the main currency at the end of it
      const index = bundles.findIndex(
        bundle => walletId === bundle[0].createWalletId
      )

      if (index === -1) {
        bundles.push([asset]) // create bundle for this walletId
      } else {
        if (asset.tokenId != null) {
          bundles[index].unshift(asset) // add token in front
        } else {
          bundles[index].push(asset) // mainnet to the back of the line
        }
      }

      return bundles
    }, [])
  }, [migrateWalletList])

  const sortedMigrateWalletList = React.useMemo(() => {
    return sortedMigrateWalletListBundles.flat()
  }, [sortedMigrateWalletListBundles])

  const [done, setDone] = React.useState(false)

  // State to manage row status icons
  const [itemStatus, setItemStatus] = React.useState(() => {
    return sortedMigrateWalletList.reduce(
      (map: Record<string, 'pending' | 'complete' | 'error'>, item) => {
        map[item.key] = 'pending'
        return map
      },
      {}
    )
  })

  const flatListRef = React.useRef<FlatList<MigrateWalletItem>>(null)

  const handleItemStatus = (
    item: MigrateWalletItem,
    status: 'complete' | 'error'
  ): void => {
    setItemStatus(currentState => ({ ...currentState, [item.key]: status }))
    const index = sortedMigrateWalletList.findIndex(
      asset => asset.key === item.key
    )
    flatListRef.current?.scrollToIndex({
      animated: true,
      index,
      viewPosition: 0.5
    })
  }

  /** Stops the spinner on every row that has no result yet. */
  const failPendingItems = (items: MigrateWalletItem[]): void => {
    setItemStatus(currentState => {
      const newState = { ...currentState }
      for (const { key } of items) {
        if (newState[key] === 'pending') newState[key] = 'error'
      }
      return newState
    })
  }

  // Create the wallets and enable the tokens
  useAsyncEffect(
    async () => {
      // Wallets where every asset in the list moved:
      const movedWalletIds = new Set<string>()

      for (const bundle of sortedMigrateWalletListBundles) {
        const mainnetItem = bundle.find(item => item.tokenId == null)
        const { createWalletId: oldWalletId } = bundle[0]

        const oldWallet = currencyWallets[oldWalletId]
        const {
          currencyInfo: { walletType }
        } = oldWallet
        const oldWalletName = getWalletName(oldWallet)
        const newWalletName = `${oldWalletName}${lstrings.migrate_wallet_new_fragment}`

        // Create new wallet
        const createNewWalletPromise = async (): Promise<void> => {
          const previouslyCreatedWalletInfo = account.allKeys.find(
            keys =>
              keys.migratedFromWalletId === oldWalletId &&
              !keys.archived &&
              !keys.deleted &&
              !keys.hidden
          )
          let newWallet =
            previouslyCreatedWalletInfo != null
              ? currencyWallets[previouslyCreatedWalletInfo.id]
              : undefined

          let createdNewWallet = false
          if (newWallet == null) {
            newWallet = await account.createCurrencyWallet(walletType, {
              name: newWalletName,
              fiatCurrencyCode: defaultIsoFiat,
              migratedFromWalletId: oldWalletId
            })
            createdNewWallet = true
          }

          // Change old wallet name
          if (createdNewWallet)
            await oldWallet.renameWallet(
              `${oldWalletName}${lstrings.migrate_wallet_old_fragment}`
            )

          const addressInfo = await newWallet.getReceiveAddress({
            tokenId: null
          })
          const newPublicAddress =
            addressInfo.segwitAddress ?? addressInfo.publicAddress

          const tokenItems = bundle.filter(
            (pair: any): pair is MigrateWalletTokenItem => pair.tokenId != null
          )

          // Enable tokens on new wallet
          const tokenIdsToEnable = [
            ...new Set([
              ...newWallet.enabledTokenIds,
              ...tokenItems.map(pair => pair.tokenId)
            ])
          ]
          await newWallet.changeEnabledTokenIds(tokenIdsToEnable)

          // The funds have already moved when this runs, so a failure here must
          // not change the status of any row:
          const disableTokens = async (
            transferredTokenIds: string[]
          ): Promise<void> => {
            await oldWallet
              .changeEnabledTokenIds(
                oldWallet.enabledTokenIds.filter(
                  tokenId => !transferredTokenIds.includes(tokenId)
                )
              )
              .catch((error: unknown) => {
                showError(error)
              })
          }

          if (oldWallet.otherMethods.makeMaxSpend != null) {
            try {
              const tokenIds = bundle.map(item => item.tokenId)
              const unsignedTx = await (
                oldWallet.otherMethods as MaxSpendMethods
              ).makeMaxSpend({
                tokenIds,
                spendTargets: [{ publicAddress: newPublicAddress }],
                metadata: {
                  category: 'Transfer',
                  name: newWalletName,
                  notes: sprintf(
                    lstrings.migrate_wallet_tx_notes,
                    newWalletName
                  )
                }
              })
              const signedTx = await oldWallet.signTx(unsignedTx)
              const broadcastedTx = await oldWallet.broadcastTx(signedTx)
              await saveSentTransaction(oldWallet, broadcastedTx)

              for (const item of bundle) {
                handleItemStatus(item, 'complete')
              }
              await disableTokens(
                tokenIds.filter((id): id is string => id != null)
              )

              movedWalletIds.add(oldWalletId)
            } catch (error: unknown) {
              showMigrationError(oldWallet.currencyConfig, error)
              for (const item of bundle) {
                handleItemStatus(item, 'error')
              }
            }
            return
          }

          // Send tokens
          let feeTotals: ReadonlyMap<EdgeTokenId, string> = new Map()
          const startBalances = new Map(oldWallet.balanceMap)
          const successfullyTransferredTokenIds: string[] = []
          for (const item of tokenItems) {
            let tokenSpendInfo: EdgeSpendInfo = {
              tokenId: item.tokenId,
              spendTargets: [{ publicAddress: newPublicAddress }],
              networkFeeOption: 'standard'
            }
            try {
              const nativeAmount = await getMigrationSendAmount({
                wallet: oldWallet,
                spendInfo: tokenSpendInfo,
                feeTotals,
                startBalances
              })
              tokenSpendInfo = {
                ...tokenSpendInfo,
                spendTargets: [
                  { ...tokenSpendInfo.spendTargets[0], nativeAmount }
                ]
              }
              const tx = await makeSpendSignAndBroadcast(
                oldWallet,
                tokenSpendInfo
              )
              successfullyTransferredTokenIds.push(item.tokenId)
              feeTotals = addMigrationFee(feeTotals, tx).totals
              handleItemStatus(item, 'complete')
            } catch (error: unknown) {
              showMigrationError(oldWallet.currencyConfig, error)
              handleItemStatus(item, 'error')
            }
          }

          // Disable empty tokens
          await disableTokens(successfullyTransferredTokenIds)

          const sentEveryToken =
            successfullyTransferredTokenIds.length === tokenItems.length

          // The user may only be migrating tokens, such as from a wallet on a
          // chain where token sends do not need the parent currency:
          if (mainnetItem == null) {
            if (sentEveryToken) movedWalletIds.add(oldWalletId)
            return
          }

          // Trying a failed token again can take a mainnet fee, so leave the
          // mainnet balance where it is, and say how to move it regardless:
          if (!sentEveryToken) {
            showError(
              sprintf(
                lstrings.migrate_wallet_kept_mainnet_1s,
                oldWallet.currencyInfo.currencyCode
              )
            )
            handleItemStatus(mainnetItem, 'error')
            return
          }

          // Send mainnet
          let spendInfo: EdgeSpendInfo = {
            tokenId: null,
            spendTargets: [{ publicAddress: newPublicAddress }],
            metadata: {
              category: 'Transfer',
              name: newWalletName,
              notes: sprintf(lstrings.migrate_wallet_tx_notes, newWalletName)
            },
            networkFeeOption: 'standard'
          }
          try {
            const amountToSend = await getMigrationSendAmount({
              wallet: oldWallet,
              spendInfo,
              feeTotals,
              startBalances
            })

            // Validate that the new wallet will have sufficient balance after
            // migration to meet minimum balance requirements
            const { currencyInfo } = newWallet
            const specialCurrencyInfo = getSpecialCurrencyInfo(
              currencyInfo.pluginId
            )
            const minimumNativeBalance =
              specialCurrencyInfo.minimumPopupModals?.minimumNativeBalance ??
              '0'

            if (lt(amountToSend, minimumNativeBalance)) {
              const denom = currencyInfo.denominations.find(
                d => d.name === currencyInfo.currencyCode
              )
              if (denom != null) {
                const exchangeAmount = convertNativeToDenomination(
                  denom.multiplier
                )(minimumNativeBalance)
                throw new Error(
                  sprintf(
                    lstrings.migrate_wallet_below_minimum_balance_2s,
                    exchangeAmount,
                    currencyInfo.currencyCode
                  )
                )
              }
            }

            spendInfo = {
              ...spendInfo,
              spendTargets: [
                { ...spendInfo.spendTargets[0], nativeAmount: amountToSend }
              ]
            }
            await makeSpendSignAndBroadcast(oldWallet, spendInfo)
            handleItemStatus(mainnetItem, 'complete')

            movedWalletIds.add(oldWalletId)
          } catch (error: unknown) {
            showMigrationError(oldWallet.currencyConfig, error)
            handleItemStatus(mainnetItem, 'error')
          }
        }

        try {
          await createNewWalletPromise()
        } catch (error: unknown) {
          showError(error)
          failPendingItems(bundle)
        }
      }

      // Sending can take a while. Other devices may have changed the settings
      // by now, and this only adds to the latest copy:
      try {
        const settings = await readSyncedSettingsToUpdate(account)
        const securityCheckedWallets = { ...settings.securityCheckedWallets }
        for (const bundle of sortedMigrateWalletListBundles) {
          const { createWalletId } = bundle[0]
          const { checked, modalShown } = securityCheckedWallets[
            createWalletId
          ] ?? { checked: false, modalShown: 0 }
          // The user may have left assets out, or they could not move. The
          // balances of the ones that did move can still be out of date:
          const { balanceMap } = currencyWallets[createWalletId]
          const isEmptied =
            movedWalletIds.has(createWalletId) &&
            [...balanceMap].every(
              ([tokenId, balance]) =>
                zeroString(balance) ||
                bundle.some(item => item.tokenId === tokenId)
            )
          securityCheckedWallets[createWalletId] = {
            checked: checked || isEmptied,
            modalShown
          }
        }
        await writeSyncedSettings(account, {
          ...settings,
          securityCheckedWallets
        })
      } catch (error: unknown) {
        showError(error)
      }

      setDone(true)
      return () => {}
    },
    [],
    'MigrateWalletCompletionComponent'
  )

  const renderStatus = useHandler((item: MigrateWalletItem) => {
    let icon = (
      <ActivityIndicator
        style={{ paddingRight: theme.rem(0.3125) }}
        color={theme.iconTappable}
      />
    )
    if (itemStatus[item.key] === 'complete')
      icon = (
        <VectorIcon
          font="Ionicons"
          name="checkmark-circle-outline"
          size={theme.rem(1.5)}
          color={theme.iconTappable}
        />
      )
    if (itemStatus[item.key] === 'error')
      icon = (
        <VectorIcon
          font="Ionicons"
          name="warning-outline"
          style={{ paddingRight: theme.rem(0.0625) }}
          size={theme.rem(1.5)}
          color={theme.dangerText}
        />
      )
    return icon
  })

  const renderRow = useHandler(
    (data: ListRenderItemInfo<MigrateWalletItem>) => {
      const { item } = data
      const { createWalletId: walletId } = item
      const wallet = currencyWallets[walletId]
      if (wallet == null) return null
      return (
        <CreateWalletSelectCryptoRow
          pluginId={item.pluginId}
          tokenId={item.tokenId}
          walletName={getWalletName(wallet)}
          rightSide={renderStatus(item)}
        />
      )
    }
  )

  const keyExtractor = useHandler((item: MigrateWalletItem) => item.key)

  // Without this handler, scrolling to a row that is not measured yet throws:
  const handleScrollToIndexFailed = useHandler(() => {})

  return (
    <SceneWrapper>
      {({ insetStyle, undoInsetStyle }) => (
        <View
          style={{
            ...undoInsetStyle,
            marginLeft: 0,
            marginRight: 0,
            marginTop: 0
          }}
        >
          <SceneHeader title={lstrings.migrate_wallets_title} withTopMargin />
          <FlatList
            automaticallyAdjustContentInsets={false}
            data={sortedMigrateWalletList}
            style={{
              marginLeft: undoInsetStyle.marginLeft,
              marginRight: undoInsetStyle.marginRight
            }}
            contentContainerStyle={{
              ...insetStyle,
              paddingTop: 0,
              paddingBottom: insetStyle.paddingBottom + theme.rem(5),
              marginHorizontal: theme.rem(0.5)
            }}
            extraData={itemStatus}
            fadingEdgeLength={10}
            keyExtractor={keyExtractor}
            onScrollToIndexFailed={handleScrollToIndexFailed}
            ref={flatListRef}
            renderItem={renderRow}
            scrollEnabled={done}
            scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
          />
          <SceneButtons
            primary={{
              label: lstrings.string_done_cap,
              disabled: !done,
              onPress: () => {
                navigation.navigate('edgeTabs', {
                  screen: 'walletsTab',
                  params: { screen: 'walletList' }
                })
              }
            }}
          />
        </View>
      )}
    </SceneWrapper>
  )
}

const makeSpendSignAndBroadcast = async (
  wallet: EdgeCurrencyWallet,
  spendInfo: EdgeSpendInfo
): Promise<EdgeTransaction> => {
  const edgeUnsignedTransaction = await wallet.makeSpend(spendInfo)
  const edgeSignedTransaction = await wallet.signTx(edgeUnsignedTransaction)
  const edgeBroadcastedTransaction = await wallet.broadcastTx(
    edgeSignedTransaction
  )
  await saveSentTransaction(wallet, edgeBroadcastedTransaction)
  return edgeBroadcastedTransaction
}

export const MigrateWalletCompletionScene = React.memo(
  MigrateWalletCompletionComponent
)
