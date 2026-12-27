import { describe, expect, test } from '@jest/globals'

import { DONE_THRESHOLD } from '../constants/WalletAndCurrencyConstants'
import type {
  PositionAllocation,
  StakePosition
} from '../plugins/stake-plugins/types'
import {
  makeFakeAllocation,
  makeFakeStakePolicy,
  makeFakeStakePosition
} from '../util/fake/fakeStaking'
import { getClaimBlockedMessage, getSoonestUnlockMs } from '../util/stakeUtils'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const now = new Date('2026-11-12T12:00:00.000Z')

const makeAllocation = (locktime?: Date): PositionAllocation =>
  makeFakeAllocation({ allocationType: 'earned', locktime })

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

describe('getClaimBlockedMessage', () => {
  const stakePolicy = makeFakeStakePolicy({
    // The reward name must not show up in the message:
    rewardAssets: [
      {
        pluginId: 'tron',
        currencyCode: 'TRX',
        tokenId: null,
        displayName: 'Bandwidth'
      }
    ],
    unstakeLockDays: 14
  })
  const unlockIn = (ms: number): PositionAllocation =>
    makeAllocation(new Date(Date.now() + ms))
  const makePosition = (
    allocations: PositionAllocation[],
    canClaim: boolean = false
  ): StakePosition => makeFakeStakePosition({ allocations, canClaim })

  const SYNCED = 1
  const UNSTAKE_FIRST =
    'Unstake TRX first. Reclaiming is available 14 days after unstaking. A recent unstake can take a minute to appear.'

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
    const position = makePosition([makeFakeAllocation()])
    expect(getClaimBlockedMessage(stakePolicy, position, SYNCED)).toBe(
      UNSTAKE_FIRST
    )
    expect(getClaimBlockedMessage(stakePolicy, position, DONE_THRESHOLD)).toBe(
      UNSTAKE_FIRST
    )
    expect(
      getClaimBlockedMessage(stakePolicy, position, DONE_THRESHOLD - 0.001)
    ).toBe('Syncing...')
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
