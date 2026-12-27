import { describe, expect, test } from '@jest/globals'

import type {
  PositionAllocation,
  StakePolicy,
  StakePosition
} from '../plugins/stake-plugins/types'
import {
  formatStakeDuration,
  getClaimBlockedMessage,
  getSoonestUnlockMs
} from '../util/stakeUtils'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const now = new Date('2026-11-12T12:00:00.000Z')

const makeAllocation = (locktime?: Date): PositionAllocation => ({
  pluginId: 'tron',
  tokenId: null,
  currencyCode: 'TRX',
  allocationType: 'earned',
  nativeAmount: '1000000',
  locktime
})

const unlockingIn = (ms: number): PositionAllocation =>
  makeAllocation(new Date(now.valueOf() + ms))

describe('getSoonestUnlockMs', () => {
  test('no allocations', () => {
    expect(getSoonestUnlockMs([], now)).toBe(undefined)
  })

  test('no future locktime', () => {
    expect(
      getSoonestUnlockMs(
        [makeAllocation(), unlockingIn(-MINUTE), unlockingIn(0)],
        now
      )
    ).toBe(undefined)
  })

  test('soonest future locktime', () => {
    expect(
      getSoonestUnlockMs(
        [unlockingIn(13 * DAY), unlockingIn(-HOUR), unlockingIn(2 * DAY)],
        now
      )
    ).toBe(2 * DAY)
  })
})

describe('formatStakeDuration', () => {
  test('days and hours', () => {
    expect(formatStakeDuration(13 * DAY + 4 * HOUR + 30 * MINUTE)).toBe(
      '13 days, 4 hours'
    )
    expect(formatStakeDuration(DAY + HOUR)).toBe('1 day, 1 hour')
  })

  test('whole days drop the hours', () => {
    expect(formatStakeDuration(14 * DAY)).toBe('14 days')
    expect(formatStakeDuration(DAY + 59 * MINUTE)).toBe('1 day')
  })

  test('hours and minutes under a day', () => {
    expect(formatStakeDuration(23 * HOUR + 59 * MINUTE)).toBe(
      '23 hours, 59 minutes'
    )
    expect(formatStakeDuration(HOUR + MINUTE)).toBe('1 hour, 1 minute')
    expect(formatStakeDuration(2 * HOUR)).toBe('2 hours')
  })

  test('minutes under an hour', () => {
    expect(formatStakeDuration(59 * MINUTE + 59 * 1000)).toBe('59 minutes')
    expect(formatStakeDuration(MINUTE)).toBe('1 minute')
  })

  test('less than a minute', () => {
    expect(formatStakeDuration(59 * 1000)).toBe('less than a minute')
    expect(formatStakeDuration(0)).toBe('less than a minute')
  })
})

describe('getClaimBlockedMessage', () => {
  const stakePolicy: StakePolicy = {
    apy: 0,
    stakePolicyId: 'test',
    stakeProviderInfo: {
      displayName: 'Test',
      pluginId: 'tronResources',
      stakeProviderId: 'tronResources'
    },
    stakeAssets: [{ pluginId: 'tron', currencyCode: 'TRX', tokenId: null }],
    // The reward name must not show up in the message:
    rewardAssets: [
      {
        pluginId: 'tron',
        currencyCode: 'TRX',
        tokenId: null,
        displayName: 'Bandwidth'
      }
    ],
    stakeWarning: null,
    unstakeWarning: null,
    claimWarning: null,
    unstakeLockDays: 14
  }
  const unlockIn = (ms: number): PositionAllocation =>
    makeAllocation(new Date(Date.now() + ms))
  const makePosition = (
    allocations: PositionAllocation[],
    canClaim: boolean = false
  ): StakePosition => ({
    allocations,
    canStake: true,
    canUnstake: true,
    canUnstakeAndClaim: false,
    canClaim
  })

  const SYNCED = 1
  const UNSTAKE_FIRST =
    'Unstake TRX first. Reclaiming is available 14 days after unstaking.'

  test('no delay', () => {
    expect(
      getClaimBlockedMessage(
        { ...stakePolicy, unstakeLockDays: undefined },
        makePosition([]),
        SYNCED
      )
    ).toBe(undefined)
  })

  test('ready to claim', () => {
    expect(
      getClaimBlockedMessage(
        stakePolicy,
        makePosition([unlockIn(-MINUTE), unlockIn(DAY)], true),
        SYNCED
      )
    ).toBe(undefined)
  })

  test('counts down to the soonest unlock, even while syncing', () => {
    const position = makePosition([unlockIn(5 * DAY), unlockIn(2 * DAY)])
    const expected = 'Time until you can reclaim your unstaked TRX: 2 days'
    expect(getClaimBlockedMessage(stakePolicy, position, SYNCED)).toBe(expected)
    expect(getClaimBlockedMessage(stakePolicy, position, 0.5)).toBe(expected)
  })

  test('nothing pending', () => {
    const position = makePosition([
      { ...makeAllocation(), allocationType: 'staked' }
    ])
    expect(getClaimBlockedMessage(stakePolicy, position, SYNCED)).toBe(
      UNSTAKE_FIRST
    )
    expect(getClaimBlockedMessage(stakePolicy, position, 0.5)).toBe(
      'Syncing...'
    )
  })

  test('ignores the lock on a stake that is still active', () => {
    const position = makePosition([
      makeFakeAllocation({
        allocationType: 'staked',
        locktime: new Date(Date.now() + DAY)
      })
    ])
    expect(getClaimBlockedMessage(stakePolicy, position, SYNCED)).toBe(
      UNSTAKE_FIRST
    )
  })

  test('unlocked after the position was read', () => {
    expect(
      getClaimBlockedMessage(stakePolicy, makePosition([unlockIn(-1)]), SYNCED)
    ).toBe(undefined)
  })
})
