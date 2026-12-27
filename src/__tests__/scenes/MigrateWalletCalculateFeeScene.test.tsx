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
  EdgeSpendInfo,
  EdgeTokenId
} from 'edge-core-js'
import * as React from 'react'

import { showInsufficientFeesModal } from '../../components/modals/InsufficientFeesModal'
import { MigrateWalletCalculateFeeScene } from '../../components/scenes/MigrateWalletCalculateFeeScene'
import type { MigrateWalletItem } from '../../components/scenes/MigrateWalletSelectCryptoScene'
import type * as AirshipInstance from '../../components/services/AirshipInstance'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import { makeBridgedError } from '../../util/fake/makeBridgedError'
import { getNewAccountAddress } from '../../util/newAccountAddress'

jest.mock('../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<typeof AirshipInstance>(
    '../../components/services/AirshipInstance'
  ),
  showToast: jest.fn()
}))

jest.mock('../../components/modals/InsufficientFeesModal', () => ({
  showInsufficientFeesModal: jest.fn()
}))

jest.mock('../../components/themed/CreateWalletSelectCryptoRow', () =>
  jest.requireActual('../../util/fake/fakeWalletRow')
)

const OWN_ADDRESS = '0x0d73358506663d484945BA85D0cd435ad610B0A0'
const WALLET_ID = 'fakeWallet'

const makeFakeWallet = (
  currencyInfo: typeof ethCurrencyInfo,
  coreError?: Error
): { wallet: EdgeCurrencyWallet; spends: EdgeSpendInfo[] } => {
  const spends: EdgeSpendInfo[] = []
  const wallet: unknown = {
    balanceMap: new Map([[null, '1000000']]),
    currencyConfig: { currencyInfo, allTokens: {} },
    currencyInfo,
    getAddresses: async () => [
      { addressType: 'publicAddress', publicAddress: OWN_ADDRESS }
    ],
    getMaxSpendable: async (spendInfo: EdgeSpendInfo) => {
      if (coreError != null) throw coreError
      spends.push(spendInfo)
      return '900000'
    },
    makeSpend: async (spendInfo: EdgeSpendInfo) => {
      spends.push(spendInfo)
      return { networkFees: [{ tokenId: null, nativeAmount: '100000' }] }
    },
    otherMethods: {},
    syncRatio: 1,
    watch: () => () => {}
  }
  return { wallet: wallet as EdgeCurrencyWallet, spends }
}

/** Opens the fee screen for one wallet and waits for it to price the move. */
const priceMigration = async (
  wallet: EdgeCurrencyWallet,
  tokenIds: EdgeTokenId[] = [null]
): Promise<RenderResult> => {
  const { currencyCode, displayName, pluginId, walletType } =
    wallet.currencyInfo
  const items = tokenIds.map<MigrateWalletItem>(tokenId => ({
    type: 'create',
    key: `create-${pluginId}-${String(tokenId)}`,
    createWalletId: WALLET_ID,
    createWalletIds: [WALLET_ID],
    currencyCode,
    displayName,
    pluginId,
    tokenId,
    walletType
  }))
  const account = {
    currencyWallets: { [WALLET_ID]: wallet },
    watch: () => () => {}
  }
  const initialState: FakeState = {
    ...fakeRootState,
    core: { ...fakeRootState.core, account }
  }

  const rendered = render(
    <FakeProviders initialState={initialState}>
      <MigrateWalletCalculateFeeScene
        {...fakeEdgeAppSceneProps('migrateWalletCalculateFee', {
          migrateWalletList: items
        })}
      />
    </FakeProviders>
  )
  // The screen waits 5 seconds for balances to settle after a sync:
  await act(async () => {
    await jest.advanceTimersByTimeAsync(5000)
  })
  return rendered
}

