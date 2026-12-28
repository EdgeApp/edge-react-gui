import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import {
  act,
  fireEvent,
  render,
  type RenderAPI
} from '@testing-library/react-native'
import {
  type EdgeAccount,
  type EdgeCurrencyWallet,
  type EdgeTokenId,
  InsufficientFundsError
} from 'edge-core-js'
import * as React from 'react'
import { sprintf } from 'sprintf-js'

import { MigrateWalletCalculateFeeScene } from '../../components/scenes/MigrateWalletCalculateFeeScene'
import type { MigrateWalletItem } from '../../components/scenes/MigrateWalletSelectCryptoScene'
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
  jest.fn<(props: { coreError: unknown; wallet: unknown }) => void>()
jest.mock('../../components/modals/InsufficientFeesModal', () => ({
  showInsufficientFeesModal: async (props: {
    coreError: unknown
    wallet: unknown
  }) => {
    mockShowInsufficientFeesModal(props)
  }
}))

const currencyConfig = makeFakeCurrencyConfig(btcCurrencyInfo, {
  purr: makeFakeToken('PURR'),
  usdc: makeFakeToken('USDC')
})

const makeWallet = (
  id: string,
  overrides: Partial<EdgeCurrencyWallet>
): EdgeCurrencyWallet => {
  const wallet: Partial<EdgeCurrencyWallet> = {
    currencyConfig,
    currencyInfo: currencyConfig.currencyInfo,
    getAddresses: async () => [
      { addressType: 'publicAddress', publicAddress: id }
    ],
    id,
    name: id,
    otherMethods: {},
    syncRatio: 1,
    watch: () => () => {},
    ...overrides
  }
  return wallet as EdgeCurrencyWallet
}

const makeItem = (
  createWalletId: string,
  tokenId: EdgeTokenId
): MigrateWalletItem => ({
  type: 'create',
  createWalletId,
  currencyCode: tokenId ?? 'BTC',
  displayName: tokenId ?? 'Bitcoin',
  key: `${createWalletId}:${tokenId ?? 'PARENT_TOKEN'}`,
  pluginId: 'bitcoin',
  tokenId,
  walletType: 'wallet:bitcoin'
})

/** Mounts the scene, without waiting for any estimates. */
const renderScene = (
  currencyWallets: Record<string, EdgeCurrencyWallet>,
  migrateWalletList: MigrateWalletItem[]
): { push: jest.Mock; rendered: RenderAPI } => {
  const account: Partial<EdgeAccount> = {
    currencyConfig: { bitcoin: currencyConfig },
    currencyWallets,
    watch: () => () => {}
  }
  const initialState: FakeState = {
    ...fakeRootState,
    core: { account: account as EdgeAccount }
  }
  const push = jest.fn()
  const props = fakeEdgeAppSceneProps('migrateWalletCalculateFee', {
    migrateWalletList
  })
  const rendered = render(
    <FakeProviders initialState={initialState}>
      <MigrateWalletCalculateFeeScene
        {...props}
        navigation={Object.assign({}, props.navigation, { push })}
      />
    </FakeProviders>
  )
  return { push, rendered }
}

/** The scene waits 5 seconds for balances after the wallets sync. */
const waitForEstimates = async (): Promise<void> => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(6000)
  })
}

