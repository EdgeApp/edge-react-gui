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
import type { EdgeCurrencyWallet, EdgeSpendInfo } from 'edge-core-js'
import * as React from 'react'
import type * as ReactNative from 'react-native'

import { showInsufficientFeesModal } from '../../components/modals/InsufficientFeesModal'
import { MigrateWalletCalculateFeeScene } from '../../components/scenes/MigrateWalletCalculateFeeScene'
import type { MigrateWalletItem } from '../../components/scenes/MigrateWalletSelectCryptoScene'
import type * as AirshipInstance from '../../components/services/AirshipInstance'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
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
    getReceiveAddress: async () => ({ publicAddress: OWN_ADDRESS }),
    makeSpend: async (spendInfo: EdgeSpendInfo) => {
      spends.push(spendInfo)
      return { networkFee: '100000' }
    },
    otherMethods: {},
    syncRatio: 1,
    watch: () => () => {}
  }
  return { wallet: wallet as EdgeCurrencyWallet, spends }
}

/** Opens the fee screen for one wallet and waits for it to price the move. */
const priceMigration = async (
  wallet: EdgeCurrencyWallet
): Promise<RenderResult> => {
  const { currencyCode, displayName, pluginId, walletType } =
    wallet.currencyInfo
  const item: MigrateWalletItem = {
    type: 'create',
    key: `create-${pluginId}`,
    createWalletId: WALLET_ID,
    createWalletIds: [WALLET_ID],
    currencyCode,
    displayName,
    pluginId,
    tokenId: null,
    walletType
  }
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
          migrateWalletList: [item]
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

/** An error as the app receives it: the core bridge keeps only the name. */
const makeBridgedError = (name: string): Error => {
  const error = new Error('Insufficient funds')
  error.name = name
  return error
}

describe('MigrateWalletCalculateFeeScene', () => {
  beforeEach(() => {
    jest.mocked(showInsufficientFeesModal).mockClear()
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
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
    const coreError = makeBridgedError('InsufficientFundsError')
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

  it('offers nothing to press for other errors', async () => {
    const { wallet } = makeFakeWallet(
      ethCurrencyInfo,
      makeBridgedError('Error')
    )
    const rendered = await priceMigration(wallet)

    await act(async () => {
      fireEvent.press(rendered.getByTestId('walletRow'))
    })
    expect(showInsufficientFeesModal).not.toHaveBeenCalled()
  })
})
