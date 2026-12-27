import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, render, type RenderAPI } from '@testing-library/react-native'
import type {
  EdgeAccount,
  EdgeCurrencyWallet,
  EdgeMemoryWallet,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'
import * as React from 'react'

import { SweepPrivateKeyCompletionScene } from '../../components/scenes/SweepPrivateKeyCompletionScene'
import { VectorIcon } from '../../components/themed/VectorIcon'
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

const currencyConfig = makeFakeCurrencyConfig(btcCurrencyInfo, {
  purr: makeFakeToken('PURR'),
  usdc: makeFakeToken('USDC')
})

/** Sweeps every asset in the list on the mounted scene. */
const sweep = async (
  tokenIds: EdgeTokenId[],
  changeEnabledTokenIds: EdgeCurrencyWallet['changeEnabledTokenIds'],
  opts: {
    /** One transaction moves every asset. Null if it is missing. */
    bundledTransaction?: EdgeTransaction | null
    walletOverrides?: Partial<EdgeMemoryWallet>
  } = {}
): Promise<{
  broadcasts: EdgeTransaction[]
  close: jest.Mock
  rendered: RenderAPI
}> => {
  const { broadcasts, wallet } = makeFakeActivationWallet({
    balances: tokenIds.map(tokenId => [tokenId, '1000']),
    dollarTokenIds: ['usdc']
  })
  const { bundledTransaction, walletOverrides } = opts
  const unsignedEdgeTransactions: EdgeTransaction[] =
    bundledTransaction == null ? [] : [bundledTransaction]
  for (const tokenId of bundledTransaction === undefined ? tokenIds : []) {
    unsignedEdgeTransactions.push(
      await wallet.makeSpend({
        tokenId,
        spendTargets: [{ publicAddress: 'receiver', nativeAmount: '500' }]
      })
    )
  }

  const close = jest.fn(async () => {})
  const memoryWallet: Partial<EdgeMemoryWallet> = {
    ...wallet,
    close,
    ...walletOverrides
  }
  const receivingWallet: Partial<EdgeCurrencyWallet> = {
    changeEnabledTokenIds,
    currencyConfig,
    currencyInfo: currencyConfig.currencyInfo,
    enabledTokenIds: [],
    id: 'receiver',
    name: 'receiver',
    watch: () => () => {}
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
  const rendered = render(
    <FakeProviders initialState={initialState}>
      <SweepPrivateKeyCompletionScene
        {...fakeEdgeAppSceneProps('sweepPrivateKeyCompletion', {
          hasIncludedAssets: bundledTransaction !== undefined,
          memoryWallet: memoryWallet as EdgeMemoryWallet,
          receivingWallet: receivingWallet as EdgeCurrencyWallet,
          sweepPrivateKeyList: tokenIds.map(tokenId => ({
            displayName: String(tokenId),
            key: String(tokenId),
            pluginId: 'bitcoin',
            tokenId
          })),
          unsignedEdgeTransactions
        })}
      />
    </FakeProviders>
  )
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1000)
  })
  return { broadcasts, close, rendered }
}

/** Reads the status icon of each row, top to bottom. */
const getStatusIcons = (rendered: RenderAPI): string[] =>
  rendered
    .UNSAFE_getAllByType(VectorIcon)
    .map(icon => String(icon.props.name))
    .filter(name => /checkmark|warning/.test(name))