describe('MigrateWalletCalculateFeeScene', () => {
  beforeEach(() => {
    mockShowError.mockClear()
    mockShowInsufficientFeesModal.mockClear()
  })

  it('fails only the wallets that have no usable address', async () => {
    const makeMainnetWallet = (
      id: string,
      overrides: Partial<EdgeCurrencyWallet> = {}
    ): EdgeCurrencyWallet =>
      makeWallet(id, {
        balanceMap: new Map([[null, '5000']]),
        getMaxSpendable: async () => '5000',
        makeSpend: async () => ({ ...emptyTransaction, networkFee: '7' }),
        ...overrides
      })
    const currencyWallets = {
      empty: makeMainnetWallet('empty', { getAddresses: async () => [] }),
      good: makeMainnetWallet('good'),
      offline: makeMainnetWallet('offline', {
        getAddresses: async () => {
          throw new Error('Address lookup failed')
        }
      })
    }
    const { rendered } = renderScene(
      currencyWallets,
      Object.keys(currencyWallets).map(id => makeItem(id, null))
    )
    await waitForEstimates()

    expect(
      rendered.getAllByText(lstrings.migrate_unknown_error_fragment)
    ).toHaveLength(2)
    expect(
      mockShowError.mock.calls.map(([error]) => String(error)).sort()
    ).toEqual([
      'Error: Address lookup failed',
      `Error: ${sprintf(lstrings.migrate_wallet_no_address_1s, 'Bitcoin')}`
    ])
    rendered.unmount()
  })

  it('shows each fee and migrates every asset', async () => {
    const { wallet } = makeFakeActivationWallet({
      balances: [
        [null, '5000'],
        ['usdc', '1000']
      ],
      dollarTokenIds: ['usdc']
    })
    const migrateWalletList = [makeItem('good', null), makeItem('good', 'usdc')]
    const { push, rendered } = renderScene(
      { good: makeWallet('good', wallet) },
      migrateWalletList
    )
    expect(rendered.UNSAFE_getByType(SafeSlider).props.disabled).toBe(true)
    await waitForEstimates()

    expect(rendered.getByText('USDC 1 (€ 0.00)')).toBeTruthy()
    expect(rendered.getByText('₿ 0 (€0)')).toBeTruthy()
    const slider = rendered.UNSAFE_getByType(SafeSlider)
    expect(slider.props.disabled).toBe(false)
    await slider.props.onSlidingComplete(() => {})
    expect(push).toHaveBeenCalledWith('migrateWalletCompletion', {
      migrateWalletList
    })
    rendered.unmount()
  })

  it('migrates the bundled assets of one transaction', async () => {
    const makeMaxSpend = jest.fn(async () => ({
      ...emptyTransaction,
      networkFee: '100000000'
    }))
    const migrateWalletList = [makeItem('good', 'usdc'), makeItem('good', null)]
    const { push, rendered } = renderScene(
      { good: makeWallet('good', { otherMethods: { makeMaxSpend } }) },
      migrateWalletList
    )
    await waitForEstimates()

    expect(rendered.getByText(lstrings.string_included)).toBeTruthy()
    expect(rendered.getByText('₿ 1 (€ 18306.89)')).toBeTruthy()
    await rendered
      .UNSAFE_getByType(SafeSlider)
      .props.onSlidingComplete(() => {})
    expect(push).toHaveBeenCalledWith('migrateWalletCompletion', {
      migrateWalletList
    })
    rendered.unmount()
  })

  it.each<[string, EdgeTokenId[]]>([
    ['first', ['usdc', 'purr']],
    ['last', ['purr', 'usdc']]
  ])(
    'leaves out a token listed %s that only pays the fee',
    async (_, tokenIds) => {
      const { wallet } = makeFakeActivationWallet({
        balances: [
          ['purr', '30'],
          ['usdc', '100']
        ],
        dollarTokenIds: ['usdc']
      })
      const { push, rendered } = renderScene(
        { good: makeWallet('good', wallet) },
        tokenIds.map(tokenId => makeItem('good', tokenId))
      )
      await waitForEstimates()

      expect(rendered.getByText('USDC 1 (€ 0.00)')).toBeTruthy()
      const slider = rendered.UNSAFE_getByType(SafeSlider)
      expect(slider.props.disabled).toBe(false)
      await slider.props.onSlidingComplete(() => {})
      expect(push).toHaveBeenCalledWith('migrateWalletCompletion', {
        migrateWalletList: [makeItem('good', 'purr')]
      })
      expect(mockShowError).not.toHaveBeenCalled()
      rendered.unmount()
    }
  )

  it('still fails the whole wallet when a token needs mainnet gas', async () => {
    const { rendered } = renderScene(
      {
        good: makeWallet('good', {
          balanceMap: new Map([[null, '5']]),
          getMaxSpendable: async () => '5',
          makeSpend: async ({ tokenId }) => {
            if (tokenId == null) return emptyTransaction
            throw new InsufficientFundsError({ tokenId: null })
          }
        })
      },
      [makeItem('good', null), makeItem('good', 'purr')]
    )
    await waitForEstimates()
    expect(rendered.UNSAFE_getByType(SafeSlider).props.disabled).toBe(true)
    rendered.unmount()
  })

  it('explains what a wallet is short of when tapped', async () => {
    const fundsError = makeBridgedFundsError(null)
    const { rendered } = renderScene(
      {
        good: makeWallet('good', {
          balanceMap: new Map([['purr', '30']]),
          getMaxSpendable: async () => '30',
          makeSpend: async () => {
            throw fundsError
          }
        })
      },
      [makeItem('good', 'purr')]
    )
    await waitForEstimates()
    fireEvent.press(rendered.getByText('Insufficient BTC'))
    expect(mockShowInsufficientFeesModal).toHaveBeenCalledWith(
      expect.objectContaining({
        coreError: fundsError,
        wallet: expect.objectContaining({ id: 'good' })
      })
    )
    rendered.unmount()
  })

  it('fails the whole wallet when mainnet has nothing to send', async () => {
    const { rendered } = renderScene(
      {
        good: makeWallet('good', {
          balanceMap: new Map([['purr', '30']]),
          getMaxSpendable: async ({ tokenId }) =>
            tokenId == null ? '0' : '30',
          makeSpend: async () => emptyTransaction
        })
      },
      [makeItem('good', null), makeItem('good', 'purr')]
    )
    await waitForEstimates()
    expect(rendered.getAllByText('Insufficient BTC')).toHaveLength(2)
    expect(rendered.UNSAFE_getByType(SafeSlider).props.disabled).toBe(true)
    rendered.unmount()
  })

  it('fails the whole wallet when a token fails for another reason', async () => {
    const error = new Error('Token is frozen')
    const { rendered } = renderScene(
      {
        good: makeWallet('good', {
          balanceMap: new Map([
            [null, '50'],
            ['purr', '30']
          ]),
          getMaxSpendable: async () => '30',
          makeSpend: async ({ tokenId }) => {
            if (tokenId === 'purr') throw error
            return emptyTransaction
          }
        })
      },
      [makeItem('good', null), makeItem('good', 'purr')]
    )
    await waitForEstimates()
    expect(
      rendered.getAllByText(lstrings.migrate_unknown_error_fragment)
    ).toHaveLength(2)
    expect(mockShowError.mock.calls).toEqual([[error]])
    expect(rendered.UNSAFE_getByType(SafeSlider).props.disabled).toBe(true)
    rendered.unmount()
  })

  it('checks the fee totals when the last token has no funds', async () => {
    const { rendered } = renderScene(
      {
        good: makeWallet('good', {
          balanceMap: new Map([[null, '5']]),
          getMaxSpendable: async ({ tokenId }) =>
            tokenId === 'purr' ? '30' : '0',
          makeSpend: async () => ({ ...emptyTransaction, networkFee: '7' })
        })
      },
      [makeItem('good', 'usdc'), makeItem('good', 'purr')]
    )
    await waitForEstimates()
    expect(rendered.UNSAFE_getByType(SafeSlider).props.disabled).toBe(true)
    rendered.unmount()
  })

  it('stays quiet about a failure after the user leaves', async () => {
    let rejectLookup: (error: Error) => void = () => {}
    const getMaxSpendable = jest.fn(
      async () =>
        await new Promise<string>((resolve, reject) => {
          rejectLookup = reject
        })
    )
    const { rendered } = renderScene(
      { good: makeWallet('good', { getMaxSpendable }) },
      [makeItem('good', null)]
    )
    await waitForEstimates()
    expect(getMaxSpendable).toHaveBeenCalledTimes(1)
    rendered.unmount()
    rejectLookup(new Error('Network request failed'))
    await waitForEstimates()
    expect(mockShowError).not.toHaveBeenCalled()
  })
})
