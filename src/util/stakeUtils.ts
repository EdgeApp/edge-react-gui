import { add, gt, round } from 'biggystring'
import type {
  EdgeAccount,
  EdgeCurrencyWallet,
  EdgeStakingStatus,
  EdgeTokenId
} from 'edge-core-js'
import { sprintf } from 'sprintf-js'

import {
  DONE_THRESHOLD,
  SPECIAL_CURRENCY_INFO
} from '../constants/WalletAndCurrencyConstants'
import { formatTimeDate, formatTimeLeft } from '../locales/intl'
import { lstrings } from '../locales/strings'
import type {
  PositionAllocation,
  StakeAssetInfo,
  StakePlugin,
  StakePolicy,
  StakePolicyFilter,
  StakePosition
} from '../plugins/stake-plugins/types'
import type { StakePositionMap } from '../reducers/StakingReducer'
import type { EdgeAsset } from '../types/types'
import { getCurrencyIconUris } from './CdnUris'
import { enableTokens } from './CurrencyWalletHelpers'
import { getUkCompliantString } from './ukComplianceUtils'

const MS_PER_MINUTE = 60 * 1000
const MINUTES_PER_DAY = 24 * 60
export const MS_PER_DAY = MINUTES_PER_DAY * MS_PER_MINUTE

/**
 * Returns an array of all display names for a particular asset type
 */
const getAssetDisplayName = (
  stakePolicy: StakePolicy,
  assetType: 'stakeAssets' | 'rewardAssets'
): string[] =>
  stakePolicy[assetType].map(asset => asset.displayName ?? asset.currencyCode)

/**
 * Returns staked and earned allocations in a shape that makes sense for the GUI
 */
export const getPositionAllocations = (
  stakePosition: StakePosition
): {
  staked: PositionAllocation[]
  earned: PositionAllocation[]
  unstaked: PositionAllocation[]
} => {
  return {
    staked: stakePosition.allocations.filter(
      positionAllocation => positionAllocation.allocationType === 'staked'
    ),
    earned: stakePosition.allocations.filter(
      positionAllocation => positionAllocation.allocationType === 'earned'
    ),
    unstaked: stakePosition.allocations.filter(
      positionAllocation => positionAllocation.allocationType === 'unstaked'
    )
  }
}

/**
 * Returns the asset display name. Converts multiple assets into their LP name
 */
export const getPolicyAssetName = (
  stakePolicy: StakePolicy,
  assetType: 'stakeAssets' | 'rewardAssets'
): string => {
  const assetCurrencyCodes = getAssetDisplayName(stakePolicy, assetType)
  const lpOrAssetCode =
    assetCurrencyCodes.length > 1
      ? `${assetCurrencyCodes.join(' - ')} - LP`
      : assetCurrencyCodes[0]
  return lpOrAssetCode
}

/**
 * Returns the policy title
 */
export const getPolicyTitleName = (
  stakePolicy: StakePolicy,
  countryCode?: string
): string => {
  const stakeCurrencyCodes = getAssetDisplayName(stakePolicy, 'stakeAssets')
  const rewardCurrencyCodes = getAssetDisplayName(stakePolicy, 'rewardAssets')

  const stakeName =
    stakeCurrencyCodes.length > 1
      ? stakeCurrencyCodes.join(' + ')
      : stakeCurrencyCodes[0]
  const rewardName =
    rewardCurrencyCodes.length > 1
      ? rewardCurrencyCodes.join(' + ')
      : rewardCurrencyCodes[0]

  const { yieldType } = stakePolicy

  const yieldText =
    yieldType === 'stable'
      ? ` ${lstrings.stake_stable_yield}`
      : yieldType === 'variable'
      ? ` ${lstrings.stake_variable_yield}`
      : ''

  return `${getUkCompliantString(
    countryCode,
    'stake_x_to_earn_y',
    stakeName,
    rewardName
  )}${yieldText}`
}

/**
 * Returns a formatted locked until timestamp, if it exists and is a future date.
 */
export const getAllocationLocktimeMessage = (
  allocation: PositionAllocation
): string => {
  return allocation.locktime != null &&
    new Date(allocation.locktime) > new Date()
    ? ` (${sprintf(
        lstrings.stake_lock_message,
        formatTimeDate(allocation.locktime)
      )})`
    : ''
}

/**
 * Returns the time left until the soonest allocation unlocks, in
 * milliseconds, or undefined if no allocation has a future locktime.
 */
