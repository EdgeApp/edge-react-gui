import { add, lt } from 'biggystring'
import {
  asMaybeInsufficientFundsError,
  type EdgeSpendInfo,
  type EdgeTransaction,
  InsufficientFundsError
} from 'edge-core-js'
import * as React from 'react'
import { ActivityIndicator, type ListRenderItemInfo, View } from 'react-native'
import { FlatList } from 'react-native-gesture-handler'

import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { getSpecialCurrencyInfo } from '../../constants/WalletAndCurrencyConstants'
import { useAsyncEffect } from '../../hooks/useAsyncEffect'
import { useHandler } from '../../hooks/useHandler'
import { useWatch } from '../../hooks/useWatch'
import { lstrings } from '../../locales/strings'
import { getExchangeDenom } from '../../selectors/DenominationSelectors'
import { useSelector } from '../../types/reactRedux'
import type { EdgeAppSceneProps, NavigationBase } from '../../types/routerTypes'
import { getWalletName } from '../../util/CurrencyWalletHelpers'
import { getFeeRowError } from '../../util/feeRowError'
import { getMainnetFee } from '../../util/getMainnetFee'
import { getNewAccountAddress } from '../../util/newAccountAddress'
import {
  convertTransactionFeeToDisplayFee,
  truncateDecimals
} from '../../util/utils'
import { SceneWrapper, type SceneWrapperInfo } from '../common/SceneWrapper'
import { showInsufficientFeesModal } from '../modals/InsufficientFeesModal'
import { showToast } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { CreateWalletSelectCryptoRow } from '../themed/CreateWalletSelectCryptoRow'
import { EdgeText } from '../themed/EdgeText'
import { SafeSlider } from '../themed/SafeSlider'
import { SceneHeader } from '../themed/SceneHeader'
import type { MigrateWalletItem } from './MigrateWalletSelectCryptoScene'

export interface MigrateWalletCalculateFeeParams {
  migrateWalletList: MigrateWalletItem[]
}

type Props = EdgeAppSceneProps<'migrateWalletCalculateFee'>

type AssetRowState = string | Error | 'included'
type MakeMaxSpendMethod = (params: {
  tokenIds?: Array<string | null>
  spendTargets: Array<{ publicAddress: string }>
}) => Promise<EdgeTransaction>

