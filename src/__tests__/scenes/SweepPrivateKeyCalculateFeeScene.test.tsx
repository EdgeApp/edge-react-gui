import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import {
  act,
  fireEvent,
  render,
  type RenderAPI
} from '@testing-library/react-native'
import type {
  EdgeAccount,
  EdgeCurrencyWallet,
  EdgeMemoryWallet,
  EdgeTokenId
} from 'edge-core-js'
import * as React from 'react'

import { SweepPrivateKeyCalculateFeeScene } from '../../components/scenes/SweepPrivateKeyCalculateFeeScene'
import { SafeSlider } from '../../components/themed/SafeSlider'
import { lstrings } from '../../locales/strings'
import { makeFakeActivationWallet } from '../../util/fake/fakeActivationWallet'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeBridgedFundsError } from '../../util/fake/fakeCoreErrors'
import {
  makeFakeCurrencyConfig,
  makeFakeToken
} from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import { emptyTransaction } from '../../util/migrationFees'

const mockShowError = jest.fn<(error: unknown) => void>()
jest.mock('../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>('../../components/services/AirshipInstance'),
  showError: (error: unknown) => {
    mockShowError(error)
  }
}))

const mockShowInsufficientFeesModal =
  jest.fn<
    (props: {
      coreError: unknown
      hideBuyAndSwap?: boolean
      wallet: unknown
    }) => void
  >()
jest.mock('../../components/modals/InsufficientFeesModal', () => ({
  showInsufficientFeesModal: async (props: {
    coreError: unknown
    hideBuyAndSwap?: boolean
    wallet: unknown
  }) => {
    mockShowInsufficientFeesModal(props)
  }
}))

const currencyConfig = makeFakeCurrencyConfig(btcCurrencyInfo, {
  purr: makeFakeToken('PURR'),
  usdc: makeFakeToken('USDC')
})

/** Mounts the scene and waits for its estimates. */
const renderScene = async (
  tokenIds: EdgeTokenId[],
  memoryWallet: Partial<EdgeMemoryWallet>,
  receivingOverrides: Partial<EdgeCurrencyWallet> = {}
): Promise<{
  /** Acts as the navigator does when the user backs out */
  goBack: () => void
  push: jest.Mock<(name: string, params: unknown) => void>
  rendered: RenderAPI
}> => {
  const receivingWallet: Partial<EdgeCurrencyWallet> = {
    currencyConfig,
    currencyInfo: currencyConfig.currencyInfo,
    getReceiveAddress: async () => ({
      metadata: {},
      nativeAmount: '0',
      publicAddress: 'receiver'
    }),
    id: 'receiver',
    name: 'receiver',
    watch: () => () => {},
    ...receivingOverrides
  }
  const account: Partial<EdgeAccount> = {
    currencyConfig: { bitcoin: currencyConfig },
    currencyWallets: {},
    watch: () => () => {}
  }
  const initialState: FakeState = {
    ...fakeRootState,
    core: { account: account as EdgeAccount }
  }
  const sweepWallet: Partial<EdgeMemoryWallet> = {
    otherMethods: {},
    ...memoryWallet
  }

  const listeners: Array<() => void> = []
  const push = jest.fn<(name: string, params: unknown) => void>()
  const props = fakeEdgeAppSceneProps('sweepPrivateKeyCalculateFee', {
    memoryWallet: sweepWallet as EdgeMemoryWallet,
    receivingWallet: receivingWallet as EdgeCurrencyWallet,
    sweepPrivateKeyList: tokenIds.map(tokenId => ({
      displayName: String(tokenId),
      key: String(tokenId),
      pluginId: 'bitcoin',
      tokenId
    }))
  })
  const navigation = Object.assign({}, props.navigation, {
    addListener: (_name: string, listener: () => void) => {
      listeners.push(listener)
      return () => {}
    },
    push
  })
  const rendered = render(
    <FakeProviders initialState={initialState}>
      <SweepPrivateKeyCalculateFeeScene {...props} navigation={navigation} />
    </FakeProviders>
  )
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1000)
  })
  const goBack = (): void => {
    for (const listener of listeners) listener()
  }
  return { goBack, push, rendered }
}

