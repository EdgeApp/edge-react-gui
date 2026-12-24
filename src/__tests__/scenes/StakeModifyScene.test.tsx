import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import { asDate, asObject, asOptional, asString, asUnknown } from 'cleaners'
import {
  addEdgeCorePlugins,
  type EdgeAccount,
  type EdgeContext,
  type EdgeCurrencyWallet,
  lockEdgeCorePlugins,
  makeFakeEdgeWorld
} from 'edge-core-js'
import * as React from 'react'

import { SyncBlockedCard } from '../../components/cards/SyncBlockedCard'
import { StakeModifyScene } from '../../components/scenes/Staking/StakeModifyScene'
import { SafeSlider } from '../../components/themed/SafeSlider'
import { lstrings } from '../../locales/strings'
import type {
  ChangeQuote,
  StakePlugin,
  StakePolicy,
  StakePosition
} from '../../plugins/stake-plugins/types'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import fakeUser from '../../util/fake/fakeUserDump.json'

jest.useRealTimers()

// Whether the wallet reads as still syncing on a chain that holds spends
// until its sync completes:
let mockSyncBlocked = false
const mockHooks = {
  useSyncBlockedSpend: (): boolean => mockSyncBlocked
}
jest.mock('../../hooks/useSyncBlockedSpend', () => ({
  useSyncBlockedSpend: () => mockHooks.useSyncBlockedSpend()
}))

const asUserDump = asObject({
  loginKey: asString,
  data: asObject({
    username: asString,
    lastLogin: asOptional(asDate),
    loginId: asString,
    loginKey: asString,
    repos: asObject(asObject(asUnknown)),
    server: asUnknown
  })
})

const STAKE_POLICY_ID = 'fake-btc-policy'
const btcAsset = { pluginId: 'bitcoin', tokenId: null, currencyCode: 'BTC' }

const stakePolicy: StakePolicy = {
  stakePolicyId: STAKE_POLICY_ID,
  stakeProviderInfo: {
    displayName: 'Fake',
    pluginId: 'bitcoin',
    stakeProviderId: 'fake'
  },
  rewardAssets: [btcAsset],
  stakeAssets: [btcAsset],
  claimWarning: null
}

const stakePosition: StakePosition = {
  allocations: [
    { ...btcAsset, allocationType: 'staked', nativeAmount: '5000' },
    { ...btcAsset, allocationType: 'earned', nativeAmount: '1000' }
  ],
  canStake: true,
  canUnstake: true,
  canUnstakeAndClaim: false,
  canClaim: true
}

/** Quotes a claim of the whole earned amount, counting every quote. */
let quotes = 0
const stakePlugin: StakePlugin = {
  getPolicies: () => [stakePolicy],
  fetchChangeQuote: async (request): Promise<ChangeQuote> => {
    ++quotes
    return {
      allocations: [
        {
          ...btcAsset,
          allocationType: 'claim',
          nativeAmount: request.nativeAmount
        },
        { ...btcAsset, allocationType: 'networkFee', nativeAmount: '10' }
      ],
      approve: async () => {}
    }
  },
  fetchStakePosition: async () => stakePosition
}

let context: EdgeContext | undefined
let account: EdgeAccount | undefined
let btcWallet: EdgeCurrencyWallet | undefined

beforeAll(async () => {
  const dump = asUserDump(fakeUser)
  addEdgeCorePlugins({ bitcoin: makeFakePlugin(btcCurrencyInfo) })
  lockEdgeCorePlugins()

  const world = await makeFakeEdgeWorld([dump.data], {})
  context = await world.makeEdgeContext({
    apiKey: '',
    appId: '',
    plugins: { bitcoin: true }
  })
  account = await context.loginWithKey('bob', dump.loginKey)
  const btcInfo = account.getFirstWalletInfo('wallet:bitcoin')
  if (btcInfo == null) throw new Error('No bitcoin wallet')
  btcWallet = await account.waitForCurrencyWallet(btcInfo.id)
})

afterAll(async () => {
  await context?.close()
})

/** Waits in act scopes, up to `ms`, until `done` holds. */
async function settleInAct(done: () => boolean, ms: number): Promise<void> {
  const deadline = Date.now() + ms
  while (!done() && Date.now() < deadline) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
}

describe('StakeModifyScene', () => {
  it('holds the slider while the wallet syncs, then releases it in place', async () => {
    if (btcWallet == null) throw new Error('No wallet')
    const rootState: FakeState = {
      ...fakeRootState,
      core: { account },
      staking: {
        walletStakingMap: {
          [btcWallet.id]: {
            isLoading: false,
            stakePolicies: {},
            stakePositionMap: { [STAKE_POLICY_ID]: stakePosition }
          }
        }
      }
    }
    const wallet = btcWallet
    const scene = (): React.ReactElement => (
      <FakeProviders initialState={rootState}>
        <StakeModifyScene
          {...fakeEdgeAppSceneProps('stakeModify', {
            title: 'Claim',
            stakePlugin,
            stakePolicy,
            walletId: wallet.id,
            modification: 'claim'
          })}
        />
      </FakeProviders>
    )

    mockSyncBlocked = true
    const rendered = render(scene())
    const slider = (): ReturnType<typeof rendered.UNSAFE_getByType> =>
      rendered.UNSAFE_getByType(SafeSlider)

    // The claim quote arrives, but the sync still holds the slider:
    await settleInAct(() => quotes > 0, 2000)
    expect(quotes).toBe(1)
    expect(rendered.UNSAFE_queryAllByType(SyncBlockedCard)).toHaveLength(1)
    expect(slider().props.disabled).toBe(true)
    expect(slider().props.disabledText).toBe(
      lstrings.wallet_sync_blocked_slider
    )

    // The sync completes. The same scene drops the card and arms the slider:
    mockSyncBlocked = false
    rendered.rerender(scene())
    await settleInAct(() => slider().props.disabled !== true, 2000)
    expect(rendered.UNSAFE_queryAllByType(SyncBlockedCard)).toHaveLength(0)
    expect(slider().props.disabled).toBe(false)

    rendered.unmount()
  }, 30000)
})