describe('SweepPrivateKeyCompletionScene', () => {
  beforeEach(() => {
    mockShowError.mockClear()
  })

  it('sends the only token once when there is no mainnet send', async () => {
    const changeEnabledTokenIds = jest.fn(
      async (_tokenIds: string[]): Promise<void> => {}
    )
    const { broadcasts, close, rendered } = await sweep(
      ['usdc'],
      changeEnabledTokenIds
    )
    expect(broadcasts.map(tx => tx.tokenId)).toEqual(['usdc'])
    expect(getStatusIcons(rendered)).toEqual(['checkmark-circle-outline'])
    expect(mockShowError).not.toHaveBeenCalled()
    expect(changeEnabledTokenIds).toHaveBeenCalledWith(['usdc'])
    expect(close).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('sends mainnet last and finishes if tokens cannot be enabled', async () => {
    const { broadcasts, close, rendered } = await sweep(
      ['usdc', null],
      async () => {
        throw new Error('Cannot enable tokens')
      }
    )
    expect(broadcasts.map(tx => tx.tokenId)).toEqual(['usdc', null])
    expect(getStatusIcons(rendered)).toEqual([
      'checkmark-circle-outline',
      'checkmark-circle-outline'
    ])
    expect(mockShowError).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it.each<[EdgeTokenId[]]>([[['usdc']], [['usdc', null]]])(
    'sends nothing after a failed token send for %j',
    async tokenIds => {
      const error = new Error('Transfer rejected')
      const broadcastTx = jest.fn(async (): Promise<EdgeTransaction> => {
        throw error
      })
      const changeEnabledTokenIds = jest.fn(
        async (_tokenIds: string[]): Promise<void> => {}
      )
      const { close, rendered } = await sweep(tokenIds, changeEnabledTokenIds, {
        walletOverrides: { broadcastTx }
      })
      expect(broadcastTx).toHaveBeenCalledTimes(1)
      expect(mockShowError.mock.calls).toEqual([[error]])
      expect(getStatusIcons(rendered)).toEqual(
        tokenIds.map(() => 'warning-outline')
      )
      expect(changeEnabledTokenIds).toHaveBeenCalledWith([])
      expect(close).toHaveBeenCalledTimes(1)
      rendered.unmount()
    }
  )

  it.each<[string, EdgeTokenId]>([
    ['token', 'usdc'],
    ['mainnet', null]
  ])('names the asset a failed %s send is short of', async (_, tokenId) => {
    const { rendered } = await sweep(['usdc', null], async () => {}, {
      walletOverrides: {
        broadcastTx: async tx => {
          if (tx.tokenId === tokenId) throw makeBridgedFundsError('purr')
          return tx
        }
      }
    })
    expect(mockShowError.mock.calls).toEqual([[new Error('Insufficient PURR')]])
    rendered.unmount()
  })

  it('counts a send as done when saving it fails', async () => {
    const changeEnabledTokenIds = jest.fn(
      async (_tokenIds: string[]): Promise<void> => {}
    )
    const { broadcasts, rendered } = await sweep(
      ['usdc', null],
      changeEnabledTokenIds,
      {
        walletOverrides: {
          saveTx: async () => {
            throw new Error('Disk full')
          }
        }
      }
    )
    expect(broadcasts.map(tx => tx.tokenId)).toEqual(['usdc', null])
    expect(getStatusIcons(rendered)).toEqual([
      'checkmark-circle-outline',
      'checkmark-circle-outline'
    ])
    expect(mockShowError).toHaveBeenCalledTimes(2)
    expect(changeEnabledTokenIds).toHaveBeenCalledWith(['usdc'])
    rendered.unmount()
  })

  it('completes every row of a bundled tokens-only sweep', async () => {
    const changeEnabledTokenIds = jest.fn(
      async (_tokenIds: string[]): Promise<void> => {}
    )
    const { broadcasts, rendered } = await sweep(
      ['purr', 'usdc'],
      changeEnabledTokenIds,
      { bundledTransaction: emptyTransaction }
    )
    expect(broadcasts).toEqual([emptyTransaction])
    expect(getStatusIcons(rendered)).toEqual([
      'checkmark-circle-outline',
      'checkmark-circle-outline'
    ])
    expect(changeEnabledTokenIds).toHaveBeenCalledWith(['purr', 'usdc'])
    rendered.unmount()
  })

  it('fails every row when a bundled send fails', async () => {
    const error = new Error('Transfer rejected')
    const changeEnabledTokenIds = jest.fn(
      async (_tokenIds: string[]): Promise<void> => {}
    )
    const { close, rendered } = await sweep(
      ['purr', 'usdc'],
      changeEnabledTokenIds,
      {
        bundledTransaction: emptyTransaction,
        walletOverrides: {
          broadcastTx: async () => {
            throw error
          }
        }
      }
    )
    expect(getStatusIcons(rendered)).toEqual([
      'warning-outline',
      'warning-outline'
    ])
    expect(mockShowError.mock.calls).toEqual([[error]])
    expect(changeEnabledTokenIds).toHaveBeenCalledWith([])
    expect(close).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('fails every row when there is nothing to send', async () => {
    const changeEnabledTokenIds = jest.fn(
      async (_tokenIds: string[]): Promise<void> => {}
    )
    const { broadcasts, rendered } = await sweep(
      ['purr', 'usdc'],
      changeEnabledTokenIds,
      { bundledTransaction: null }
    )
    expect(broadcasts).toEqual([])
    expect(getStatusIcons(rendered)).toEqual([
      'warning-outline',
      'warning-outline'
    ])
    expect(mockShowError).toHaveBeenCalledTimes(1)
    expect(changeEnabledTokenIds).toHaveBeenCalledWith([])
    rendered.unmount()
  })
})
