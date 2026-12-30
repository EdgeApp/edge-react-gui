import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import type {
  EdgeCurrencyWallet,
  EdgeSpendInfo,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'
import * as React from 'react'

import type * as SettingsActions from '../../actions/SettingsActions'
import { MigrateWalletCompletionScene } from '../../components/scenes/MigrateWalletCompletionScene'
import type { MigrateWalletItem } from '../../components/scenes/MigrateWalletSelectCryptoScene'
import type * as AirshipInstance from '../../components/services/AirshipInstance'
import { showError } from '../../components/services/AirshipInstance'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

jest.mock('../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<typeof AirshipInstance>(
    '../../components/services/AirshipInstance'
  ),
  showError: jest.fn()
}))

jest.mock('../../actions/SettingsActions', () => ({
  ...jest.requireActual<typeof SettingsActions>(
    '../../actions/SettingsActions'
  ),
  updateSyncedSettings: async () => {}
}))

jest.mock('../../components/themed/CreateWalletSelectCryptoRow', () =>
  jest.requireActual('../../util/fake/fakeWalletRow')
)

const WALLET_ID = 'oldWallet'

/** Migrates an ETH wallet with one token, and returns what it sent. */
const migrate = async (
  tokenError?: Error
): Promise<Array<{ tokenId: EdgeTokenId; nativeAmount?: string }>> => {
  const sent: Array<{ tokenId: EdgeTokenId; nativeAmount?: string }> = []
  const { currencyCode, displayName, pluginId, walletType } = ethCurrencyInfo
  const fakeOldWallet: unknown = {
    broadcastTx: async (tx: EdgeTransaction) => tx,
    changeEnabledTokenIds: async () => {},
    currencyInfo: ethCurrencyInfo,
    getMaxSpendable: async () => '900000',
    makeSpend: async ({ spendTargets, tokenId }: EdgeSpendInfo) => {
      if (tokenId != null && tokenError != null) throw tokenError
      sent.push({ tokenId, nativeAmount: spendTargets[0].nativeAmount })
      return { networkFees: [{ tokenId: null, nativeAmount: '100000' }] }
    },
    name: 'My Ethereum',
    otherMethods: {},
    renameWallet: async () => {},
    saveTx: async () => {},
    signTx: async (tx: EdgeTransaction) => tx
  }
  const fakeNewWallet: unknown = {
    changeEnabledTokenIds: async () => {},
    currencyInfo: ethCurrencyInfo,
    enabledTokenIds: [],
    getReceiveAddress: async () => ({ publicAddress: '0x1234' })
  }
  const account = {
    allKeys: [],
    createCurrencyWallet: async () => fakeNewWallet,
    currencyWallets: { [WALLET_ID]: fakeOldWallet as EdgeCurrencyWallet },
    watch: () => () => {}
  }
  const initialState: FakeState = {
    ...fakeRootState,
    core: { ...fakeRootState.core, account }
  }

  render(
    <FakeProviders initialState={initialState}>
      <MigrateWalletCompletionScene
        {...fakeEdgeAppSceneProps('migrateWalletCompletion', {
          migrateWalletList: ['tokenA', null].map<MigrateWalletItem>(
            tokenId => ({
              type: 'create',
              key: `create-${pluginId}-${String(tokenId)}`,
              createWalletId: WALLET_ID,
              createWalletIds: [WALLET_ID],
              currencyCode,
              displayName,
              pluginId,
              tokenId,
              walletType
            })
          )
        })}
      />
    </FakeProviders>
  )
  await act(async () => {})
  return sent
}

describe('MigrateWalletCompletionScene', () => {
  beforeEach(() => {
    jest.mocked(showError).mockClear()
  })

  it('sends the token, and then the ETH its fee did not use', async () => {
    expect(await migrate()).toEqual([
      { tokenId: 'tokenA', nativeAmount: '900000' },
      { tokenId: null, nativeAmount: '800000' }
    ])
    expect(showError).not.toHaveBeenCalled()
  })

  // Moving the ETH would strand a token whose fee it has to pay:
  it('keeps the ETH when the token fails', async () => {
    const error = new Error('Token is paused')

    expect(await migrate(error)).toEqual([])
    expect(showError).toHaveBeenCalledTimes(1)
    expect(showError).toHaveBeenCalledWith(error)
  })
})