const MigrateWalletCalculateFeeComponent: React.FC<Props> = props => {
  const { navigation, route } = props
  const { migrateWalletList } = route.params

  const theme = useTheme()
  const styles = getStyles(theme)

  const account = useSelector(state => state.core.account)
  const exchangeRates = useSelector(state => state.exchangeRates)
  const countryCode = useSelector(state => state.ui.countryCode)
  const displayDenominations = useSelector(state => {
    const { denominationSettings = {} } = state.ui.settings
    return denominationSettings
  })
  const isoFiatCurrencyCode = useSelector(
    state => state.ui.settings.defaultIsoFiat
  )

  const currencyWallets = useWatch(account, 'currencyWallets')

  const mounted = React.useRef<boolean>(true)

  const [feeState, setFeeState] = React.useState<
    Map<string, AssetRowState | undefined>
  >(new Map())
  const [sliderDisabled, setSliderDisabled] = React.useState(true)
  const [migrateWalletsSynced, setMigrateWalletsSynced] = React.useState(false)

  const renderCurrencyRow = useHandler(
    (data: ListRenderItemInfo<MigrateWalletItem>) => {
      const {
        key,
        pluginId,
        tokenId,
        walletType,
        createWalletId: walletId
      } = data.item
      if (walletType == null) return null
      const wallet = currencyWallets[walletId]
      if (wallet == null) return null
      const {
        currencyInfo: { currencyCode }
      } = wallet
      const walletName = getWalletName(wallet)
      const fee = feeState.get(key)

      let rightSide: React.ReactElement
      if (fee == null || !migrateWalletsSynced) {
        rightSide = (
          <ActivityIndicator
            style={{ paddingRight: theme.rem(0.3125) }}
            color={theme.iconTappable}
          />
        )
      } else if (fee instanceof Error) {
        rightSide = (
          <EdgeText
            numberOfLines={2}
            style={{
              color: theme.negativeText,
              fontSize: theme.rem(0.75),
              maxWidth: theme.rem(10)
            }}
          >
            {fee.message}
          </EdgeText>
        )

        // Core errors lose their class crossing the bridge, so match by name:
        const insufficientFundsError = asMaybeInsufficientFundsError(fee)
        if (insufficientFundsError != null) {
          return (
            <CreateWalletSelectCryptoRow
              pluginId={pluginId}
              tokenId={tokenId}
              walletName={walletName}
              rightSide={rightSide}
              onPress={async () => {
                await handleInsufficientFunds(wallet, insufficientFundsError)
              }}
            />
          )
        }
      } else if (fee === 'included') {
        rightSide = (
          <EdgeText
            style={{ color: theme.secondaryText, fontSize: theme.rem(0.75) }}
          >
            {lstrings.string_included}
          </EdgeText>
        )
      } else {
        const fakeEdgeTransaction: EdgeTransaction = {
          blockHeight: 0,
          currencyCode,
          date: 0,
          memos: [],
          isSend: true,
          nativeAmount: '0',
          networkFee: fee,
          networkFees: [],
          ourReceiveAddresses: [],
          signedTx: '',
          tokenId: null,
          txid: '',
          walletId
        }
        const exchangeDenom = getExchangeDenom(wallet.currencyConfig, null)
        const displayDenom =
          displayDenominations[pluginId]?.[currencyCode] ?? exchangeDenom

        const transactionFee = convertTransactionFeeToDisplayFee(
          wallet.currencyInfo.pluginId,
          null,
          isoFiatCurrencyCode,
          exchangeRates,
          fakeEdgeTransaction,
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

  const handleInsufficientFunds = useHandler(async (wallet, error) => {
    await showInsufficientFeesModal({
      coreError: error,
      countryCode,
      navigation: navigation as NavigationBase,
      wallet
    })
  })

  const handleSlidingComplete = useHandler(() => {
    const filteredMigrateWalletList = migrateWalletList.filter(
      asset => typeof feeState.get(asset.key) === 'string'
    )
    navigation.push('migrateWalletCompletion', {
      migrateWalletList: filteredMigrateWalletList
    })
  })

  // Create getMaxSpendable/makeSpend promises for each selected asset. We'll group them by wallet first and then execute all of them while keeping
  // track of which makeSpends are successful so we can enable the slider. A single failure from any of a wallet's assets will cast them all as failures.
  useAsyncEffect(
    async () => {
      if (!migrateWalletsSynced) return

      // This bundles the assets by similar walletId with the main asset (ie. ETH) at the end of each array so its makeSpend is called last
      const bundledWalletAssets: MigrateWalletItem[][] =
        migrateWalletList.reduce((bundles: MigrateWalletItem[][], asset) => {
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

      let successCount = 0
      const walletRoutines = []
      for (const bundle of bundledWalletAssets) {
        const wallet = currencyWallets[bundle[bundle.length - 1].createWalletId]
        const {
          currencyInfo: { pluginId }
        } = wallet
        let feeTotal = '0'
        const bundlesFeeTotals = new Map<string, AssetRowState>(
          bundle.map(item => [item.key, '0'])
        )

        const failBundle = (error: unknown): void => {
          const rowError = getFeeRowError(error, `${pluginId} migration`)
          for (const key of bundlesFeeTotals.keys()) {
            bundlesFeeTotals.set(key, rowError)
          }
        }

        const getDestination = async (): Promise<string> => {
          // The destination is a wallet that has never been used:
          const newAccountAddress = await getNewAccountAddress(wallet)
          if (newAccountAddress != null) return newAccountAddress

          const { dummyPublicAddress } = getSpecialCurrencyInfo(pluginId)
          if (dummyPublicAddress != null) return dummyPublicAddress

          const addresses = await wallet.getAddresses({ tokenId: null })
          if (addresses.length === 0) throw new Error('No address to price')
          return addresses[0].publicAddress
        }

        let assetSpendRoutines: Array<(publicAddress: string) => Promise<void>>
        if (
          (wallet.otherMethods.makeMaxSpend as
            | MakeMaxSpendMethod
            | undefined) != null
        ) {
          assetSpendRoutines = [
            async publicAddress => {
              const tokenIds = bundle.map(item => item.tokenId)
              const edgeTransaction = await (
                wallet.otherMethods.makeMaxSpend as MakeMaxSpendMethod
              )({
                tokenIds,
                spendTargets: [{ publicAddress }]
              })
              const txFee = getMainnetFee(edgeTransaction)
              for (const item of bundle) {
                bundlesFeeTotals.set(
                  item.key,
                  item.tokenId == null ? txFee : 'included'
                )
              }
            }
          ]
        } else {
          // Create an array of async functions to call that will spend each
          // asset in the bundle.
          assetSpendRoutines = bundle.map((asset, i) => {
            return async publicAddress => {
              const spendInfo: EdgeSpendInfo = {
                tokenId: asset.tokenId,
                spendTargets: [{ publicAddress }],
                networkFeeOption: 'standard'
              }

              const maxAmount = await wallet.getMaxSpendable(spendInfo)
              if (maxAmount === '0') {
                throw new InsufficientFundsError({ tokenId: asset.tokenId })
              }
              const maxSpendInfo = {
                ...spendInfo,
                spendTargets: [{ publicAddress, nativeAmount: maxAmount }]
              }
              const edgeTransaction = await wallet.makeSpend(maxSpendInfo)
              const txFee = getMainnetFee(edgeTransaction)
              bundlesFeeTotals.set(asset.key, txFee)
              feeTotal = add(feeTotal, txFee)

              // While imperfect, sanity check that the total fee spent so far to send tokens + fee to send mainnet currency is under the total mainnet balance
              if (
                i === bundle.length - 1 &&
                lt(wallet.balanceMap.get(null) ?? '0', feeTotal)
              ) {
                throw new InsufficientFundsError({
                  tokenId: null,
                  networkFee: feeTotal
                })
              }
            }
          })
        }

        walletRoutines.push(async () => {
          // The first failure stops the bundle. Moving the rest would take the
          // mainnet balance the failed token needs for its fee:
          try {
            const publicAddress = await getDestination()
            for (const spendRoutine of assetSpendRoutines) {
              await spendRoutine(publicAddress)
            }
          } catch (error: unknown) {
            failBundle(error)
          }

          const success = [...bundlesFeeTotals.values()].some(
            value => !(value instanceof Error)
          )
          if (success) successCount++

          if (mounted.current) {
            setFeeState(
              prevState => new Map([...prevState, ...bundlesFeeTotals])
            )
          }
        })
      }

      await Promise.all(
        walletRoutines.map(async routine => {
          await routine()
        })
      )

      if (mounted.current && successCount > 0) {
        setSliderDisabled(false)
      }

      return () => {
        mounted.current = false
      }
    },
    [migrateWalletsSynced],
    'MigrateWalletCalculateFeeComponent'
  )

  // Wait for wallets to sync
  React.useEffect(() => {
    const migrateWalletIds = migrateWalletList.map(item => item.createWalletId)
    let settleTimeout: ReturnType<typeof setTimeout> | undefined

    const updateProgress = (): void => {
      const syncedWallets = migrateWalletIds.filter(walletId => {
        const wallet = currencyWallets[walletId]

        return (
          // Count the number of wallets that are fully synced
          wallet.syncRatio >= 1
        )
      }).length

      if (syncedWallets === migrateWalletIds.length) {
        // HACK: Balances are not ready yet immediately after syncRatio === 1.
        // Wait a bit before checking for sufficient balances for fees.
        settleTimeout ??= setTimeout(() => {
          setMigrateWalletsSynced(true)
        }, 5000)
      }
    }

    showToast(lstrings.fragment_transaction_list_tx_synchronizing)
    updateProgress()

    // Set up listeners for each wallet's syncRatio
    const unsubscribers = migrateWalletIds.map(walletId => {
      const wallet = currencyWallets[walletId]
      return wallet.watch('syncRatio', updateProgress)
    })

    // Clean up listeners when component unmounts or dependencies change
    return () => {
      clearTimeout(settleTimeout)
      unsubscribers.forEach(unsubscribe => {
        unsubscribe()
      })
    }
  }, [currencyWallets, migrateWalletList])

  const keyExtractor = useHandler((item: MigrateWalletItem) => item.key)

  const renderContent = ({
    insetStyle,
    undoInsetStyle
  }: SceneWrapperInfo): React.ReactElement => {
    return (
      <View style={styles.content}>
        <SceneHeader
          title={lstrings.migrate_wallets_calculate_fee_title}
          withTopMargin
        />
        <EdgeText style={styles.instructionalText} numberOfLines={4}>
          {lstrings.migrate_wallet_instructions_fragment}
        </EdgeText>
        <FlatList
          automaticallyAdjustContentInsets={false}
          style={{
            marginLeft: undoInsetStyle.marginLeft,
            marginRight: undoInsetStyle.marginRight
          }}
          data={migrateWalletList}
          extraData={feeState}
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

export const MigrateWalletCalculateFeeScene = React.memo(
  MigrateWalletCalculateFeeComponent
)
