import {
  asMaybeInsufficientFundsError,
  type EdgeCurrencyWallet,
  type EdgeMemoryWallet,
  type EdgeTokenId,
  type EdgeTransaction
} from 'edge-core-js'
import * as React from 'react'
import { ActivityIndicator, type ListRenderItemInfo, View } from 'react-native'
import { FlatList } from 'react-native-gesture-handler'

import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { ENV } from '../../env'
import { useAsyncEffect } from '../../hooks/useAsyncEffect'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { useSelector } from '../../types/reactRedux'
import type { EdgeAppSceneProps, NavigationBase } from '../../types/routerTypes'
import {
  formatMigrationFee,
  getMigrationErrorText,
  getMigrationRowError,
  type MaxSpendMethods
} from '../../util/migrationFees'
import {
  makeSweepTransactions,
  type SweepTransaction
} from '../../util/sweepTransactions'
import { getTxNetworkFee } from '../../util/utils'
import { SceneWrapper } from '../common/SceneWrapper'
import { showInsufficientFeesModal } from '../modals/InsufficientFeesModal'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { CreateWalletSelectCryptoRow } from '../themed/CreateWalletSelectCryptoRow'
import { EdgeText } from '../themed/EdgeText'
import { SafeSlider } from '../themed/SafeSlider'
import { SceneHeader } from '../themed/SceneHeader'
import type { SweepPrivateKeyCompletionParams } from './SweepPrivateKeyCompletionScene'
import type { SweepPrivateKeyItem } from './SweepPrivateKeyProcessingScene'

export interface SweepPrivateKeyCalculateFeeParams {
  memoryWallet: EdgeMemoryWallet
  receivingWallet: EdgeCurrencyWallet
  sweepPrivateKeyList: SweepPrivateKeyItem[]
}

type Props = EdgeAppSceneProps<'sweepPrivateKeyCalculateFee'>
type AssetTxState = SweepTransaction | Error | 'included'

