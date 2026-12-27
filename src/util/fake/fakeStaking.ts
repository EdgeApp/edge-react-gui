import type {
  PositionAllocation,
  StakePolicy,
  StakePosition
} from '../../plugins/stake-plugins/types'

/** A TRX staking policy without an unstake delay. */
export const makeFakeStakePolicy = (
  overrides: Partial<StakePolicy> = {}
): StakePolicy => ({
  apy: 0,
  claimWarning: null,
  rewardAssets: [{ pluginId: 'tron', currencyCode: 'TRX', tokenId: null }],
  stakeAssets: [{ pluginId: 'tron', currencyCode: 'TRX', tokenId: null }],
  stakePolicyId: 'test-policy',
  stakeProviderInfo: {
    displayName: 'Test',
    pluginId: 'tronResources',
    stakeProviderId: 'tronResources'
  },
  stakeWarning: null,
  unstakeWarning: null,
  ...overrides
})

/** 1 staked TRX. */
export const makeFakeAllocation = (
  overrides: Partial<PositionAllocation> = {}
): PositionAllocation => ({
  allocationType: 'staked',
  currencyCode: 'TRX',
  nativeAmount: '1000000',
  pluginId: 'tron',
  tokenId: null,
  ...overrides
})

/** A position that allows everything except a claim. */
export const makeFakeStakePosition = (
  overrides: Partial<StakePosition> = {}
): StakePosition => ({
  allocations: [makeFakeAllocation()],
  canClaim: false,
  canStake: true,
  canUnstake: true,
  canUnstakeAndClaim: true,
  ...overrides
})
