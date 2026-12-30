import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import type {
  EdgeCurrencyWallet,
  EdgeMemoryWallet,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'
import * as React from 'react'

import { SweepPrivateKeyCompletionScene } from '../../components/scenes/SweepPrivateKeyCompletionScene'
import type * as AirshipInstance from '../../components/services/AirshipInstance'
import { showError } from '../../components/services/AirshipInstance'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

jest.mock('../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<typeof AirshipInstance>(
    '../../components/services/AirshipInstance'
  ),
  showError: jest.fn()
}))

jest.mock('../../components/themed/CreateWalletSelectCryptoRow', () =>
  jest.requireActual('../../util/fake/fakeWalletRow')
)

/** Runs a sweep, and returns the assets it sent and the tokens it enabled. */
const sweep = async (
  tokenIds: EdgeTokenId[],
  failingTokenId?: string
): Promise<{ sent: EdgeTokenId[]; enabled: string[] }> => {
  const sent: EdgeTokenId[] = []
  const enabled: string[] = []
  const fakeReceivingWallet: unknown = {
    changeEnabledTokenIds: async (ids: string[]) => {
      enabled.push(...ids)
    },
    currencyInfo: ethCurrencyInfo,
    enabledTokenIds: [],
    name: 'My Ethereum'
  }
  const fakeMemoryWallet: unknown = {
    broadcastTx: async (tx: EdgeTransaction) => {
      if (tx.tokenId === failingTokenId) throw new Error('Rejected')
      sent.push(tx.tokenId)
      return tx
    },
    close: async () => {},
    saveTx: async () => {},
    signTx: async (tx: EdgeTransaction) => tx
  }
  const unsignedEdgeTransactions = tokenIds.map(tokenId => {
    const transaction: unknown = {
      networkFee: '0',
      networkFees: [],
      tokenId,
      walletId: 'memoryWallet'
    }
    return transaction as EdgeTransaction
  })

  render(
    <FakeProviders initialState={fakeRootState}>
      <SweepPrivateKeyCompletionScene
        {...fakeEdgeAppSceneProps('sweepPrivateKeyCompletion', {
          hasIncludedAssets: false,
          memoryWallet: fakeMemoryWallet as EdgeMemoryWallet,
          receivingWallet: fakeReceivingWallet as EdgeCurrencyWallet,
          sweepPrivateKeyList: [],
          unsignedEdgeTransactions
        })}
      />
    </FakeProviders>
  )
  await act(async () => {})
  return { sent, enabled }
}

describe('SweepPrivateKeyCompletionScene', () => {
  beforeEach(() => {
    jest.mocked(showError).mockClear()
  })

  it('sends the tokens and then the mainnet balance', async () => {
    const { sent, enabled } = await sweep(['tokenA', 'tokenB', null])

    expect(sent).toEqual(['tokenA', 'tokenB', null])
    expect(enabled).toEqual(['tokenA', 'tokenB'])
    expect(showError).not.toHaveBeenCalled()
  })

  // The fee screen holds back the mainnet balance when a token cannot be priced:
  it('sends each token once when there is no mainnet transaction', async () => {
    const { sent } = await sweep(['tokenA', 'tokenB'])

    expect(sent).toEqual(['tokenA', 'tokenB'])
    expect(showError).not.toHaveBeenCalled()
  })

  it('stops after a failed token', async () => {
    const { sent, enabled } = await sweep(
      ['tokenA', 'tokenB', 'tokenC', null],
      'tokenB'
    )

    expect(sent).toEqual(['tokenA'])
    expect(enabled).toEqual(['tokenA'])
    expect(showError).toHaveBeenCalledTimes(1)
  })
})