const SweepPrivateKeyCalculateFeeComponent: React.FC<Props> = props => {
  const { navigation, route } = props
  const { memoryWallet, receivingWallet, sweepPrivateKeyList } = route.params

  const theme = useTheme()
  const styles = getStyles(theme)

  const defaultFiat = useSelector(state => state.ui.settings.defaultIsoFiat)
  const exchangeRates = useSelector(state => state.exchangeRates)
  const countryCode = useSelector(state => state.ui.countryCode)
  const displayDenominations = useSelector(state => {
    const { denominationSettings = {} } = state.ui.settings
    return denominationSettings
  })

  const mounted = React.useRef<boolean>(true)
  React.useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  React.useEffect(() => {
    const unsubscribe = navigation.addListener('beforeRemove', ev => {
      if (sweepPrivateKeyList.length === 1) {
        // Any estimate still running will fail now, which is not worth showing:
        mounted.current = false
        memoryWallet.close().catch((error: unknown) => {
          // A finished sweep has already closed the wallet, which can only
          // happen once:
          if (ENV.DEBUG_VERBOSE_LOGGING) {
            console.log('Cannot close the swept wallet:', error)
          }
        })
      }
    })
    return unsubscribe
  }, [memoryWallet, navigation, sweepPrivateKeyList.length])

  const [transactionState, setTransactionState] = React.useState<
    Map<string, AssetTxState>
  >(new Map())
  const [sliderDisabled, setSliderDisabled] = React.useState(true)

  const renderCurrencyRow = useHandler(
    (data: ListRenderItemInfo<SweepPrivateKeyItem>) => {
      const { key, pluginId, tokenId } = data.item

      if (receivingWallet == null) return null
      const walletName = ''
      const tx = transactionState.get(key)

      let rightSide: React.ReactElement
      if (tx == null) {
        rightSide = (
          <ActivityIndicator
            style={{ paddingRight: theme.rem(0.3125) }}
            color={theme.iconTappable}
          />
        )
      } else if (tx instanceof Error) {
        rightSide = (
          <EdgeText
            style={{ color: theme.negativeText, fontSize: theme.rem(0.75) }}
          >
            {getMigrationErrorText(receivingWallet.currencyConfig, tx)}
          </EdgeText>
        )

        // Core errors lose their class on the way over the bridge:
        const fundsError = asMaybeInsufficientFundsError(tx)
        if (fundsError != null) {
          return (
            <CreateWalletSelectCryptoRow
              pluginId={pluginId}
              tokenId={tokenId}
              walletName=""
              rightSide={rightSide}
              onPress={async () => {
                await handleInsufficientFunds(receivingWallet, fundsError)
              }}
            />
          )
        }
      } else if (tx === 'included') {
        rightSide = (
          <EdgeText
            style={{ color: theme.secondaryText, fontSize: theme.rem(0.75) }}
          >
            {lstrings.string_included}
          </EdgeText>
        )
      } else {
        const feeSyntax = formatMigrationFee({
          currencyConfig: receivingWallet.currencyConfig,
          denominationSettings: displayDenominations,
          exchangeRates,
          fee: tx.rowFee,
          isoFiatCurrencyCode: defaultFiat
        })
        rightSide = (
          <EdgeText
            style={{ color: theme.secondaryText, fontSize: theme.rem(0.75) }}
          >
            {feeSyntax}
          </EdgeText>
        )
      }

      return (
        <CreateWalletSelectCryptoRow
          pluginId={pluginId}
          tokenId={tokenId}
          walletName={walletName}
          rightSide={rightSide}
        />
      )
    }
  )

  const handleInsufficientFunds = useHandler(async (wallet, error) => {
    await showInsufficientFeesModal({
      coreError: error,
      countryCode,
      // The swept key is what runs short, and buying or swapping
      // cannot fund that:
      hideBuyAndSwap: true,
      navigation: navigation as NavigationBase,
      wallet
    })
  })

  const handleSlidingComplete = useHandler(() => {
    const unsignedEdgeTransactions: EdgeTransaction[] = []
    for (const item of sweepPrivateKeyList) {
      const tx = transactionState.get(item.key)
      if (tx == null || tx instanceof Error || tx === 'included') continue
      unsignedEdgeTransactions.push(tx.transaction)
    }
    const completionParams: SweepPrivateKeyCompletionParams = {
      memoryWallet,
      receivingWallet,
      sweepPrivateKeyList,
      unsignedEdgeTransactions,
      hasIncludedAssets: memoryWallet.otherMethods.makeMaxSpend != null
    }
    navigation.push('sweepPrivateKeyCompletion', completionParams)
  })

  // Build the transactions, and enable the slider if there is anything to send:
  useAsyncEffect(
    async () => {
      let enableSlider = false
      const setAssetState = (
        tokenId: EdgeTokenId,
        assetState: AssetTxState
      ): void => {
        const item = sweepPrivateKeyList.find(item => item.tokenId === tokenId)
        if (item == null) return
        setTransactionState(
          prevState => new Map([...prevState, [item.key, assetState]])
        )
      }

      try {
        const tokenIds = sweepPrivateKeyList.map(item => item.tokenId)
        // This picks the primary address, while `getAddresses` can list a
        // segwit address first:
        // eslint-disable-next-line @typescript-eslint/no-deprecated
        const { publicAddress } = await receivingWallet.getReceiveAddress({
          tokenId: null
        })

        if (memoryWallet.otherMethods.makeMaxSpend != null) {
          const transaction = await (
            memoryWallet.otherMethods as MaxSpendMethods
          ).makeMaxSpend({
            tokenIds,
            spendTargets: [{ publicAddress }]
          })
          if (!mounted.current) return

          // One row has to hold the transaction, even without a mainnet row:
          const transactionTokenId = tokenIds.includes(null)
            ? null
            : tokenIds[0]
          for (const tokenId of tokenIds) {
            setAssetState(
              tokenId,
              tokenId === transactionTokenId
                ? { transaction, rowFee: getTxNetworkFee(transaction) }
                : 'included'
            )
          }
          enableSlider = true
        } else {
          await makeSweepTransactions({
            wallet: memoryWallet,
            publicAddress,
            tokenIds,
            onTransaction: (tokenId, result) => {
              enableSlider = true
              if (mounted.current) setAssetState(tokenId, result)
            },
            onError: (tokenId, error) => {
              if (!mounted.current) return
              setAssetState(tokenId, getMigrationRowError(error))
            }
          })
        }
      } catch (error: unknown) {
        if (!mounted.current) return
        const rowError = getMigrationRowError(error)
        for (const { tokenId } of sweepPrivateKeyList) {
          setAssetState(tokenId, rowError)
        }
      }

      if (enableSlider && mounted.current) {
        setSliderDisabled(false)
      }
    },
    [],
    'SweepPrivateKeyCalculateFeeComponent'
  )

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const extraData = React.useMemo(() => [], [transactionState, exchangeRates])
  const keyExtractor = useHandler((item: SweepPrivateKeyItem) => item.key)

  return (
    <SceneWrapper>
      {({ insetStyle, undoInsetStyle }) => (
        <View style={styles.content}>
          {/* SceneHeaderUi4 is deprecated too, and looks different. */}
          {/* eslint-disable-next-line @typescript-eslint/no-deprecated */}
          <SceneHeader
            title={lstrings.sweep_private_key_calculate_fee_title}
            withTopMargin
          />
          <EdgeText style={styles.instructionalText} numberOfLines={4}>
            {lstrings.sweep_private_key_instructions_fragment}
          </EdgeText>
          <FlatList
            automaticallyAdjustContentInsets={false}
            data={sweepPrivateKeyList}
            extraData={extraData}
            keyExtractor={keyExtractor}
            renderItem={renderCurrencyRow}
            scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
            style={{
              marginLeft: undoInsetStyle.marginLeft,
              marginRight: undoInsetStyle.marginRight
            }}
            contentContainerStyle={{
              marginHorizontal: theme.rem(0.5),
              paddingLeft: insetStyle.paddingLeft,
              paddingRight: insetStyle.paddingRight
            }}
          />
          <SafeSlider
            parentStyle={{
              marginTop: theme.rem(0.5),
              marginBottom: theme.rem(1)
            }}
            disabled={sliderDisabled}
            disabledText={lstrings.send_confirmation_slide_to_confirm}
            onSlidingComplete={handleSlidingComplete}
          />
        </View>
      )}
    </SceneWrapper>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  content: {
    flex: 1
  },
  instructionalText: {
    color: theme.primaryText,
    fontSize: theme.rem(0.75),
    paddingBottom: theme.rem(1),
    paddingHorizontal: theme.rem(1),
    paddingTop: theme.rem(0.5),
    textAlign: 'left'
  }
}))

export const SweepPrivateKeyCalculateFeeScene = React.memo(
  SweepPrivateKeyCalculateFeeComponent
)