export const getSoonestUnlockMs = (
  allocations: PositionAllocation[],
  now: Date = new Date()
): number | undefined => {
  let soonestMs: number | undefined
  for (const allocation of allocations) {
    if (allocation.locktime == null) continue
    const remainingMs = new Date(allocation.locktime).valueOf() - now.valueOf()
    if (!(remainingMs > 0)) continue
    if (soonestMs == null || remainingMs < soonestMs) soonestMs = remainingMs
  }
  return soonestMs
}

/**
 * Explains why the user cannot claim from a policy with a lock delay yet.
 * Returns undefined when there is nothing to explain, because the policy has
 * no delay or the funds are ready.
 */
export const getClaimBlockedMessage = (
  stakePolicy: StakePolicy,
  stakePosition: StakePosition,
  syncRatio: number
): string | undefined => {
  const { stakeAssets, unstakeLockDays } = stakePolicy
  if (unstakeLockDays == null || stakePosition.canClaim) return
  const { currencyCode } = stakeAssets[0]

  const { earned } = getPositionAllocations(stakePosition)
  const unlockMs = getSoonestUnlockMs(earned)
  if (unlockMs != null) {
    return sprintf(
      lstrings.stake_reclaim_time_left_2s,
      currencyCode,
      formatTimeLeft(unlockMs)
    )
  }

  // Until the wallet syncs, a pending unstake might not be visible yet:
  if (syncRatio < DONE_THRESHOLD) {
    return lstrings.fragment_transaction_list_tx_synchronizing
  }

  // The lock ended just after this position was read:
  if (earned.some(allocation => allocation.locktime != null)) return

  return sprintf(
    lstrings.stake_reclaim_unstake_first_2s,
    currencyCode,
    formatTimeLeft(unstakeLockDays * MS_PER_DAY)
  )
}

/**
 * Formats a duration with its two largest units, such as "13 days, 4 hours",
 * dropping the second unit when it is zero.
 */
export const formatStakeDuration = (durationMs: number): string => {
  const totalMinutes = Math.floor(durationMs / MS_PER_MINUTE)
  const days = Math.floor(totalMinutes / MINUTES_PER_DAY)
  const hours = Math.floor((totalMinutes % MINUTES_PER_DAY) / 60)
  const minutes = totalMinutes % 60

  const dayText = formatDurationUnit(
    days,
    lstrings.stake_duration_day_1s,
    lstrings.stake_duration_days_1s
  )
  const hourText = formatDurationUnit(
    hours,
    lstrings.stake_duration_hour_1s,
    lstrings.stake_duration_hours_1s
  )
  const minuteText = formatDurationUnit(
    minutes,
    lstrings.stake_duration_minute_1s,
    lstrings.stake_duration_minutes_1s
  )

  const units =
    days > 0
      ? [dayText, hourText]
      : hours > 0
      ? [hourText, minuteText]
      : [minuteText]
  const [first, second] = units.filter((unit): unit is string => unit != null)

  if (first == null) return lstrings.stake_duration_less_than_minute
  if (second == null) return first
  return sprintf(lstrings.stake_duration_2s, first, second)
}

/**
 * Returns the icon uris of stake and reward assets.
 */
export const getPolicyIconUris = (
  currencyConfigs: EdgeAccount['currencyConfig'],
  stakePolicy: StakePolicy
): { stakeAssetUris: string[]; rewardAssetUris: string[] } => {
  const assetInfosToEdgeTokens = (
    assetInfos: StakeAssetInfo[]
  ): EdgeAsset[] => {
    const edgeAssets: EdgeAsset[] = []

    for (const stakeAsset of assetInfos) {
      const pluginId = stakeAsset.pluginId
      const tokenId = stakeAsset.tokenId
      edgeAssets.push({ pluginId, tokenId })
    }
    return edgeAssets
  }

  const stakeAssets = assetInfosToEdgeTokens(stakePolicy.stakeAssets)
  const rewardAssets = assetInfosToEdgeTokens(stakePolicy.rewardAssets)

  const stakeAssetUris = stakeAssets.map(
    asset =>
      getCurrencyIconUris(
        asset.pluginId,
        asset.tokenId,
        SPECIAL_CURRENCY_INFO[asset.pluginId]?.showChainIcon ?? false
      ).symbolImage
  )
  const rewardAssetUris = rewardAssets.map(
    asset =>
      getCurrencyIconUris(
        asset.pluginId,
        asset.tokenId,
        SPECIAL_CURRENCY_INFO[asset.pluginId]?.showChainIcon ?? false
      ).symbolImage
  )

  return { stakeAssetUris, rewardAssetUris }
}

