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
  EdgeCurrencyWallet,
  EdgeDataStore
} from 'edge-core-js'
import * as React from 'react'

import { StakeOverviewScene } from '../../components/scenes/Staking/StakeOverviewScene'
import * as AirshipInstance from '../../components/services/AirshipInstance'
import { getStakePlugins } from '../../plugins/stake-plugins/stakePlugins'
import type {
  StakePlugin,
  StakePosition
} from '../../plugins/stake-plugins/types'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { makeFakeDataStore } from '../../util/fake/fakeDataStore'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeNavigation, fakeSceneProps } from '../../util/fake/fakeSceneProps'
import {
  makeFakeAllocation,
  makeFakeStakePolicy,
  makeFakeStakePosition
} from '../../util/fake/fakeStaking'

jest.mock('../../plugins/stake-plugins/stakePlugins', () => ({
  getStakePlugins: jest.fn()
}))

const mockGetStakePlugins = getStakePlugins as jest.MockedFunction<
  typeof getStakePlugins
>
const mockShowToast = jest
  .spyOn(AirshipInstance, 'showToastAsync')
  .mockImplementation(async () => {})
const mockShowError = jest
  .spyOn(AirshipInstance, 'showError')
  .mockImplementation(() => {})

const mockNavigate = jest.spyOn(fakeNavigation, 'navigate')

const mockAirshipShow = jest
  .spyOn(AirshipInstance.Airship, 'show')
  .mockImplementation(async () => true)

const DAY = 24 * 60 * 60 * 1000
const POLICY_ID = 'test-policy'
const WALLET_ID = 'wallet-id'
const UNSTAKE_FIRST =
  'Unstake TRX first. Reclaiming is available 14 days after unstaking. A recent unstake can take a minute to appear.'
const TWO_DAYS_LEFT = 'Time until you can reclaim your unstaked TRX: 2 days'

const currencyInfo: Partial<EdgeCurrencyInfo> = {
  pluginId: 'tron',
  currencyCode: 'TRX',
  denominations: [{ name: 'TRX', multiplier: '1000000' }]
}

/** A position with 1 TRX staked, plus 1 TRX per pending unlock time. */
const makePosition = (...unlockMs: number[]): StakePosition =>
  makeFakeStakePosition({
    allocations: [
      makeFakeAllocation(),
      ...unlockMs.map(ms =>
        makeFakeAllocation({
          allocationType: 'earned',
          locktime: new Date(Date.now() + ms)
        })
      )
    ],
    canClaim: unlockMs.some(ms => ms <= 0)
  })

interface Setup {
  fetched: StakePosition | Error
  hideUnstakeAndClaimAction?: boolean
  isLoading?: boolean
  stored?: StakePosition
  syncRatio?: number
  unstakeLockDays?: number
  waitForFetch?: Promise<void>
}

