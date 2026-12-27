import type {
  EdgeCurrencyWallet,
  EdgeMemoryWallet,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'
import * as React from 'react'
import { ActivityIndicator, type ListRenderItemInfo, View } from 'react-native'
import { FlatList } from 'react-native-gesture-handler'

import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { useAsyncEffect } from '../../hooks/useAsyncEffect'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import type { EdgeAppSceneProps } from '../../types/routerTypes'
import { getWalletName } from '../../util/CurrencyWalletHelpers'
import { showMigrationError } from '../../util/migrationFees'
import { saveSentTransaction } from '../../util/sentTransactions'
import { SceneWrapper } from '../common/SceneWrapper'
import { showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { CreateWalletSelectCryptoRow } from '../themed/CreateWalletSelectCryptoRow'
import { MainButton } from '../themed/MainButton'
import { SceneHeader } from '../themed/SceneHeader'
import { VectorIcon } from '../themed/VectorIcon'
import type { SweepPrivateKeyItem } from './SweepPrivateKeyProcessingScene'

export interface SweepPrivateKeyCompletionParams {
  /** Temporary source wallet created from the swept private key(s). */
  memoryWallet: EdgeMemoryWallet
  /**
   * Destination wallet that receives swept funds and enables
   * successfully transferred tokens.
   */
  receivingWallet: EdgeCurrencyWallet
  /**
   * Original asset selection order from processing, with token
   * and mainnet metadata.
   */
  sweepPrivateKeyList: SweepPrivateKeyItem[]
  /** Unsent transactions prepared in fee calculation. */
  unsignedEdgeTransactions: EdgeTransaction[]
  /**
   * True when a single bundled max-spend transaction moves every
   * asset in `sweepPrivateKeyList`.
   */
  hasIncludedAssets: boolean
}

interface Props extends EdgeAppSceneProps<'sweepPrivateKeyCompletion'> {}

interface SweepRow {
  tokenId: EdgeTokenId
}

const SweepPrivateKeyCompletionComponent: React.FC<Props> = props => {
  const { navigation, route } = props
  const {
    memoryWallet,
    receivingWallet,
    sweepPrivateKeyList,
    unsignedEdgeTransactions,
    hasIncludedAssets
  } = route.params

  const theme = useTheme()
  const styles = getStyles(theme)

  // A bundled transaction does not say which assets it moves. Missing
  // transactions leave nothing to list either, but still need rows to fail:
  const rows: SweepRow[] =
    hasIncludedAssets || unsignedEdgeTransactions.length === 0
      ? sweepPrivateKeyList
      : unsignedEdgeTransactions

  const [done, setDone] = React.useState(false)

  // State to manage row status icons
  const [itemStatus, setItemStatus] = React.useState(() => {
    const itemStatusMap = new Map<
      EdgeTokenId,
      'pending' | 'complete' | 'error'
    >()
    for (const { tokenId } of rows) {
      itemStatusMap.set(tokenId, 'pending')
    }
    return itemStatusMap
  })

  const flatListRef = React.useRef<FlatList<SweepRow>>(null)

  /** Lists the assets that a transaction moves. */
  const getMovedTokenIds = (tx: EdgeTransaction): EdgeTokenId[] =>
    hasIncludedAssets ? rows.map(row => row.tokenId) : [tx.tokenId]

  const handleTxStatus = (
    tx: EdgeTransaction,
    status: 'complete' | 'error'
  ): void => {
    const tokenIds = getMovedTokenIds(tx)
    setItemStatus(currentState => {
      const newState = new Map(currentState)
      for (const tokenId of tokenIds) newState.set(tokenId, status)
      return newState
    })
    flatListRef.current?.scrollToIndex({
      animated: true,
      index: rows.findIndex(row => row.tokenId === tokenIds[0]),
      viewPosition: 0.5
    })
  }

  // Sweep the funds and enable the tokens
  useAsyncEffect(
    async () => {
      if (unsignedEdgeTransactions.length === 0) {
        showError(new Error(lstrings.migrate_unknown_error_fragment))
        setItemStatus(new Map(rows.map(row => [row.tokenId, 'error'])))
      }

      // This is missing when the key only holds tokens, on a chain where token
      // sends do not need the parent currency:
      const mainnetTransaction = unsignedEdgeTransactions.find(
        tx => tx.tokenId == null
      )
      const tokenTransactions = unsignedEdgeTransactions.filter(
        tx => tx.tokenId != null
      )

      // Send tokens
      let hasError = false
      const successfullyTransferredTokenIds: EdgeTokenId[] = []
      for (const unsignedTx of tokenTransactions) {
        try {
          await signBroadcastAndSave(memoryWallet, unsignedTx)
          successfullyTransferredTokenIds.push(...getMovedTokenIds(unsignedTx))
          handleTxStatus(unsignedTx, 'complete')
        } catch (error: unknown) {
          showMigrationError(receivingWallet.currencyConfig, error)
          handleTxStatus(unsignedTx, 'error')
          hasError = true
        }
      }

      if (mainnetTransaction != null && !hasError) {
        // Send mainnet
        try {
          await signBroadcastAndSave(memoryWallet, mainnetTransaction)
          successfullyTransferredTokenIds.push(
            ...getMovedTokenIds(mainnetTransaction)
          )
          handleTxStatus(mainnetTransaction, 'complete')
        } catch (error: unknown) {
          showMigrationError(receivingWallet.currencyConfig, error)
          handleTxStatus(mainnetTransaction, 'error')
        }
      } else if (mainnetTransaction != null) {
        handleTxStatus(mainnetTransaction, 'error')
      }

      const tokenIdList = new Set(receivingWallet.enabledTokenIds)
      for (const tokenId of successfullyTransferredTokenIds) {
        if (tokenId == null) continue
        tokenIdList.add(tokenId)
      }
      // The funds have already moved, so the sweep still ends normally:
      await receivingWallet
        .changeEnabledTokenIds([...tokenIdList])
        .catch((error: unknown) => {
          showError(error)
        })

      setDone(true)
      await memoryWallet.close()
      return () => {}
    },
    [],
    'SweepPrivateKeyCompletionComponent'
  )

  const renderStatus = useHandler((tokenId: EdgeTokenId) => {
    let icon = (
      <ActivityIndicator
        style={{ paddingRight: theme.rem(0.3125) }}
        color={theme.iconTappable}
      />
    )
    if (itemStatus.get(tokenId) === 'complete')
      icon = (
        <VectorIcon
          font="Ionicons"
          name="checkmark-circle-outline"
          size={theme.rem(1.5)}
          color={theme.iconTappable}
        />
      )
    if (itemStatus.get(tokenId) === 'error')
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

  const renderRow = useHandler((data: ListRenderItemInfo<SweepRow>) => {
    const { item } = data

    return (
      <CreateWalletSelectCryptoRow
        pluginId={receivingWallet.currencyInfo.pluginId}
        tokenId={item.tokenId}
        walletName={getWalletName(receivingWallet)}
        rightSide={renderStatus(item.tokenId)}
      />
    )
  })

  const renderNextButton = React.useMemo(() => {
    return (
      <View style={styles.bottomButton}>
        <MainButton
          spinner={!done}
          disabled={!done}
          label={!done ? undefined : lstrings.string_done_cap}
          type="secondary"
          marginRem={[0, 0, 1]}
          onPress={() => {
            navigation.navigate('edgeTabs', {
              screen: 'walletsTab',
              params: { screen: 'walletList' }
            })
          }}
        />
      </View>
    )
  }, [done, navigation, styles.bottomButton])

  const keyExtractor = useHandler((row: SweepRow) => String(row.tokenId))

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
          <SceneHeader
            title={lstrings.drawer_sweep_private_key}
            withTopMargin
          />
          <FlatList
            automaticallyAdjustContentInsets={false}
            data={rows}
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
          {renderNextButton}
        </View>
      )}
    </SceneWrapper>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  bottomButton: {
    alignSelf: 'center',
    bottom: theme.rem(1),
    position: 'absolute'
  }
}))

const signBroadcastAndSave = async (
  wallet: EdgeMemoryWallet,
  unsignedTransaction: EdgeTransaction
): Promise<void> => {
  const signedTransaction = await wallet.signTx(unsignedTransaction)
  const broadcastedTransaction = await wallet.broadcastTx(signedTransaction)
  await saveSentTransaction(wallet, broadcastedTransaction)
}

export const SweepPrivateKeyCompletionScene = React.memo(
  SweepPrivateKeyCompletionComponent
)