export const getPluginFromPolicyId = (
  stakePlugins: StakePlugin[],
  stakePolicyId: string,
  filter?: StakePolicyFilter
): StakePlugin | undefined => {
  return stakePlugins.find(plugin =>
    plugin
      .getPolicies(filter)
      .some(policy => policy.stakePolicyId === stakePolicyId)
  )
}

/**
 * FIO specific staking util functions. FIO still uses a direct connection
 * to the FIO plugin for staking info instead of the newer staking plugin
 * architecture. Extract balance info using the stakingStatus similar to how
 * the tronStakePlugin does for BANDWIDTH and ENERYGY
 */

/**
 * `locked` signifies total locked balance that is not spendable
 * `staked` signifies subset of locked balance that is locked
 */
export type FioStakingBalanceType = 'staked' | 'locked'
export type FioStakingBalances = Record<FioStakingBalanceType, string>

export const getFioStakingBalances = (
  stakingStatus?: EdgeStakingStatus
): FioStakingBalances => {
  const stakingBalances: FioStakingBalances = {
    staked: '0',
    locked: '0'
  }

  for (const stakedAmount of stakingStatus?.stakedAmounts ?? []) {
    const type = stakedAmount.otherParams?.type
    if (type === 'STAKED') {
      stakingBalances.staked = add(
        stakingBalances.staked,
        stakedAmount.nativeAmount
      )
    } else if (type === 'LOCKED') {
      stakingBalances.locked = add(
        stakingBalances.locked,
        stakedAmount.nativeAmount
      )
    }
  }
  return stakingBalances
}

export const enableStakeTokens = async (
  wallet: EdgeCurrencyWallet,
  stakePolicy: StakePolicy
): Promise<void> => {
  const requiredTokenIds: EdgeTokenId[] = []
  for (const stakeAssetInfo of [
    ...stakePolicy.stakeAssets,
    ...stakePolicy.rewardAssets
  ]) {
    requiredTokenIds.push(stakeAssetInfo.tokenId)
  }

  await enableTokens(requiredTokenIds, wallet)
}

export const getBestApy = (stakePolicies: StakePolicy[]): number => {
  return stakePolicies.reduce((prev, curr) => Math.max(prev, curr.apy ?? 0), 0)
}

/**
 * Return the best APY found, defaulting to 1 decimal place, rounding to the
 * nearest whole number if >= 10, and truncating to '>99%' if greater than 99%.
 * Only returns a value if `stakePolicies` is available.
 */
export const getBestApyText = (
  stakePolicies?: StakePolicy[]
): string | undefined => {
  if (stakePolicies == null || stakePolicies.length === 0) return
  const bestApy = stakePolicies.reduce(
    (prev, curr) => Math.max(prev, curr.apy ?? 0),
    0
  )
  if (bestApy === 0) return

  const precision = Math.log10(bestApy) > 1 ? 0 : -1
  return round(bestApy.toString(), precision) + '%'
}

/**
 * Returns true if staking is supported for the given currency code and
 * pluginId.
 */
export const isStakingSupported = (pluginId: string): boolean => {
  return SPECIAL_CURRENCY_INFO[pluginId]?.isStakingSupported === true
}

/**
 * Returns all policies relevant to the wallet and currency code, including deprecated policies that have non-zero allocations.
 */
export const getPoliciesFromPlugins = (
  stakePlugins: StakePlugin[],
  stakePositionMap: StakePositionMap,
  wallet: EdgeCurrencyWallet,
  tokenId: EdgeTokenId
): StakePolicy[] => {
  return stakePlugins.flatMap(stakePlugin =>
    stakePlugin
      .getPolicies({
        wallet,
        pluginId: wallet.currencyInfo.pluginId,
        tokenId
      })
      .filter(
        stakePolicy =>
          (stakePolicy.deprecated !== true &&
            stakePolicy.stakeAssets.some(
              asset =>
                asset.pluginId === wallet.currencyInfo.pluginId &&
                asset.tokenId === tokenId
            )) ||
          (stakePolicy.deprecated === true &&
            stakePositionMap[stakePolicy.stakePolicyId]?.allocations.some(
              allocation =>
                allocation.pluginId === wallet.currencyInfo.pluginId &&
                allocation.tokenId === tokenId &&
                gt(allocation.nativeAmount, '0')
            ))
      )
  )
}

/**
 * Formats a count with its singular or plural unit, or returns undefined
 * for a zero count so the unit can be left out of the duration.
 */
const formatDurationUnit = (
  count: number,
  singular: string,
  plural: string
): string | undefined =>
  count > 0 ? sprintf(count === 1 ? singular : plural, count) : undefined