describe('MigrateWalletCalculateFeeScene', () => {
  beforeEach(() => {
    jest.mocked(showInsufficientFeesModal).mockClear()
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('prices an ethereum move against an address with no account', async () => {
    const { wallet, spends } = makeFakeWallet(ethCurrencyInfo)
    await priceMigration(wallet)

    const publicAddress = await getNewAccountAddress(wallet)
    expect(spends.map(spend => spend.spendTargets)).toEqual([
      [{ publicAddress }],
      [{ publicAddress, nativeAmount: '900000' }]
    ])
  })

  it('keeps the receive address on other chains', async () => {
    const { wallet, spends } = makeFakeWallet(btcCurrencyInfo)
    await priceMigration(wallet)

    expect(spends.map(spend => spend.spendTargets)).toEqual([
      [{ publicAddress: OWN_ADDRESS }],
      [{ publicAddress: OWN_ADDRESS, nativeAmount: '900000' }]
    ])
  })

  it('offers more options for a wallet that cannot pay the fee', async () => {
    const coreError = makeBridgedError(
      'InsufficientFundsError',
      'Insufficient funds'
    )
    const { wallet } = makeFakeWallet(ethCurrencyInfo, coreError)
    const rendered = await priceMigration(wallet)

    await act(async () => {
      fireEvent.press(rendered.getByTestId('walletRow'))
    })
    expect(showInsufficientFeesModal).toHaveBeenCalledTimes(1)
    expect(showInsufficientFeesModal).toHaveBeenCalledWith(
      expect.objectContaining({ coreError, wallet })
    )
  })

  it('offers more options for a wallet with nothing to spend', async () => {
    const { wallet, spends } = makeFakeWallet(ethCurrencyInfo)
    jest.spyOn(wallet, 'getMaxSpendable').mockResolvedValue('0')
    const rendered = await priceMigration(wallet)

    expect(spends).toEqual([])
    await act(async () => {
      fireEvent.press(rendered.getByTestId('walletRow'))
    })
    expect(showInsufficientFeesModal).toHaveBeenCalledTimes(1)
  })

  it('fails when the fees of all assets exceed the balance', async () => {
    const { wallet } = makeFakeWallet(ethCurrencyInfo)
    wallet.balanceMap.set(null, '150000')
    const rendered = await priceMigration(wallet, [
      null,
      'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    ])

    await act(async () => {
      fireEvent.press(rendered.getAllByTestId('walletRow')[0])
    })
    expect(showInsufficientFeesModal).toHaveBeenCalledWith(
      expect.objectContaining({
        coreError: expect.objectContaining({ networkFee: '200000' })
      })
    )
  })

  it('prices all assets at once when the wallet can send them together', async () => {
    const { wallet, spends } = makeFakeWallet(ethCurrencyInfo)
    const makeMaxSpend = jest.fn(async (params: unknown) => ({
      networkFees: [{ tokenId: null, nativeAmount: '100000' }]
    }))
    const tokenId = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    await priceMigration({ ...wallet, otherMethods: { makeMaxSpend } }, [
      null,
      tokenId
    ])

    expect(spends).toEqual([])
    expect(makeMaxSpend).toHaveBeenCalledTimes(1)
    expect(makeMaxSpend).toHaveBeenCalledWith({
      tokenIds: [tokenId, null],
      spendTargets: [{ publicAddress: await getNewAccountAddress(wallet) }]
    })
  })

  it('logs other errors and offers nothing to press', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const coreError = new Error('Server unreachable')
    const { wallet } = makeFakeWallet(ethCurrencyInfo, coreError)
    const rendered = await priceMigration(wallet)

    await act(async () => {
      fireEvent.press(rendered.getByTestId('walletRow'))
    })
    expect(showInsufficientFeesModal).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.any(String), coreError)
  })

  it('stops the spinner when the wallet has no address to give', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    const { wallet, spends } = makeFakeWallet(ethCurrencyInfo)
    jest
      .spyOn(wallet, 'getAddresses')
      .mockRejectedValue(new Error('Engine is gone'))
    const rendered = await priceMigration(wallet)

    expect(spends).toEqual([])
    rendered.getByText('Engine is gone')
  })

  it('looks up the destination once for all assets of a wallet', async () => {
    const { wallet, spends } = makeFakeWallet(ethCurrencyInfo)
    const getAddresses = jest.spyOn(wallet, 'getAddresses')
    await priceMigration(wallet, [
      null,
      'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    ])

    expect(spends).toHaveLength(4)
    expect(getAddresses).toHaveBeenCalledTimes(1)
  })

  // Moving the ETH would strand a token whose fee it has to pay:
  it('stops at the first asset that fails', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    const { wallet, spends } = makeFakeWallet(ethCurrencyInfo)
    jest
      .spyOn(wallet, 'getMaxSpendable')
      .mockRejectedValueOnce(new Error('Token is paused'))
    const rendered = await priceMigration(wallet, [
      null,
      'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    ])

    expect(spends).toEqual([])
    expect(rendered.getAllByText('Token is paused')).toHaveLength(2)
  })

  it('forgets the settling delay when the screen closes', async () => {
    const { wallet, spends } = makeFakeWallet(ethCurrencyInfo)
    const clearTimer = jest.spyOn(global, 'clearTimeout')
    const setTimer = jest.spyOn(global, 'setTimeout')
    const rendered = await priceMigration(wallet)
    const settleIndex = setTimer.mock.calls.findIndex(call => call[1] === 5000)

    rendered.unmount()
    expect(clearTimer).toHaveBeenCalledWith(
      setTimer.mock.results[settleIndex].value
    )
    expect(spends).toHaveLength(2)
  })
})
