import { useIsFocused } from '@react-navigation/native'
import type { EdgeCurrencyWallet, EdgeDenomination } from 'edge-core-js'
import * as React from 'react'
import { View } from 'react-native'
import { FlatList } from 'react-native-gesture-handler'
import { sprintf } from 'sprintf-js'

import { updateStakingPosition } from '../../../actions/scene/StakingActions'
import { SCROLL_INDICATOR_INSET_FIX } from '../../../constants/constantSettings'
import { useAsyncEffect } from '../../../hooks/useAsyncEffect'
import { useAsyncValue } from '../../../hooks/useAsyncValue'
import { useHandler } from '../../../hooks/useHandler'
import { formatTimeLeft } from '../../../locales/intl'
import { lstrings } from '../../../locales/strings'
import { getStakePlugins } from '../../../plugins/stake-plugins/stakePlugins'
import type {
  ChangeQuoteRequest,
  PositionAllocation,
  StakePlugin,
  StakePolicy,
  StakePosition
} from '../../../plugins/stake-plugins/types'
import { selectDisplayDenom } from '../../../selectors/DenominationSelectors'
import { useDispatch, useSelector } from '../../../types/reactRedux'
import type { EdgeSceneProps } from '../../../types/routerTypes'
import { infoServerData } from '../../../util/network'
import { makePeriodicTask } from '../../../util/PeriodicTask'
import {
  enableStakeTokens,
  getAllocationLocktimeMessage,
  getClaimBlockedMessage,
  getPolicyIconUris,
  getPolicyTitleName,
  getPositionAllocations
} from '../../../util/stakeUtils'
import { MILLISECONDS_PER_DAY, snooze } from '../../../util/utils'
import { SceneButtons } from '../../buttons/SceneButtons'
import { AlertCardUi4 } from '../../cards/AlertCard'
import { InfoCardCarousel } from '../../cards/InfoCardCarousel'
import { StakingReturnsCard } from '../../cards/StakingReturnsCard'
import { TOAST_FADE_OUT_MS } from '../../common/AirshipToast'
import { fadeInDown10 } from '../../common/EdgeAnim'
import { SceneWrapper } from '../../common/SceneWrapper'
import { withWallet } from '../../hoc/withWallet'
import { SceneContainer } from '../../layout/SceneContainer'
import { ConfirmContinueModal } from '../../modals/ConfirmContinueModal'
import { FillLoader } from '../../progress-indicators/FillLoader'
import { Shimmer } from '../../progress-indicators/Shimmer'
import {
  Airship,
  showError,
  showToastAsync
} from '../../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../../services/ThemeContext'
import { CryptoFiatAmountTile } from '../../tiles/CryptoFiatAmountTile'

interface Props extends EdgeSceneProps<'stakeOverview'> {
  wallet: EdgeCurrencyWallet
}

export interface StakeOverviewParams {
  stakePlugin: StakePlugin
  stakePolicyId: string
  walletId: string
}

// Long enough to read a two-sentence toast
const CLAIM_TOAST_MS = 5000

// Where the account remembers that the user agreed to the lock delay
const WARNINGS_STORE_ID = 'stakeWarnings'
const UNSTAKE_LOCK_ITEM_ID = 'unstakeLock'

type DenomMap = Record<string, EdgeDenomination>

