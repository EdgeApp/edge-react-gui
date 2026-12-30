import { div, eq, gt, toFixed } from 'biggystring'
import { asMaybe } from 'cleaners'
import type { EdgeCurrencyWallet, EdgeTokenId } from 'edge-core-js'
import * as React from 'react'
import { Image, View } from 'react-native'
import { sprintf } from 'sprintf-js'

import { updateStakingPosition } from '../../../actions/scene/StakingActions'
import { useAsyncEffect } from '../../../hooks/useAsyncEffect'
import { useDisplayDenom } from '../../../hooks/useDisplayDenom'
import { useSyncBlockedSpend } from '../../../hooks/useSyncBlockedSpend'
import { useWatch } from '../../../hooks/useWatch'
import { lstrings } from '../../../locales/strings'
import {
  type ChangeQuote,
  type ChangeQuoteRequest,
  type QuoteAllocation,
  type StakeAssetInfo,
  StakeBelowLimitError,
  type StakePlugin,
  type StakePolicy,
  StakePoolFullError
} from '../../../plugins/stake-plugins/types'
import { getExchangeDenom } from '../../../selectors/DenominationSelectors'
import { useDispatch, useSelector } from '../../../types/reactRedux'
import type { EdgeAppSceneProps } from '../../../types/routerTypes'
import { getCurrencyIconUris } from '../../../util/CdnUris'
import { getWalletName } from '../../../util/CurrencyWalletHelpers'
import { getStakeErrorMessage } from '../../../util/stakeErrorUtils'
import {
  enableStakeTokens,
  getPolicyIconUris,
  getPositionAllocations
} from '../../../util/stakeUtils'
import { zeroString } from '../../../util/utils'
import { AlertCardUi4 } from '../../cards/AlertCard'
import { EdgeCard } from '../../cards/EdgeCard'
import { SyncBlockedCard } from '../../cards/SyncBlockedCard'
import { WarningCard } from '../../cards/WarningCard'
import { EdgeAnim } from '../../common/EdgeAnim'
import { SceneWrapper } from '../../common/SceneWrapper'
import { withWallet } from '../../hoc/withWallet'
import { SceneContainer } from '../../layout/SceneContainer'
import { ButtonsModal } from '../../modals/ButtonsModal'
import {
  FlipInputModal2,
  type FlipInputModalResult
} from '../../modals/FlipInputModal2'
import { FlashNotification } from '../../navigation/FlashNotification'
import { FillLoader } from '../../progress-indicators/FillLoader'
import { EdgeRow } from '../../rows/EdgeRow'
import { Airship, showError } from '../../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../../services/ThemeContext'
import { Alert } from '../../themed/Alert'
import { EdgeText } from '../../themed/EdgeText'
import { asPrivateNetworkingSetting } from '../../themed/MaybePrivateNetworkingSetting'
import { SafeSlider } from '../../themed/SafeSlider'
import { CryptoFiatAmountTile } from '../../tiles/CryptoFiatAmountTile'
import { EditableAmountTile } from '../../tiles/EditableAmountTile'
import { ErrorTile } from '../../tiles/ErrorTile'

export interface StakeModifyParams {
  title: string
  stakePlugin: StakePlugin
  stakePolicy: StakePolicy
  walletId: string
  modification: ChangeQuoteRequest['action']
}

interface Props extends EdgeAppSceneProps<'stakeModify'> {
  wallet: EdgeCurrencyWallet
}