/** Shows the scene with one position in redux and another in the wallet. */
const renderScene = async (setup: Setup): Promise<RenderResult> => {
  const { fetched, isLoading = false, stored, syncRatio = 1 } = setup
  const { hideUnstakeAndClaimAction = true, unstakeLockDays } = setup
  const stakePolicy = makeFakeStakePolicy({
    hideUnstakeAndClaimAction,
    stakePolicyId: POLICY_ID,
    unstakeLockDays
  })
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
    dataStore,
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

let dataStore: EdgeDataStore

beforeEach(() => {
  dataStore = makeFakeDataStore()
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
    let closeToast = (): void => {}
    mockShowToast.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => {
        closeToast = resolve
      })
    })
    const rendered = await renderScene({
      fetched: makePosition(),
      stored: makePosition(),
      unstakeLockDays: 14
    })
    await press(rendered, CLAIM)
    await act(async () => {
      await jest.advanceTimersByTimeAsync(60000)
    })
    await press(rendered, CLAIM)
    expect(mockShowToast).toHaveBeenCalledTimes(1)

    // The toast takes a second to fade out:
    await act(async () => {
      closeToast()
      await jest.advanceTimersByTimeAsync(900)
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

describe('StakeOverviewScene unstake', () => {
  const UNSTAKE = 'Unstake'
  const setup: Setup = {
    fetched: makePosition(),
    stored: makePosition(),
    unstakeLockDays: 14
  }
  const unstakeRoute = expect.objectContaining({ modification: 'unstake' })

  it('warns about the delay once', async () => {
    const rendered = await renderScene(setup)
    await press(rendered, UNSTAKE)
    expect(mockAirshipShow).toHaveBeenCalledTimes(1)
    expect(mockNavigate).toHaveBeenCalledWith('stakeModify', unstakeRoute)

    await press(rendered, UNSTAKE)
    expect(mockAirshipShow).toHaveBeenCalledTimes(1)
    expect(mockNavigate).toHaveBeenCalledTimes(2)
  })

  it('names the asset, the delay, and the claim action', async () => {
    const rendered = await renderScene(setup)
    await press(rendered, UNSTAKE)
    const renderModal = mockAirshipShow.mock.calls[0][0]
    const modal = render(
      <FakeProviders>{renderModal(fakeAirshipBridge)}</FakeProviders>
    )
    expect(modal.getByText('Reclaim Delay')).toBeTruthy()
    expect(
      modal.getByText(
        'Unstaked TRX stays locked for 14 days. After that, return it to your spendable balance with Claim Rewards.'
      )
    ).toBeTruthy()
  })

  it.each([
    ['warns', 14, 1],
    ['does not warn without a delay', undefined, 0]
  ])(
    '%s before an unstake and claim',
    async (_name, unstakeLockDays, warnings) => {
      const rendered = await renderScene({
        ...setup,
        hideUnstakeAndClaimAction: false,
        unstakeLockDays
      })
      await press(rendered, 'Unstake and Claim Rewards')
      expect(mockAirshipShow).toHaveBeenCalledTimes(warnings)
      expect(mockNavigate).toHaveBeenCalledWith('stakeModify', unstakeRoute)
    }
  )

  it('warns again after the user backs out', async () => {
    mockAirshipShow.mockResolvedValueOnce(false)
    const rendered = await renderScene(setup)
    await press(rendered, UNSTAKE)
    expect(mockNavigate).not.toHaveBeenCalled()
    expect(await dataStore.listStoreIds()).toEqual([])

    await press(rendered, UNSTAKE)
    expect(mockAirshipShow).toHaveBeenCalledTimes(2)
    expect(mockNavigate).toHaveBeenCalledTimes(1)
  })

  it('ignores presses while the warning is open', async () => {
    let answerModal = (isConfirmed: boolean): void => {}
    mockAirshipShow.mockImplementationOnce(
      async () =>
        await new Promise<boolean>(resolve => {
          answerModal = resolve
        })
    )
    const rendered = await renderScene(setup)
    await press(rendered, UNSTAKE)
    await press(rendered, UNSTAKE)
    expect(mockAirshipShow).toHaveBeenCalledTimes(1)
    expect(mockNavigate).not.toHaveBeenCalled()

    await act(async () => {
      answerModal(true)
    })
    expect(mockAirshipShow).toHaveBeenCalledTimes(1)
    expect(mockNavigate).toHaveBeenCalledTimes(1)
  })

  it('still unstakes if the warning state does not save', async () => {
    const error = new Error('Disk full')
    jest.spyOn(dataStore, 'setItem').mockRejectedValueOnce(error)
    const rendered = await renderScene(setup)
    await press(rendered, UNSTAKE)
    expect(mockShowError).toHaveBeenCalledWith(error)
    expect(mockNavigate).toHaveBeenCalledWith('stakeModify', unstakeRoute)
  })

  it('does not warn or wait for policies without a delay', async () => {
    const rendered = await renderScene({
      ...setup,
      unstakeLockDays: undefined
    })
    // Navigates in the same tick as the press:
    fireEvent.press(rendered.getByText(UNSTAKE))
    expect(mockNavigate).toHaveBeenCalledWith('stakeModify', unstakeRoute)
    expect(mockAirshipShow).not.toHaveBeenCalled()
  })
})
