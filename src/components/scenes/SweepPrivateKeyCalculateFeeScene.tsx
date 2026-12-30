import { add, lt, sub } from 'biggystring'
import {
  asMaybeInsufficientFundsError,
  type EdgeCurrencyWallet,
  type EdgeMemoryWallet,
  type EdgeSpendInfo,
  type EdgeTokenId,
  type EdgeTransaction,
  InsufficientFundsError
} from 'edge-core-js'
import * as React from 'react'
import { ActivityIndicator, type ListRenderItemInfo, View } from 'react-native'
import { FlatList } from 'react-native-gesture-handler'

import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { useAsyncEffect } from '../../hooks/useAsyncEffect'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { getExchangeDenom } from '../../selectors/DenominationSelectors'
import { useSelector } from '../../types/reactRedux'
import type { EdgeAppSceneProps } from '../../types/routerTypes'
import { getFeeRowError } from '../../util/feeRowError'
import { getMainnetFee } from '../../util/getMainnetFee'
import {
  convertTransactionFeeToDisplayFee,
  truncateDecimals
} from '../../util/utils'
import { SceneWrapper, type SceneWrapperInfo } from '../common/SceneWrapper'
import { showError } from '../services/AirshipInstance'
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
type AssetTxState = EdgeTransaction | Error | 'included'
type MakeMaxSpendMethod = (params: {
  tokenIds?: EdgeTokenId[]
  spendTargets: Array<{ publicAddress: string }>
}) => Promise<EdgeTransaction>

