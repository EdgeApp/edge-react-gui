import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import type { EdgeCurrencyWallet, EdgeMemoryWallet } from 'edge-core-js'
import * as React from 'react'
import type * as ReactNative from 'react-native'

import { showInsufficientFeesModal } from '../../components/modals/InsufficientFeesModal'
import { SweepPrivateKeyCalculateFeeScene } from '../../components/scenes/SweepPrivateKeyCalculateFeeScene'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

jest.mock('../../components/modals/InsufficientFeesModal', () => ({
  showInsufficientFeesModal: jest.fn()
}))

// The row reads far more of the account than the fee routine under test. Like
// the real row, it ignores taps when it has no press handler:
jest.mock('../../components/themed/CreateWalletSelectCryptoRow', () => {
  const { TouchableOpacity } =
    jest.requireActual<typeof ReactNative>('react-native')
  return {
    CreateWalletSelectCryptoRow: (props: { onPress?: () => void }) => (
      <TouchableOpacity
        testID="walletRow"
        disabled={props.onPress == null}
        onPress={props.onPress}
      />
    )
  }
})

const fakeReceivingWallet: unknown = {
  currencyConfig: { currencyInfo: ethCurrencyInfo, allTokens: {} },
  currencyInfo: ethCurrencyInfo,
  getReceiveAddress: async () => ({
    publicAddress: '0x0d73358506663d484945BA85D0cd435ad610B0A0'
  })
}
const receivingWallet = fakeReceivingWallet as EdgeCurrencyWallet

/** Opens the fee screen for a key whose fee check fails, and taps its row. */
const pressFailedRow = async (coreError: Error): Promise<void> => {
  const fakeMemoryWallet: unknown = {
    balanceMap: new Map([[null, '1000000']]),
    close: async () => {},
    getMaxSpendable: async () => {
      throw coreError
    }
  }
  const { displayName, pluginId } = ethCurrencyInfo
  const rendered = render(
    <FakeProviders initialState={fakeRootState}>
      <SweepPrivateKeyCalculateFeeScene
        {...fakeEdgeAppSceneProps('sweepPrivateKeyCalculateFee', {
          memoryWallet: fakeMemoryWallet as EdgeMemoryWallet,
          receivingWallet,
          sweepPrivateKeyList: [
            { key: 'null', displayName, pluginId, tokenId: null }
          ]
        })}
      />
    </FakeProviders>
  )
  await act(async () => {})
  await act(async () => {
    fireEvent.press(rendered.getByTestId('walletRow'))
  })
}

describe('SweepPrivateKeyCalculateFeeScene', () => {
  beforeEach(() => {
    jest.mocked(showInsufficientFeesModal).mockClear()
  })

  it('offers more options for a key that cannot pay the fee', async () => {
    // The core bridge keeps an error's name, but not its class:
    const coreError = new Error('Insufficient funds')
    coreError.name = 'InsufficientFundsError'
    await pressFailedRow(coreError)

    expect(showInsufficientFeesModal).toHaveBeenCalledTimes(1)
    expect(showInsufficientFeesModal).toHaveBeenCalledWith(
      expect.objectContaining({ coreError, wallet: receivingWallet })
    )
  })

  it('offers nothing to press for other errors', async () => {
    await pressFailedRow(new Error('Server unreachable'))

    expect(showInsufficientFeesModal).not.toHaveBeenCalled()
  })
})
