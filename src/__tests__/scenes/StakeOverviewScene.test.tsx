import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import {
  act,
  fireEvent,
  render,
  type RenderResult
} from '@testing-library/react-native'
import type {
  EdgeAccount,
  EdgeCurrencyInfo,
  EdgeCurrencyWallet
} from 'edge-core-js'
import * as React from 'react'

import { StakeOverviewScene } from '../../components/scenes/Staking/StakeOverviewScene'
import * as AirshipInstance from '../../components/services/AirshipInstance'
import { getStakePlugins } from '../../plugins/stake-plugins/stakePlugins'
import type {
  PositionAllocation,
  StakePlugin,
  StakePolicy,
  StakePosition
} from '../../plugins/stake-plugins/types'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeNavigation, fakeSceneProps } from '../../util/fake/fakeSceneProps'

jest.mock('../../plugins/stake-plugins/stakePlugins', () => ({
  getStakePlugins: jest.fn()
}))

const mockGetStakePlugins = getStakePlugins as jest.MockedFunction<
  typeof getStakePlugins
>
const mockShowToast = jest
  .spyOn(AirshipInstance, 'showToast')
  .mockImplementation(() => {})
const mockShowError = jest
  .spyOn(AirshipInstance, 'showError')
  .mockImplementation(() => {})

const mockNavigate = jest.spyOn(fakeNavigation, 'navigate')

const DAY = 24 * 60 * 60 * 1000
const POLICY_ID = 'test-policy'
const WALLET_ID = 'wallet-id'
const UNSTAKE_FIRST =
  'Unstake TRX first. Reclaiming is available 14 days after unstaking.'
const TWO_DAYS_LEFT = 'Time until you can reclaim your unstaked TRX: 2 days'

const currencyInfo: Partial<EdgeCurrencyInfo> = {
  pluginId: 'tron',
  currencyCode: 'TRX',
  denominations: [{ name: 'TRX', multiplier: '1000000' }]
}

const makePolicy = (unstakeLockDays?: number): StakePolicy => ({
  apy: 0,
  claimWarning: null,
  hideUnstakeAndClaimAction: true,
  rewardAssets: [{ pluginId: 'tron', currencyCode: 'TRX', tokenId: null }],
  stakeAssets: [{ pluginId: 'tron', currencyCode: 'TRX', tokenId: null }],
  stakePolicyId: POLICY_ID,
  stakeProviderInfo: {
    displayName: 'Test',
    pluginId: 'tronResources',
    stakeProviderId: 'tronResources'
  },
  stakeWarning: null,
  unstakeLockDays,
  unstakeWarning: null
})

/** A position with 1 TRX staked, plus 1 TRX per pending unlock time. */
const makePosition = (...unlockMs: number[]): StakePosition => {
  const base: PositionAllocation = {
    allocationType: 'staked',
    currencyCode: 'TRX',
    nativeAmount: '1000000',
    pluginId: 'tron',
    tokenId: null
  }
  return {
    allocations: [
      base,
      ...unlockMs.map(ms => ({
        ...base,
        allocationType: 'earned' as const,
        locktime: new Date(Date.now() + ms)
      }))
    ],
    canClaim: unlockMs.some(ms => ms <= 0),
    canStake: true,
    canUnstake: true,
    canUnstakeAndClaim: false
  }
}

interface Setup {
  fetched: StakePosition | Error
  isLoading?: boolean
  stored?: StakePosition
  syncRatio?: number
  unstakeLockDays?: number
  waitForFetch?: Promise<void>
}

/** Shows the scene with one position in redux and another in the wallet. */
const renderScene = async (setup: Setup): Promise<RenderResult> => {
  const { fetched, isLoading = false, stored, syncRatio = 1 } = setup
  const stakePolicy = makePolicy(setup.unstakeLockDays)
  let isMounting = true
  const stakePlugin: StakePlugin = {
    fetchChangeQuote: async () => {
      throw new Error('Not used')
    },
    // The scene also fetches when it opens, which must not hide the
    // difference between the stored and fetched positions:
    fetchStakePosition: async () => {
      if (isMounting) return await new Promise(() => {})
      await setup.waitForFetch
      if (fetched instanceof Error) throw fetched
      return fetched
    },
    getPolicies: () => [stakePolicy]
  }
  mockGetStakePlugins.mockResolvedValue([stakePlugin])

  const currencyConfig = makeFakeCurrencyConfig(currencyInfo)
  const wallet: Partial<EdgeCurrencyWallet> = {
    balanceMap: new Map([[null, '1000000']]),
    currencyConfig,
    currencyInfo: currencyConfig.currencyInfo,
    enabledTokenIds: [],
    id: WALLET_ID,
    syncStatus: { totalRatio: syncRatio },
    watch: () => () => {}
  }
  const account: Partial<EdgeAccount> = {
    currencyConfig: { tron: currencyConfig },
    currencyWallets: { [WALLET_ID]: wallet as EdgeCurrencyWallet },
    disklet,
    watch: () => () => {}
  }
  const initialState: FakeState = {
    core: { account },
    staking: {
      walletStakingMap: {
        [WALLET_ID]: {
          isLoading,
          stakePolicies: { [POLICY_ID]: stakePolicy },
          stakePositionMap: stored == null ? {} : { [POLICY_ID]: stored }
        }
      }
    }
  }

  const props = fakeSceneProps('stakeOverview', {
    stakePlugin,
    stakePolicyId: POLICY_ID,
    walletId: WALLET_ID
  })
  const rendered = render(
    <FakeProviders initialState={initialState}>
      <StakeOverviewScene {...props} />
    </FakeProviders>
  )
  await act(async () => {})
  isMounting = false
  return rendered
}