const SweepPrivateKeyCalculateFeeComponent: React.FC<Props> = props => {
  const { navigation, route } = props
  const { memoryWallet, receivingWallet, sweepPrivateKeyList } = route.params

  const theme = useTheme()
  const styles = getStyles(theme)

  const defaultFiat = useSelector(state => state.ui.settings.defaultIsoFiat)
  const exchangeRates = useSelector(state => state.exchangeRates)
  const displayDenominations = useSelector(state => {
    const { denominationSettings = {} } = state.ui.settings
    return denominationSettings
  })

  React.useEffect(() => {
    const unsubscribe = navigation.addListener('beforeRemove', ev => {
      if (sweepPrivateKeyList.length === 1) {
        memoryWallet.close().catch((error: unknown) => {
          console.warn('Cannot close the swept key wallet:', error)
        })
      }
    })
    return unsubscribe
  }, [memoryWallet, navigation, sweepPrivateKeyList.length])

  const mounted = React.useRef<boolean>(true)

  const [transactionState, setTransactionState] = React.useState<
    Map<string, AssetTxState>
  >(new Map())
  const [sliderDisabled, setSliderDisabled] = React.useState(true)

  const renderCurrencyRow = useHandler(
    (data: ListRenderItemInfo<SweepPrivateKeyItem>) => {
      const { key, pluginId, tokenId } = data.item

      if (receivingWallet == null) return null
      const {
        currencyInfo: { currencyCode }
      } = receivingWallet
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
            numberOfLines={2}
            style={{
              color: theme.negativeText,
              fontSize: theme.rem(0.75),
              maxWidth: theme.rem(10)
            }}
          >
            {tx.message}
          </EdgeText>
        )

        // Core errors lose their class crossing the bridge, so match by name:
        const insufficientFundsError = asMaybeInsufficientFundsError(tx)
        if (insufficientFundsError != null) {
          return (
            <CreateWalletSelectCryptoRow
              pluginId={pluginId}
              tokenId={tokenId}
              walletName=""
              rightSide={rightSide}
              onPress={handleInsufficientFunds}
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
        const exchangeDenom = getExchangeDenom(
          receivingWallet.currencyConfig,
          null
        )
        const displayDenom =
          displayDenominations[pluginId]?.[currencyCode] ?? exchangeDenom

        const transactionFee = convertTransactionFeeToDisplayFee(
          receivingWallet.currencyInfo.pluginId,
          null,
          defaultFiat,
          exchangeRates,
          tx,
          displayDenom,
          exchangeDenom
        )
        const fiatAmount =
          transactionFee.fiatAmount === '0'
            ? '0'
            : ` ${transactionFee.fiatAmount}`
        const feeSyntax = `${
          transactionFee.cryptoSymbol ?? ''
        } ${truncateDecimals(transactionFee.cryptoAmount)} (${
          transactionFee.fiatSymbol ?? ''
        }${fiatAmount})`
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

  // The private key's own address pays the fee, so adding funds to the
  // receiving wallet would not help:
  const handleInsufficientFunds = useHandler(() => {
    showError(lstrings.private_key_modal_sweep_insufficient_funds, {
      trackError: false
    })
  })

  const handleSlidingComplete = useHandler(() => {
    const unsignedEdgeTransactions: EdgeTransaction[] = []
    for (const item of sweepPrivateKeyList) {
      const tx = transactionState.get(item.key)
      if (tx == null || tx instanceof Error || tx === 'included') continue
      unsignedEdgeTransactions.push(tx)
    }
    const hasIncludedAssets = sweepPrivateKeyList.some(
      item => transactionState.get(item.key) === 'included'
    )
    const completionParams: SweepPrivateKeyCompletionParams = {
      memoryWallet,
      receivingWallet,
      sweepPrivateKeyList,
      unsignedEdgeTransactions,
      hasIncludedAssets
    }
    navigation.push('sweepPrivateKeyCompletion', completionParams)
  })

  // Create getMaxSpendable/makeSpend promises for each selected asset. We'll group them by wallet first and then execute all of them while keeping
  // track of which makeSpends are successful so we can enable the slider. A single failure from any of a wallet's assets will cast them all as failures.
  useAsyncEffect(
    async () => {
      const tokenItems = [...sweepPrivateKeyList]
      const mainnetItem = tokenItems.splice(
        sweepPrivateKeyList.length - 1,
        1
      )[0]
      let enableSlider = false
      try {
        const addresses = await receivingWallet.getAddresses({ tokenId: null })
        if (addresses.length === 0) throw new Error('No addresses available')
        const { publicAddress } =
          addresses.find(address => address.addressType === 'publicAddress') ??
          addresses[0]
        if (
          ((memoryWallet as any).otherMethods?.makeMaxSpend as
            | MakeMaxSpendMethod
            | undefined) != null
        ) {
          const tokenIds = sweepPrivateKeyList.map(item => item.tokenId)
          const edgeTransaction = await (
            (memoryWallet as any).otherMethods
              .makeMaxSpend as MakeMaxSpendMethod
          )({
            tokenIds,
            spendTargets: [{ publicAddress }]
          })
          setTransactionState(
            new Map(
              sweepPrivateKeyList.map(item => [
                item.key,
                item.tokenId == null ? edgeTransaction : 'included'
              ])
            )
          )
          enableSlider = true
        } else {
          let feeTotal = '0'
          const getMax = async (
            asset: SweepPrivateKeyItem,
            numPendingTxs: number
          ): Promise<Error | undefined> => {
            const fakeEdgeTransaction: EdgeTransaction = {
              blockHeight: 0,
              currencyCode: '',
              date: 0,
              memos: [],
              isSend: true,
              nativeAmount: '0',
              networkFee: '0',
              networkFees: [],
              ourReceiveAddresses: [],
              signedTx: '',
              tokenId: null,
              txid: '',
              walletId: ''
            }

            const spendInfo: EdgeSpendInfo = {
              tokenId: asset.tokenId,
              spendTargets: [{ publicAddress }],
              networkFeeOption: 'standard',
              pendingTxs: Array.from(
                { length: numPendingTxs },
                () => fakeEdgeTransaction
              )
            }

            try {
              const maxAmount = await memoryWallet.getMaxSpendable(spendInfo)
              if (maxAmount === '0') {
                throw new InsufficientFundsError({ tokenId: asset.tokenId })
              }
              let nativeAmount = maxAmount
              if (asset.tokenId === null) {
                nativeAmount = sub(nativeAmount, feeTotal)
              }
              const maxSpendInfo = {
                ...spendInfo,
                spendTargets: [{ publicAddress, nativeAmount }]
              }
              const edgeTransaction = await memoryWallet.makeSpend(maxSpendInfo)
              const txFee = getMainnetFee(edgeTransaction)
              setTransactionState(
                prevState =>
                  new Map([...prevState, [asset.key, edgeTransaction]])
              )
              feeTotal = add(feeTotal, txFee)
              // While imperfect, sanity check that the total fee spent so far to send tokens + fee to send mainnet currency is under the total mainnet balance
              if (lt(memoryWallet.balanceMap.get(null) ?? '0', feeTotal)) {
                throw new InsufficientFundsError({
                  tokenId: null,
                  networkFee: feeTotal
                })
              }
              enableSlider = true
              return undefined
            } catch (error: unknown) {
              const rowError = getFeeRowError(error, 'key sweep')
              setTransactionState(
                prevState => new Map([...prevState, [asset.key, rowError]])
              )
              return rowError
            }
          }

          // Only count tokens that will be sent. A skipped nonce would leave
          // every later transaction pending:
          let pricedCount = 0
          let tokenError: Error | undefined
          for (const item of tokenItems) {
            const error = await getMax(item, pricedCount)
            if (error == null) pricedCount++
            else tokenError ??= error
          }
          if (tokenError != null && mainnetItem.tokenId == null) {
            // Sweeping the mainnet balance would take what the failed token
            // needs for its fee:
            setTransactionState(
              prevState =>
                new Map([...prevState, [mainnetItem.key, tokenError]])
            )
          } else {
            await getMax(mainnetItem, pricedCount)
          }
        }
      } catch (error: unknown) {
        const rowError = getFeeRowError(error, 'key sweep')
        setTransactionState(
          new Map(sweepPrivateKeyList.map(item => [item.key, rowError]))
        )
      }

      if (enableSlider && mounted.current) {
        setSliderDisabled(false)
      }

      return () => {
        mounted.current = false
      }
    },
    [],
    'SweepPrivateKeyCalculateFeeComponent'
  )

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const extraData = React.useMemo(() => [], [transactionState, exchangeRates])
  const keyExtractor = useHandler((item: SweepPrivateKeyItem) => item.key)

  const renderContent = ({
    insetStyle,
    undoInsetStyle
  }: SceneWrapperInfo): React.ReactElement => {
    return (
      <View style={styles.content}>
        <SceneHeader
          title={lstrings.sweep_private_key_calculate_fee_title}
          withTopMargin
        />
        <EdgeText style={styles.instructionalText} numberOfLines={4}>
          {lstrings.sweep_private_key_instructions_fragment}
        </EdgeText>
        <FlatList
          automaticallyAdjustContentInsets={false}
          style={{
            marginLeft: undoInsetStyle.marginLeft,
            marginRight: undoInsetStyle.marginRight
          }}
          data={sweepPrivateKeyList}
          extraData={extraData}
          keyExtractor={keyExtractor}
          renderItem={renderCurrencyRow}
          scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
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
    )
  }

  return <SceneWrapper>{renderContent}</SceneWrapper>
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