const StakeModifySceneComponent: React.FC<Props> = props => {
  const { navigation, route, wallet } = props
  const { modification, title, stakePlugin, stakePolicy } = route.params
  const dispatch = useDispatch()
  const {
    claimLanguage,
    stakePolicyId,
    stakeWarning,
    unstakeWarning,
    claimWarning,
    disableMaxStake,
    mustMaxUnstake
  } = stakePolicy
  const stakePosition = useSelector(
    state =>
      state.staking.walletStakingMap[wallet.id].stakePositionMap[stakePolicyId]
  )
  const existingAllocations = React.useMemo(
    () => getPositionAllocations(stakePosition),
    [stakePosition]
  )

  // Hooks
  const guiExchangeRates = useSelector(state => state.exchangeRates)
  const nativeAssetDenomination = useDisplayDenom(wallet.currencyConfig, null)

  const userSettings = useWatch(wallet.currencyConfig, 'userSettings')
  const syncBlocked = useSyncBlockedSpend(wallet)
  const isNymActive =
    asMaybe(asPrivateNetworkingSetting)(userSettings)?.networkPrivacy === 'nym'

  // ChangeQuote that gets rendered in the rows
  const [changeQuote, setChangeQuote] = React.useState<ChangeQuote | null>(null)
  const changeQuoteAllocations =
    changeQuote?.allocations ??
    stakePolicy.stakeAssets.reduce(
      (quoteAllocations: QuoteAllocation[], asset) => {
        if (modification === 'stake' || modification === 'unstake') {
          quoteAllocations.push({
            allocationType: modification,
            pluginId: asset.pluginId,
            tokenId: asset.tokenId,
            currencyCode: asset.currencyCode,
            nativeAmount: '0'
          })
        }
        return quoteAllocations
      },
      []
    )
  const { quoteInfo } = changeQuote ?? {}

  // Request that the user will modify, triggering a ChangeQuote recalculation
  const account = useSelector(state => state.core.account)
  const [changeQuoteRequest, setChangeQuoteRequest] =
    React.useState<ChangeQuoteRequest>({
      action: modification,
      stakePolicyId: stakePolicy.stakePolicyId,
      tokenId: null,
      currencyCode: '',
      nativeAmount: '0',
      wallet,
      account
    })

  // Slider state
  const [sliderLocked, setSliderLocked] = React.useState(false)

  // Error message tile contents
  const [errorMessage, setErrorMessage] = React.useState('')

  // Ensure required tokens are enabled
  useAsyncEffect(
    async () => {
      await enableStakeTokens(wallet, stakePolicy)
    },
    [],
    'StakeModifyScene'
  )

  React.useEffect(() => {
    // Initialize the claim row since the user would never modify the amount
    if (modification === 'claim' && changeQuoteRequest.nativeAmount === '0') {
      setChangeQuoteRequest({
        ...changeQuoteRequest,
        currencyCode: stakePolicy.rewardAssets[0].currencyCode,
        nativeAmount: existingAllocations.earned[0].nativeAmount
      })
    } else if (
      (modification === 'stake' || modification === 'unstake') &&
      stakePolicy.isLiquidStaking === true
    ) {
      setChangeQuoteRequest({
        ...changeQuoteRequest,
        currencyCode: stakePolicy.rewardAssets[0].currencyCode,
        nativeAmount: '1' // Amounts for liquid staking are a noop
      })
    } else if (modification === 'unstake' && mustMaxUnstake === true) {
      setChangeQuoteRequest({
        ...changeQuoteRequest,
        currencyCode: stakePolicy.rewardAssets[0].currencyCode,
        nativeAmount: existingAllocations?.staked[0]?.nativeAmount
      })
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // An Effect for updating the ChangeQuote triggered by changes to changeQuoteRequest
  React.useEffect(() => {
    let abort = false
    if (changeQuoteRequest.nativeAmount !== '0') {
      setChangeQuote(null)
      setSliderLocked(true)
      // Setup the request and get calculated values
      stakePlugin
        .fetchChangeQuote(changeQuoteRequest)
        .then((changeQuote: ChangeQuote) => {
          if (abort) return
          // Success, clear error msg and set change quote to trigger re-render
          setErrorMessage('')
          setChangeQuote(changeQuote)
        })
        .catch((err: unknown) => {
          if (abort) return
          // Display error msg tile
          if (err instanceof StakeBelowLimitError) {
            const { currencyCode, nativeMin } = err
            let errMessage =
              changeQuoteRequest.action === 'stake'
                ? lstrings.stake_error_stake_below_minimum
                : lstrings.stake_error_unstake_below_minimum
            if (nativeMin != null) {
              const { multiplier } = getExchangeDenom(
                wallet.currencyConfig,
                changeQuoteRequest.tokenId
              )
              const minExchangeAmount = div(
                nativeMin,
                multiplier,
                multiplier.length
              )
              errMessage += `: ${minExchangeAmount} ${currencyCode}`
              setErrorMessage(errMessage)
            } else {
              setErrorMessage(errMessage)
            }
          } else if (err instanceof StakePoolFullError) {
            const { currencyCode } = err
            const errMessage = sprintf(
              lstrings.state_error_pool_full_s,
              currencyCode
            )
            setErrorMessage(errMessage)
          } else {
            // Show the real error in the on-scene error field rather than a
            // scary popup alert plus a generic "unknown error occurred".
            setErrorMessage(
              getStakeErrorMessage(err, {
                action: changeQuoteRequest.action,
                nativeCurrencyCode: wallet.currencyInfo.currencyCode
              })
            )
          }
        })
        .finally(() => {
          if (abort) return
          setSliderLocked(false)
        })
    }
    return () => {
      abort = true
    }
  }, [changeQuoteRequest, wallet, stakePlugin])

  //
  // Handlers
  //

  const existingStaked = existingAllocations.staked ?? []
  const handleMaxButtonPress =
    (modTokenId: EdgeTokenId, modCurrencyCode: string) => (): void => {
      // TODO: Move max amountlogic into stake plugin
      if (changeQuoteRequest != null) {
        if (modification === 'unstake') {
          const allocationToMod = existingStaked.find(
            positionAllocation => positionAllocation.tokenId === modTokenId
          )
          if (allocationToMod == null)
            throw new Error(`Existing stake not found for ${modTokenId}`)
          setChangeQuoteRequest({
            ...changeQuoteRequest,
            currencyCode: modCurrencyCode,
            tokenId: modTokenId,
            nativeAmount: allocationToMod.nativeAmount
          })
        } else if (modification === 'stake' && existingStaked.length === 1) {
          setChangeQuoteRequest({
            ...changeQuoteRequest,
            currencyCode: modCurrencyCode,
            tokenId: modTokenId,
            nativeAmount: wallet.balanceMap.get(modTokenId) ?? '0'
          })
        }
      }
    }

  const handleSlideComplete = (reset: () => void): void => {
    const message = {
      stake: lstrings.stake_change_stake_success,
      unstake: lstrings.stake_change_unstake_success,
      claim:
        claimLanguage?.successMessage ?? lstrings.stake_change_claim_success,
      unstakeExact: ''
    }

    if (changeQuote != null) {
      setSliderLocked(true)
      changeQuote
        .approve()
        .then(() => {
          Airship.show(bridge => (
            <FlashNotification
              bridge={bridge}
              message={message[modification]}
              onPress={() => {}}
            />
          )).catch((err: unknown) => {
            showError(err)
          })
          navigation.pop()

          // Update staking position:
          dispatch({ type: 'STAKING/START_LOADING', walletId: wallet.id })
          // Set a timeout to let Kiln API update before fetching new position
          setTimeout(() => {
            // Get the new position
            dispatch(
              updateStakingPosition(
                stakePlugin,
                stakePolicy.stakePolicyId,
                wallet,
                account
              )
            )
              .catch((err: unknown) => {
                showError(err)
              })
              .finally(() => {
                dispatch({
                  type: 'STAKING/FINISH_LOADING',
                  walletId: wallet.id
                })
              })
          }, 10000)
        })
        .catch((err: unknown) => {
          // Surface the real error in the on-scene error field instead of a
          // scary popup alert plus a generic "unknown error occurred". The
          // insufficient-funds failure lands here rather than on the quote
          // fetch, because the balance is only checked when the change quote
          // is signed and broadcast.
          setErrorMessage(
            getStakeErrorMessage(err, {
              action: changeQuoteRequest.action,
              nativeCurrencyCode: wallet.currencyInfo.currencyCode
            })
          )
        })
        .finally(() => {
          setSliderLocked(false)
          reset()
        })
    } else {
      reset()
    }
  }

  const handleShowFlipInputModal =
    (currencyCode: string, tokenId: EdgeTokenId): (() => void) =>
    (): void => {
      const header =
        modification === 'stake'
          ? lstrings.stake_modal_modify_stake_title
          : lstrings.stake_modal_modify_unstake_title

      // TODO: Max button needs to be enabled after max calculation for
      // multi-asset staking is fully implemented and working in plugin
      // Also disable if the policy explicity disables it.
      const hideMaxButton =
        existingStaked.length > 1 || (disableMaxStake ?? false)
      const changeQuoteAllocation = changeQuoteAllocations.find(
        allocation => allocation.tokenId === tokenId
      )
      const changeQuoteAllocationNativeAmount =
        changeQuoteAllocation?.nativeAmount ?? '0'

      Airship.show<FlipInputModalResult>(bridge => (
        <FlipInputModal2
          bridge={bridge}
          wallet={wallet}
          tokenId={tokenId}
          feeTokenId={null}
          startNativeAmount={
            eq(changeQuoteAllocationNativeAmount, '0')
              ? undefined
              : changeQuoteAllocationNativeAmount
          }
          onAmountsChanged={() => {}}
          onMaxSet={handleMaxButtonPress(tokenId, currencyCode)}
          headerText={sprintf(header, getWalletName(wallet))}
          hideMaxButton={hideMaxButton}
        />
      ))
        .then(({ nativeAmount, exchangeAmount }) => {
          // set the modified amount
          if (nativeAmount !== '0')
            setChangeQuoteRequest({
              ...changeQuoteRequest,
              currencyCode,
              nativeAmount
            })
        })
        .catch((err: unknown) => {
          showError(err)
        })
    }

  const handlePressStakingFee =
    (modification: ChangeQuoteRequest['action']): (() => Promise<void>) =>
    async (): Promise<void> => {
      let title: string
      let message: string
      if (modification === 'stake') {
        title = lstrings.stake_estimated_staking_fee
        message = lstrings.stake_staking_fee_message
      } else {
        title = lstrings.stake_estimated_unstaking_fee
        message = lstrings.stake_unstaking_fee_message
      }

      await Airship.show<'ok' | undefined>(bridge => (
        <ButtonsModal
          bridge={bridge}
          title={title}
          message={message}
          buttons={{
            ok: { label: lstrings.string_ok }
          }}
        />
      ))
    }

  const handlePressFutureUnstakingFee = async (): Promise<void> => {
    await Airship.show<'ok' | undefined>(bridge => (
      <ButtonsModal
        bridge={bridge}
        title={lstrings.stake_future_unstaking_fee}
        message={lstrings.stake_future_unstaking_fee_message}
        buttons={{
          ok: { label: lstrings.string_ok }
        }}
      />
    ))
  }

  const handlePressBreakEvenDays = async (): Promise<void> => {
    await Airship.show<'ok' | undefined>(bridge => (
      <ButtonsModal
        bridge={bridge}
        title={lstrings.stake_break_even_time}
        message={lstrings.stake_break_even_time_message}
        buttons={{
          ok: { label: lstrings.string_ok }
        }}
      />
    ))
  }

  // Renderers
  const theme = useTheme()
  const styles = getStyles(theme)

  const renderEditableQuoteAmountRow = (
    quoteAllocation: QuoteAllocation
  ): React.ReactElement => {
    const {
      currencyCode,
      pluginId,
      tokenId,
      allocationType,
      lockInputs = false
    } = quoteAllocation
    quoteAllocation =
      allocationType === 'unstake' && mustMaxUnstake === true
        ? {
            allocationType,
            pluginId,
            tokenId,
            currencyCode,
            nativeAmount: existingAllocations?.staked[0]?.nativeAmount ?? '0'
          }
        : quoteAllocation

    const quoteCurrencyCode = currencyCode
    const quoteDenom = getExchangeDenom(
      account.currencyConfig[pluginId],
      tokenId
    )

    const isClaim = allocationType === 'claim'

    const title =
      allocationType === 'stake'
        ? sprintf(lstrings.stake_amount_s_stake, quoteCurrencyCode)
        : isClaim
        ? claimLanguage?.amountLabel ??
          sprintf(lstrings.stake_amount_claim, quoteCurrencyCode)
        : sprintf(lstrings.stake_amount_s_unstake, quoteCurrencyCode)

    const nativeAmount = zeroString(quoteAllocation?.nativeAmount)
      ? ''
      : quoteAllocation?.nativeAmount ?? ''

    return (
      <EdgeCard key={`${allocationType}${pluginId}${currencyCode}`}>
        <EditableAmountTile
          title={title}
          key={allocationType + pluginId + currencyCode}
          exchangeRates={guiExchangeRates}
          nativeAmount={nativeAmount}
          pluginId={pluginId}
          tokenId={tokenId}
          exchangeDenomination={quoteDenom}
          displayDenomination={quoteDenom}
          lockInputs={
            lockInputs ||
            isClaim ||
            (mustMaxUnstake === true && allocationType === 'unstake')
          }
          onPress={handleShowFlipInputModal(currencyCode, tokenId)}
        />
      </EdgeCard>
    )
  }

  const renderStakeFeeAmountRow = (
    modification: ChangeQuoteRequest['action'],
    asset: StakeAssetInfo
  ): React.ReactElement | null => {
    if (
      !(
        modification === 'stake' ||
        modification === 'unstake' ||
        modification === 'claim'
      )
    )
      return null
    const { pluginId, tokenId } = asset
    const quoteAllocation: QuoteAllocation | undefined =
      changeQuote != null
        ? changeQuote.allocations.find(
            allocation =>
              allocation.allocationType === 'deductedFee' &&
              allocation.pluginId === pluginId &&
              allocation.tokenId === tokenId
          )
        : undefined
    if (quoteAllocation == null) return null

    const quoteDenom = getExchangeDenom(
      account.currencyConfig[pluginId],
      tokenId
    )
    const title =
      modification === 'stake'
        ? lstrings.stake_estimated_staking_fee
        : lstrings.stake_estimated_unstaking_fee

    return (
      <CryptoFiatAmountTile
        type="questionable"
        title={title}
        nativeCryptoAmount={quoteAllocation?.nativeAmount ?? '0'}
        tokenId={tokenId}
        currencyConfig={account.currencyConfig[pluginId]}
        denomination={quoteDenom}
        onPress={handlePressStakingFee(modification)}
      />
    )
  }

  const renderFutureUnstakeFeeAmountRow = (
    modification: ChangeQuoteRequest['action'],
    asset: StakeAssetInfo
  ): React.ReactElement | null => {
    if (modification !== 'stake') return null
    const { pluginId, tokenId } = asset
    const quoteAllocation: QuoteAllocation | undefined =
      changeQuote != null
        ? changeQuote.allocations.find(
            allocation =>
              allocation.allocationType === 'futureUnstakeFee' &&
              allocation.pluginId === pluginId &&
              allocation.tokenId === tokenId
          )
        : undefined
    if (quoteAllocation == null) return null

    const quoteDenom = getExchangeDenom(
      account.currencyConfig[pluginId],
      tokenId
    )

    return (
      <CryptoFiatAmountTile
        type="questionable"
        title={lstrings.stake_future_unstaking_fee}
        nativeCryptoAmount={quoteAllocation?.nativeAmount ?? '0'}
        tokenId={tokenId}
        currencyConfig={account.currencyConfig[pluginId]}
        denomination={quoteDenom}
        onPress={handlePressFutureUnstakingFee}
      />
    )
  }

  const renderBreakEvenDays = (): React.ReactElement => {
    const { breakEvenDays = 0 } = quoteInfo ?? {}
    const months = toFixed(breakEvenDays / 30, 1, 1)
    const days = toFixed(breakEvenDays, 0, 0)

    let message: string
    if (breakEvenDays > 60) {
      message = sprintf(lstrings.stake_break_even_days_months_s, days, months)
    } else {
      message = sprintf(lstrings.stake_break_even_days_s, days)
    }
    return (
      <EdgeCard>
        <EdgeRow
          rightButtonType="questionable"
          title={lstrings.stake_break_even_time}
          onPress={handlePressBreakEvenDays}
        >
          <EdgeText>{message}</EdgeText>
        </EdgeRow>
      </EdgeCard>
    )
  }

  const renderWarning = (): React.ReactElement | null => {
    let warningMessage: string | null = null

    switch (modification) {
      case 'stake':
        if (stakeWarning == null) return null
        warningMessage = stakeWarning
        break
      case 'claim':
        if (claimWarning == null) return null
        warningMessage = claimWarning
        break
      case 'unstake':
        if (unstakeWarning == null) return null
        warningMessage = unstakeWarning
        break
      default:
        return null
    }

    return warningMessage == null ? null : (
      <Alert
        key="warning"
        marginRem={[0, 1, 0, 1]}
        title={lstrings.wc_smartcontract_warning_title}
        message={warningMessage}
        numberOfLines={0}
        type="warning"
      />
    )
  }

  const renderNymWarning = (): React.ReactElement | null => {
    if (!isNymActive) return null

    return (
      <EdgeAnim
        enter={{ type: 'fadeInUp', distance: 60 }}
        exit={{ type: 'fadeOutDown' }}
      >
        <AlertCardUi4
          type="warning"
          title={lstrings.settings_nym_mixnet_warning_title}
          body={lstrings.settings_nym_mixnet_warning_body}
          marginRem={[0, 0.5, 0, 0.5]}
        />
      </EdgeAnim>
    )
  }

  const renderChangeQuoteAmountTiles = (
    modification: ChangeQuoteRequest['action']
  ): React.ReactElement => {
    const networkFeeQuote = changeQuoteAllocations.find(
      allocation => allocation.allocationType === 'networkFee'
    )
    const stakeUnstakeAllocations = changeQuoteAllocations.filter(
      alloc =>
        alloc.allocationType === 'stake' || alloc.allocationType === 'unstake'
    )
    const claimAllocations = changeQuoteAllocations.filter(
      alloc => alloc.allocationType === 'claim'
    )

    return (
      <View style={styles.amountTilesContainer}>
        <EdgeCard
          icon={
            getCurrencyIconUris(wallet.currencyInfo.pluginId, null).symbolImage
          }
        >
          <EdgeRow
            title={lstrings.wc_smartcontract_wallet}
            body={getWalletName(wallet)}
          />
        </EdgeCard>
        {/* Editable rows are not show for liquid-staking policies */}
        {stakePolicy.isLiquidStaking !== true
          ? stakeUnstakeAllocations.map(renderEditableQuoteAmountRow)
          : null}
        {claimAllocations.map(renderEditableQuoteAmountRow)}
        {
          // Render stake/unstake fee tiles
          stakePolicy.stakeAssets.map(asset =>
            renderStakeFeeAmountRow(modification, asset)
          )
        }
        {
          // Render network fee tile
          <CryptoFiatAmountTile
            tokenId={null}
            title={lstrings.wc_smartcontract_network_fee}
            nativeCryptoAmount={networkFeeQuote?.nativeAmount ?? '0'}
            currencyConfig={
              account.currencyConfig[wallet.currencyInfo.pluginId]
            }
            denomination={nativeAssetDenomination}
          />
        }
        {
          // Render stake/unstake fee tiles
          stakePolicy.stakeAssets.map(asset =>
            renderFutureUnstakeFeeAmountRow(modification, asset)
          )
        }
        {quoteInfo?.breakEvenDays != null ? renderBreakEvenDays() : null}
        {/* A warning card is show for liquid-staking policies, informing the user that staking is all-or-nothing. */}
        {stakePolicy.isLiquidStaking === true &&
        (modification === 'stake' || modification === 'unstake') ? (
          <WarningCard
            title={lstrings.stake_liquid_staking_warning_title}
            header={sprintf(
              lstrings.stake_liquid_staking_warning_header,
              modification
            )}
          />
        ) : null}
        {errorMessage === '' || sliderLocked ? null : (
          <ErrorTile message={errorMessage} />
        )}
      </View>
    )
  }

  const policyIcons = getPolicyIconUris(account.currencyConfig, stakePolicy)
  const icon = React.useMemo(
    () =>
      modification === 'stake' ? null : (
        <Image
          style={styles.icon}
          source={{ uri: policyIcons.rewardAssetUris[0] }}
        />
      ),
    [modification, policyIcons.rewardAssetUris, styles.icon]
  )

  if (stakePosition.allocations.length === 0) {
    return (
      <SceneWrapper>
        <FillLoader />
      </SceneWrapper>
    )
  }

  const hasPositiveAllocation =
    changeQuote?.allocations.some(quoteAllocation =>
      gt(quoteAllocation.nativeAmount, '0')
    ) ?? false
  const isSliderDisabled = sliderLocked || !hasPositiveAllocation || syncBlocked

  return (
    <SceneWrapper scroll>
      <SceneContainer headerTitle={title} headerTitleChildren={icon}>
        {renderChangeQuoteAmountTiles(modification)}
        {renderWarning()}
        {renderNymWarning()}
        {syncBlocked ? <SyncBlockedCard /> : null}
        <View style={styles.footer}>
          <SafeSlider
            onSlidingComplete={handleSlideComplete}
            disabled={isSliderDisabled}
            disabledText={
              syncBlocked
                ? lstrings.wallet_sync_blocked_slider
                : lstrings.stake_disabled_slider
            }
          />
        </View>
      </SceneContainer>
    </SceneWrapper>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  walletContainer: {
    flexDirection: 'row'
  },
  currencyLogo: {
    height: theme.rem(1.25),
    width: theme.rem(1.25),
    resizeMode: 'contain',
    marginRight: theme.rem(0.5)
  },
  icon: {
    height: theme.rem(1.5),
    width: theme.rem(1.5),
    marginRight: theme.rem(0.5),
    marginLeft: theme.rem(0.5),
    resizeMode: 'contain'
  },
  amountTilesContainer: {
    marginBottom: theme.rem(1),
    marginTop: theme.rem(0.5)
  },
  footer: {
    marginTop: theme.rem(1),
    marginBottom: theme.rem(2)
  }
}))

export const StakeModifyScene = withWallet(StakeModifySceneComponent)