const StakeOverviewSceneComponent: React.FC<Props> = props => {
  const { navigation, route, wallet } = props
  const { stakePlugin, stakePolicyId } = route.params

  const stakeState = useSelector(
    state => state.staking.walletStakingMap[wallet.id]
  )
  const [stakePolicies] = useAsyncValue(async () => {
    const plugins = await getStakePlugins(wallet.currencyInfo.pluginId)
    return plugins.flatMap(stakePlugin => stakePlugin.getPolicies())
  })
  const stakePolicy: StakePolicy | undefined = stakePolicies?.find(
    policy => policy.stakePolicyId === stakePolicyId
  )
  const stakePosition: StakePosition | undefined =
    stakeState?.stakePositionMap[stakePolicyId]
  const isStakeStateLoading = stakeState == null || stakeState.isLoading

  const dispatch = useDispatch()
  const theme = useTheme()
  const styles = getStyles(theme)

  const account = useSelector(state => state.core.account)
  const countryCode = useSelector(state => state.ui.countryCode)

  // We wait for state only when liquid staking is enabled
  // This is because liquid staking actions are dependent on the position state.
  // If the position state is not loaded and update-to-date, then the buttons
  // will not be enabled/disabled properly. So we must wait for the state to load.
  const waitingOnStateLoading =
    isStakeStateLoading && stakePolicy?.isLiquidStaking === true

  const displayDenomMap: DenomMap =
    stakePolicy == null
      ? {}
      : [...stakePolicy.stakeAssets, ...stakePolicy.rewardAssets].reduce(
          (denomMap: DenomMap, asset) => {
            denomMap[asset.currencyCode] = dispatch((_, getState) =>
              selectDisplayDenom(
                getState(),
                account.currencyConfig[asset.pluginId],
                asset.tokenId
              )
            )
            return denomMap
          },
          {}
        )
  const policyIcons =
    stakePolicy == null
      ? { stakeAssetUris: [], rewardAssetUris: [] }
      : getPolicyIconUris(account.currencyConfig, stakePolicy)

  // A policy may replace the default reward wording of the claim action
  const claimLabel =
    stakePolicy?.claimLanguage?.actionLabel ?? lstrings.stake_claim_rewards

  // True from a press of the disabled claim button until its toast closes, so
  // repeated presses do not stack toasts
  const isClaimToastActive = React.useRef(false)

  // Hooks

  const [stakeAllocations, setStakeAllocations] = React.useState<
    PositionAllocation[]
  >([])
  const [rewardAllocations, setRewardAllocations] = React.useState<
    PositionAllocation[]
  >([])
  const [unstakedAllocations, setUnstakedAllocations] = React.useState<
    PositionAllocation[]
  >([])

  // Update the position on scene focus
  const isFocused = useIsFocused()
  React.useEffect(() => {
    if (isFocused) {
      dispatch(
        updateStakingPosition(stakePlugin, stakePolicyId, wallet, account)
      ).catch((error: unknown) => {
        showError(error)
      })
    }
  }, [account, dispatch, isFocused, stakePlugin, stakePolicyId, wallet])

  // Update the position every minute
  React.useEffect(() => {
    const task = makePeriodicTask(() => {
      dispatch(
        updateStakingPosition(stakePlugin, stakePolicyId, wallet, account)
      ).catch((error: unknown) => {
        showError(error)
      })
    }, 60 * 1000)
    task.start()
    return () => {
      task.stop()
    }
  }, [account, dispatch, stakePlugin, stakePolicyId, wallet])

  useAsyncEffect(
    async () => {
      if (stakePosition != null) {
        const guiAllocations = getPositionAllocations(stakePosition)
        setStakeAllocations(guiAllocations.staked)
        setRewardAllocations(guiAllocations.earned)
        setUnstakedAllocations(guiAllocations.unstaked)
      }
    },
    [stakePosition],
    'StakeOverviewSceneComponent'
  )

  // Ensure required tokens are enabled
  useAsyncEffect(
    async () => {
      if (stakePolicy == null) return
      await enableStakeTokens(wallet, stakePolicy)
    },
    [stakePolicy],
    'StakeOverviewSceneComponent 1'
  )

  // Handlers
  const handleModifyPress =
    (modification: ChangeQuoteRequest['action'] | 'unstakeAndClaim') => () => {
      if (stakePolicy == null) return
      const sceneTitleMap = {
        stake: getPolicyTitleName(stakePolicy, countryCode),
        claim: claimLabel,
        unstake: lstrings.stake_unstake,
        unstakeAndClaim: lstrings.stake_unstake_claim,
        unstakeExact: '' // Only for internal use
      }
      const title = sceneTitleMap[modification]

      if (modification === 'unstakeAndClaim') {
        modification = 'unstake'
      }

      if (
        stakePosition != null &&
        stakeAllocations != null &&
        rewardAllocations != null
      ) {
        navigation.navigate('stakeModify', {
          modification,
          stakePlugin,
          stakePolicy,
          title,
          walletId: wallet.id
        })
      }
    }

  // Explains why the claim action is disabled for policies with a lock delay.
  // Reads a fresh position first, since the stored one can be a minute old:
  const handleDisabledClaimPress = useHandler(() => {
    if (stakePolicy == null || isClaimToastActive.current) return
    isClaimToastActive.current = true
    dispatch(updateStakingPosition(stakePlugin, stakePolicyId, wallet, account))
      .then(async freshPosition => {
        const message = getClaimBlockedMessage(
          stakePolicy,
          freshPosition,
          wallet.syncStatus.totalRatio
        )
        if (message == null) return
        await showToastAsync(message, CLAIM_TOAST_MS)
        await snooze(TOAST_FADE_OUT_MS)
      })
      .catch((error: unknown) => {
        showError(error)
      })
      .finally(() => {
        isClaimToastActive.current = false
      })
  })

  // Notes the lock delay before the user's first unstake from such a policy.
  // Resolves false if the user backs out.
  const confirmUnstakeLock = async (
    currencyCode: string,
    lockDays: number
  ): Promise<boolean> => {
    const isWarned = await account.dataStore
      .getItem(WARNINGS_STORE_ID, UNSTAKE_LOCK_ITEM_ID)
      .then(
        () => true,
        () => false
      )
    if (isWarned) return true

    const body = sprintf(
      lstrings.stake_reclaim_delay_message_3s,
      currencyCode,
      formatTimeLeft(lockDays * MILLISECONDS_PER_DAY),
      claimLabel
    )
    const isConfirmed = await Airship.show<boolean>(bridge => (
      <ConfirmContinueModal
        bridge={bridge}
        body={body}
        isSkippable
        title={lstrings.stake_reclaim_delay_title}
        warning
      />
    ))
    if (isConfirmed) {
      // Failing to save this only means the user sees the warning again:
      await account.dataStore
        .setItem(WARNINGS_STORE_ID, UNSTAKE_LOCK_ITEM_ID, 'true')
        .catch((error: unknown) => {
          showError(error)
        })
    }
    return isConfirmed
  }

  const handleUnstakePress =
    (modification: 'unstake' | 'unstakeAndClaim') =>
    (): void | Promise<void> => {
      const openModifyScene = handleModifyPress(modification)

      // Returning a promise would flash the button spinner:
      if (stakePolicy?.unstakeLockDays == null) {
        openModifyScene()
        return
      }
      return confirmUnstakeLock(
        stakePolicy.stakeAssets[0].currencyCode,
        stakePolicy.unstakeLockDays
      ).then(isConfirmed => {
        if (isConfirmed) openModifyScene()
      })
    }

  // Renderers
  const renderCFAT = ({
    item
  }: {
    item: PositionAllocation
  }): React.ReactElement => {
    const { allocationType, currencyCode, nativeAmount, pluginId, tokenId } =
      item
    const claimablePolicyLabel = stakePolicy?.claimLanguage?.positionLabel
    const titleBase =
      allocationType === 'staked'
        ? sprintf(lstrings.stake_s_staked, currencyCode)
        : allocationType === 'earned'
        ? claimablePolicyLabel ?? sprintf(lstrings.stake_s_earned, currencyCode)
        : sprintf(lstrings.stake_s_unstaked, currencyCode)
    const title = `${titleBase}${getAllocationLocktimeMessage(item)}`
    const denomination = displayDenomMap[currencyCode]

    // This is not the wallet we are staking from, but the asset being staked.
    return (
      <CryptoFiatAmountTile
        title={title}
        nativeCryptoAmount={nativeAmount ?? '0'}
        tokenId={tokenId}
        denomination={denomination}
        currencyConfig={account.currencyConfig[pluginId]}
      />
    )
  }

  const title = React.useMemo(
    () =>
      stakePolicy == null ? '' : getPolicyTitleName(stakePolicy, countryCode),
    [stakePolicy, countryCode]
  )

  if (stakeAllocations == null || rewardAllocations == null)
    return (
      <SceneWrapper>
        <FillLoader />
      </SceneWrapper>
    )

  const {
    canStake = false,
    canClaim = false,
    canUnstakeAndClaim = false,
    canUnstake = false
  } = stakePosition ?? {}

  if (stakePolicy == null) return null

  return (
    <SceneWrapper scroll>
      <SceneContainer headerTitle={title}>
        <InfoCardCarousel
          enterAnim={fadeInDown10}
          cards={infoServerData.rollup?.stakeStatusCards?.[stakePolicyId]}
          navigation={navigation}
        />
        <StakingReturnsCard
          fromCurrencyLogos={policyIcons.stakeAssetUris}
          toCurrencyLogos={policyIcons.rewardAssetUris}
          apy={stakePolicy.apy}
          stakeProviderInfo={stakePolicy.stakeProviderInfo}
        />
        {stakePosition == null || isStakeStateLoading ? (
          <>
            <View style={styles.shimmer}>
              <Shimmer isShown />
            </View>
            <View style={styles.shimmer}>
              <Shimmer isShown />
            </View>
          </>
        ) : (
          <FlatList
            data={[
              ...stakeAllocations,
              ...rewardAllocations,
              ...unstakedAllocations
            ]}
            renderItem={renderCFAT}
            keyExtractor={(allocation: PositionAllocation) =>
              `${allocation.allocationType}${allocation.currencyCode}${
                allocation.nativeAmount
              }${getAllocationLocktimeMessage(allocation)}`
            }
            scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
          />
        )}
        <AlertCardUi4
          type="warning"
          title={lstrings.string_warning}
          body={lstrings.warning_earn}
        />
        {waitingOnStateLoading ? null : (
          <SceneButtons
            primary={{
              label: lstrings.fragment_stake_label,
              disabled: !canStake,
              onPress: handleModifyPress('stake')
            }}
            secondary={
              stakePolicy.hideClaimAction === true
                ? undefined
                : {
                    label: claimLabel,
                    disabled: !canClaim,
                    onDisabledPress:
                      stakePolicy.unstakeLockDays == null ||
                      stakePosition == null
                        ? undefined
                        : handleDisabledClaimPress,
                    onPress: handleModifyPress('claim')
                  }
            }
            tertiary={
              stakePolicy.hideUnstakeAndClaimAction === true
                ? stakePolicy.hideUnstakeAction === true
                  ? undefined
                  : {
                      label: lstrings.stake_unstake,
                      disabled: !canUnstake,
                      onPress: handleUnstakePress('unstake')
                    }
                : {
                    label: lstrings.stake_unstake_claim,
                    disabled: !canUnstakeAndClaim,
                    onPress: handleUnstakePress('unstakeAndClaim')
                  }
            }
          />
        )}
      </SceneContainer>
    </SceneWrapper>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  shimmer: {
    height: theme.rem(3),
    marginLeft: theme.rem(1),
    marginHorizontal: theme.rem(1),
    marginVertical: theme.rem(0.5)
  },
  icon: {
    height: theme.rem(1.5),
    width: theme.rem(1.5),
    marginRight: theme.rem(0.5),
    resizeMode: 'contain'
  }
}))

export const StakeOverviewScene = withWallet(StakeOverviewSceneComponent)