describe('SweepPrivateKeyCalculateFeeScene', () => {
  beforeEach(() => {
    mockShowError.mockClear()
    mockShowInsufficientFeesModal.mockClear()
  })

  it('shows each fee and hands over the transactions', async () => {
    const { wallet } = makeFakeActivationWallet({
      balances: [
        [null, '5000'],
        ['usdc', '1000']
      ],
      dollarTokenIds: ['usdc']
    })
    const { push, rendered } = await renderScene([null, 'usdc'], wallet)
    expect(rendered.getByText('USDC 1 (€ 0.00)')).toBeTruthy()
    expect(rendered.getByText('₿ 0 (€0)')).toBeTruthy()

    const slider = rendered.UNSAFE_getByType(SafeSlider)
    expect(slider.props.disabled).toBe(false)
    await slider.props.onSlidingComplete(() => {})
    expect(push).toHaveBeenCalledWith(
      'sweepPrivateKeyCompletion',
      expect.objectContaining({
        hasIncludedAssets: false,
        unsignedEdgeTransactions: [
          expect.objectContaining({ tokenId: null, nativeAmount: '-5000' }),
          expect.objectContaining({ tokenId: 'usdc', nativeAmount: '-900' })
        ]
      })
    )
    rendered.unmount()
  })

  it('names the token that cannot pay for its send', async () => {
    const { wallet } = makeFakeActivationWallet({
      balances: [['usdc', '50']],
      dollarTokenIds: ['usdc']
    })
    const { rendered } = await renderScene(['usdc'], wallet)
    expect(rendered.getByText('Insufficient USDC')).toBeTruthy()
    expect(rendered.UNSAFE_getByType(SafeSlider).props.disabled).toBe(true)
    rendered.unmount()
  })

  it('explains what the sweep is short of when tapped', async () => {
    const fundsError = makeBridgedFundsError(null)
    const { rendered } = await renderScene(['usdc'], {
      getMaxSpendable: async () => '1000',
      makeSpend: async () => {
        throw fundsError
      }
    })
    fireEvent.press(rendered.getByText('Insufficient BTC'))
    expect(mockShowInsufficientFeesModal).toHaveBeenCalledWith(
      expect.objectContaining({
        coreError: fundsError,
        // Buying or swapping would fund the receiving wallet:
        hideBuyAndSwap: true,
        wallet: expect.objectContaining({ id: 'receiver' })
      })
    )
    rendered.unmount()
  })

  it('stays quiet if the wallet is already closed on the way back', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    const { wallet } = makeFakeActivationWallet({
      balances: [['usdc', '1000']],
      dollarTokenIds: ['usdc']
    })
    const error = new TypeError('Cannot call method of closed proxy')
    const { goBack, rendered } = await renderScene(['usdc'], {
      ...wallet,
      close: async () => {
        throw error
      }
    })
    goBack()
    await act(async () => {
      await jest.advanceTimersByTimeAsync(100)
    })
    expect(mockShowError).not.toHaveBeenCalled()
    log.mockRestore()
    rendered.unmount()
  })

  it('leaves out an asset that fails', async () => {
    const { wallet } = makeFakeActivationWallet({
      balances: [
        ['purr', '30'],
        ['usdc', '1000']
      ],
      dollarTokenIds: ['usdc']
    })
    const { push, rendered } = await renderScene(['purr', 'usdc'], {
      ...wallet,
      makeSpend: async spendInfo => {
        if (spendInfo.tokenId === 'purr') throw new Error('Token is frozen')
        return await wallet.makeSpend(spendInfo)
      }
    })
    expect(
      rendered.getAllByText(lstrings.migrate_unknown_error_fragment)
    ).toHaveLength(1)
    expect(mockShowError).toHaveBeenCalledTimes(1)

    await rendered
      .UNSAFE_getByType(SafeSlider)
      .props.onSlidingComplete(() => {})
    expect(push).toHaveBeenCalledWith(
      'sweepPrivateKeyCompletion',
      expect.objectContaining({
        unsignedEdgeTransactions: [expect.objectContaining({ tokenId: 'usdc' })]
      })
    )
    rendered.unmount()
  })

  it.each<[EdgeTokenId[], number]>([
    [['purr', 'usdc'], 1],
    [['usdc'], 0],
    [['usdc', null], 1]
  ])('hands over a bundled transaction for %j', async (tokenIds, included) => {
    const transaction = { ...emptyTransaction, networkFee: '100000000' }
    const { push, rendered } = await renderScene(tokenIds, {
      otherMethods: { makeMaxSpend: async () => transaction }
    })
    expect(rendered.getByText('₿ 1 (€ 18306.89)')).toBeTruthy()
    expect(rendered.queryAllByText(lstrings.string_included)).toHaveLength(
      included
    )

    await rendered
      .UNSAFE_getByType(SafeSlider)
      .props.onSlidingComplete(() => {})
    expect(push).toHaveBeenCalledWith(
      'sweepPrivateKeyCompletion',
      expect.objectContaining({
        hasIncludedAssets: true,
        unsignedEdgeTransactions: [transaction]
      })
    )
    rendered.unmount()
  })

  it('fails every row when there is no receive address', async () => {
    const { wallet } = makeFakeActivationWallet({
      balances: [
        ['purr', '30'],
        ['usdc', '1000']
      ],
      dollarTokenIds: ['usdc']
    })
    const { rendered } = await renderScene(['purr', 'usdc'], wallet, {
      getReceiveAddress: async () => {
        throw new Error('Engine is not ready')
      }
    })
    expect(
      rendered.getAllByText(lstrings.migrate_unknown_error_fragment)
    ).toHaveLength(2)
    expect(mockShowError).toHaveBeenCalledTimes(1)
    expect(rendered.UNSAFE_getByType(SafeSlider).props.disabled).toBe(true)
    rendered.unmount()
  })

  it.each([
    ['goes back', 'separate'],
    ['goes back', 'bundled'],
    ['leaves', 'separate'],
    ['leaves', 'bundled']
  ])(
    'stays quiet after the user %s if a %s estimate fails',
    async (action, estimate) => {
      let rejectLookup: (error: Error) => void = () => {}
      const close = jest.fn(async () => {})
      const lookup = jest.fn(
        async () =>
          await new Promise<never>((resolve, reject) => {
            rejectLookup = reject
          })
      )
      const { goBack, rendered } = await renderScene(['usdc'], {
        close,
        getMaxSpendable: lookup,
        otherMethods: estimate === 'bundled' ? { makeMaxSpend: lookup } : {}
      })
      expect(lookup).toHaveBeenCalledTimes(1)
      if (action === 'goes back') goBack()
      else rendered.unmount()
      expect(close).toHaveBeenCalledTimes(action === 'goes back' ? 1 : 0)

      rejectLookup(new Error('Cannot use a closed object'))
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1000)
      })
      expect(mockShowError).not.toHaveBeenCalled()
      if (action === 'goes back') rendered.unmount()
    }
  )
})
