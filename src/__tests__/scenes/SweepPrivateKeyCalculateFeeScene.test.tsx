import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import type { EdgeCurrencyWallet, EdgeMemoryWallet } from 'edge-core-js'
import * as React from 'react'

import { SweepPrivateKeyCalculateFeeScene } from '../../components/scenes/SweepPrivateKeyCalculateFeeScene'
import type * as AirshipInstance from '../../components/services/AirshipInstance'
import { showError } from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import { makeBridgedError } from '../../util/fake/makeBridgedError'

jest.mock('../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<typeof AirshipInstance>(
    '../../components/services/AirshipInstance'
  ),
  showError: jest.fn()
}))

jest.mock('../../components/themed/CreateWalletSelectCryptoRow', () =>
  jest.requireActual('../../util/fake/fakeWalletRow')
)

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
    jest.mocked(showError).mockClear()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  // Funds added to the receiving wallet cannot pay the private key's fee:
  it('says the private key cannot pay the fee', async () => {
    await pressFailedRow(
      makeBridgedError('InsufficientFundsError', 'Insufficient funds')
    )

    expect(showError).toHaveBeenCalledTimes(1)
    expect(showError).toHaveBeenCalledWith(
      lstrings.private_key_modal_sweep_insufficient_funds
    )
  })

  it('logs other errors and offers nothing to press', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const coreError = new Error('Server unreachable')
    await pressFailedRow(coreError)

    expect(showError).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.any(String), coreError)
  })
})
