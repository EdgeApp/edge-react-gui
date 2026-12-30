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
  EdgeCurrencyWallet,
  EdgeMemoryWallet,
  EdgeSpendInfo,
  EdgeTokenId
} from 'edge-core-js'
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
  getAddresses: async () => [
    {
      addressType: 'publicAddress',
      publicAddress: '0x0d73358506663d484945BA85D0cd435ad610B0A0'
    }
  ]
}
const receivingWallet = fakeReceivingWallet as EdgeCurrencyWallet

const TOKEN_ID = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const OTHER_TOKEN_ID = 'dac17f958d2ee523a2206206994597c13d831ec7'

/** Opens the fee screen for a key whose fee check throws `getError`'s result. */
const renderSweep = async (
  getError: (tokenId: EdgeTokenId) => Error | undefined,
  tokenIds: EdgeTokenId[] = [null],
  opts: { balance?: string; maxAmount?: string } = {}
): Promise<{
  rendered: RenderResult
  pricedTokenIds: EdgeTokenId[]
  spends: EdgeSpendInfo[]
}> => {
  const { balance = '1000000', maxAmount = '900000' } = opts
  const pricedTokenIds: EdgeTokenId[] = []
  const spends: EdgeSpendInfo[] = []
  const fakeMemoryWallet: unknown = {
    balanceMap: new Map([[null, balance]]),
    close: async () => {},
    getMaxSpendable: async ({ tokenId }: EdgeSpendInfo) => {
      pricedTokenIds.push(tokenId)
      const error = getError(tokenId)
      if (error != null) throw error
      return maxAmount
    },
    // The core does not fill in `networkFees` for a memory wallet:
    makeSpend: async (spendInfo: EdgeSpendInfo) => {
      spends.push(spendInfo)
      return spendInfo.tokenId == null
        ? { networkFee: '100000', networkFees: [] }
        : { networkFee: '0', networkFees: [], parentNetworkFee: '100000' }
    }
  }
  const { displayName, pluginId } = ethCurrencyInfo
  const rendered = render(
    <FakeProviders initialState={fakeRootState}>
      <SweepPrivateKeyCalculateFeeScene
        {...fakeEdgeAppSceneProps('sweepPrivateKeyCalculateFee', {
          memoryWallet: fakeMemoryWallet as EdgeMemoryWallet,
          receivingWallet,
          sweepPrivateKeyList: tokenIds.map(tokenId => ({
            key: String(tokenId),
            displayName,
            pluginId,
            tokenId
          }))
        })}
      />
    </FakeProviders>
  )
  await act(async () => {})
  return { rendered, pricedTokenIds, spends }
}

/** Opens the fee screen for a key whose fee check fails, and taps its row. */
const pressFailedRow = async (coreError: Error): Promise<void> => {
  const { rendered } = await renderSweep(() => coreError)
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
      lstrings.private_key_modal_sweep_insufficient_funds,
      { trackError: false }
    )
  })

  it.each([
    ['holds nothing', { maxAmount: '0' }],
    ['cannot pay the fees of all assets', { balance: '50000' }]
  ])('says so when the private key %s', async (_label, opts) => {
    const { rendered } = await renderSweep(() => undefined, [null], opts)
    await act(async () => {
      fireEvent.press(rendered.getByTestId('walletRow'))
    })

    expect(showError).toHaveBeenCalledWith(
      lstrings.private_key_modal_sweep_insufficient_funds,
      { trackError: false }
    )
  })

  it('logs other errors and offers nothing to press', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const coreError = new Error('Server unreachable')
    await pressFailedRow(coreError)

    expect(showError).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.any(String), coreError)
  })

  it('shows why the receiving wallet has no address', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest
      .spyOn(receivingWallet, 'getAddresses')
      .mockRejectedValue(new Error('Engine is gone'))
    const { rendered, pricedTokenIds } = await renderSweep(() => undefined)

    expect(pricedTokenIds).toEqual([])
    rendered.getByText('Engine is gone')
  })

  // Sweeping the ETH would strand a token whose fee it has to pay:
  it('keeps the mainnet balance when a token fails', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    const { rendered, pricedTokenIds } = await renderSweep(
      tokenId => (tokenId == null ? undefined : new Error('Token is paused')),
      [TOKEN_ID, null]
    )

    expect(pricedTokenIds).toEqual([TOKEN_ID])
    expect(rendered.getAllByText('Token is paused')).toHaveLength(2)
  })

  it('leaves the token gas out of the mainnet sweep', async () => {
    const { spends } = await renderSweep(() => undefined, [TOKEN_ID, null])

    expect(spends.map(spend => spend.spendTargets[0].nativeAmount)).toEqual([
      '900000',
      '800000'
    ])
  })

  // The engine picks each nonce from the number of pending transactions:
  it('leaves no nonce gap for a token that fails', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    const { spends } = await renderSweep(
      tokenId => (tokenId === TOKEN_ID ? new Error('Paused') : undefined),
      [TOKEN_ID, OTHER_TOKEN_ID, null]
    )

    expect(spends).toHaveLength(1)
    expect(spends[0].tokenId).toBe(OTHER_TOKEN_ID)
    expect(spends[0].pendingTxs).toHaveLength(0)
  })
})