const press = async (rendered: RenderResult, label: string): Promise<void> => {
  await act(async () => {
    fireEvent.press(rendered.getByText(label))
  })
}

const files = new Map<string, string>()
const disklet = {
  getText: async (path: string): Promise<string> => {
    const text = files.get(path)
    if (text == null) throw new Error('Not found')
    return text
  },
  setText: jest.fn(async (path: string, text: string) => {
    files.set(path, text)
  })
}

beforeEach(() => {
  files.clear()
  jest.clearAllMocks()
})

describe('StakeOverviewScene disabled claim', () => {
  const CLAIM = 'Claim Rewards'

  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it('counts down to the unlock', async () => {
    const position = makePosition(2 * DAY)
    const rendered = await renderScene({
      fetched: position,
      stored: position,
      unstakeLockDays: 14
    })
    await press(rendered, CLAIM)
    expect(mockShowToast).toHaveBeenCalledWith(TWO_DAYS_LEFT, 5000)
  })

  it('explains the delay when nothing is pending', async () => {
    const rendered = await renderScene({
      fetched: makePosition(),
      stored: makePosition(),
      unstakeLockDays: 14
    })
    await press(rendered, CLAIM)
    expect(mockShowToast).toHaveBeenCalledWith(UNSTAKE_FIRST, 5000)
  })

  it('shows one toast at a time', async () => {
    const rendered = await renderScene({
      fetched: makePosition(),
      stored: makePosition(),
      unstakeLockDays: 14
    })
    await press(rendered, CLAIM)
    await press(rendered, CLAIM)
    expect(mockShowToast).toHaveBeenCalledTimes(1)

    // The toast fades in and out in addition to its 5 seconds:
    await act(async () => {
      await jest.advanceTimersByTimeAsync(6200)
    })
    await press(rendered, CLAIM)
    expect(mockShowToast).toHaveBeenCalledTimes(1)

    await act(async () => {
      await jest.advanceTimersByTimeAsync(100)
    })
    await press(rendered, CLAIM)
    expect(mockShowToast).toHaveBeenCalledTimes(2)
  })

  it('shows one toast for presses during a slow load', async () => {
    let finishFetch = (): void => {}
    const rendered = await renderScene({
      fetched: makePosition(),
      stored: makePosition(),
      unstakeLockDays: 14,
      waitForFetch: new Promise(resolve => {
        finishFetch = resolve
      })
    })
    await press(rendered, CLAIM)
    await press(rendered, CLAIM)
    expect(mockShowToast).not.toHaveBeenCalled()

    await act(async () => {
      finishFetch()
    })
    expect(mockShowToast).toHaveBeenCalledTimes(1)
  })

  it('works while the wallet staking state is loading', async () => {
    const rendered = await renderScene({
      fetched: makePosition(),
      isLoading: true,
      stored: makePosition(),
      unstakeLockDays: 14
    })
    await press(rendered, CLAIM)
    expect(mockShowToast).toHaveBeenCalledWith(UNSTAKE_FIRST, 5000)
  })

  it('does not say to unstake before the wallet syncs', async () => {
    const rendered = await renderScene({
      fetched: makePosition(),
      stored: makePosition(),
      syncRatio: 0.5,
      unstakeLockDays: 14
    })
    await press(rendered, CLAIM)
    expect(mockShowToast).toHaveBeenCalledWith('Syncing...', 5000)
  })

  it('finds an unstake the stored position does not have', async () => {
    const rendered = await renderScene({
      fetched: makePosition(2 * DAY),
      stored: makePosition(),
      unstakeLockDays: 14
    })
    await press(rendered, CLAIM)
    expect(mockShowToast).toHaveBeenCalledWith(TWO_DAYS_LEFT, 5000)
  })

  it('enables the claim if the lock has ended', async () => {
    const rendered = await renderScene({
      fetched: makePosition(0),
      stored: makePosition(1),
      unstakeLockDays: 14
    })
    await press(rendered, CLAIM)
    expect(mockShowToast).not.toHaveBeenCalled()
    expect(mockNavigate).not.toHaveBeenCalled()

    await press(rendered, CLAIM)
    expect(mockNavigate).toHaveBeenCalledWith(
      'stakeModify',
      expect.objectContaining({ modification: 'claim' })
    )
  })

  it('ignores presses before the position loads', async () => {
    const rendered = await renderScene({
      fetched: new Error('Should not fetch'),
      unstakeLockDays: 14
    })
    await press(rendered, CLAIM)
    expect(mockShowError).not.toHaveBeenCalled()
    expect(mockShowToast).not.toHaveBeenCalled()
  })

  it('ignores presses for policies without a delay', async () => {
    const rendered = await renderScene({
      fetched: new Error('Should not fetch'),
      stored: makePosition()
    })
    await press(rendered, CLAIM)
    expect(mockShowError).not.toHaveBeenCalled()
    expect(mockShowToast).not.toHaveBeenCalled()
  })

  it('shows an error if the position does not load', async () => {
    const error = new Error('No network')
    const rendered = await renderScene({
      fetched: error,
      stored: makePosition(),
      unstakeLockDays: 14
    })
    await press(rendered, CLAIM)
    expect(mockShowError).toHaveBeenCalledWith(error)
    expect(mockShowToast).not.toHaveBeenCalled()

    // The next press must try again:
    await press(rendered, CLAIM)
    expect(mockShowError).toHaveBeenCalledTimes(2)
  })
})
