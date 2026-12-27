import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, render, type RenderAPI } from '@testing-library/react-native'
import type {
  EdgeAccount,
  EdgeCurrencyWallet,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'
import * as React from 'react'

import { MigrateWalletCompletionScene } from '../../components/scenes/MigrateWalletCompletionScene'
import { VectorIcon } from '../../components/themed/VectorIcon'
import {
  type FakeActivationWallet,
  makeFakeActivationWallet
} from '../../util/fake/fakeActivationWallet'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

const mockShowError = jest.fn<(error: unknown) => void>()
jest.mock('../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>('../../components/services/AirshipInstance'),
  showError: (error: unknown) => {
    mockShowError(error)
  }
}))

const mockWriteSettings =
  jest.fn<(settings: { securityCheckedWallets: unknown }) => void>()
jest.mock('../../actions/SettingsActions', () => ({
  ...jest.requireActual<object>('../../actions/SettingsActions'),
  readSyncedSettings: async () => ({ securityCheckedWallets: {} }),
  writeSyncedSettings: async (
    _account: EdgeAccount,
    settings: { securityCheckedWallets: unknown }
  ) => {
    mockWriteSettings(settings)
  }
}))

const makeToken = (
  currencyCode: string
): EdgeCurrencyWallet['currencyConfig']['allTokens'][string] => ({
  currencyCode,
  displayName: currencyCode,
  denominations: [{ name: currencyCode, multiplier: '100' }],
  networkLocation: undefined
})
const currencyConfig = makeFakeCurrencyConfig(btcCurrencyInfo, {
  purr: makeToken('PURR'),
  usdc: makeToken('USDC'),
  usdt: makeToken('USDT')
})

const makeWallet = (
  id: string,
  overrides: Partial<EdgeCurrencyWallet>
): EdgeCurrencyWallet => {
  const wallet: Partial<EdgeCurrencyWallet> = {
    changeEnabledTokenIds: async () => {},
    currencyConfig,
    currencyInfo: currencyConfig.currencyInfo,
    enabledTokenIds: [],
    getReceiveAddress: async () => ({
      metadata: {},
      nativeAmount: '0',
      publicAddress: 'receiver'
    }),
    id,
    name: id,
    otherMethods: {},
    renameWallet: async () => {},
    watch: () => () => {},
    ...overrides
  }
  return wallet as EdgeCurrencyWallet
}

/** Runs a whole migration on the mounted scene. */
const migrate = async (
  oldWallet: FakeActivationWallet,
  tokenIds: EdgeTokenId[],
  newWallet: Partial<EdgeCurrencyWallet> = {}
): Promise<RenderAPI> => {
  const account: Partial<EdgeAccount> = {
    allKeys: [],
    createCurrencyWallet: async () => makeWallet('new', newWallet),
    currencyConfig: { bitcoin: currencyConfig },
    currencyWallets: { old: makeWallet('old', oldWallet) },
    watch: () => () => {}
  }
  const initialState: FakeState = {
    ...fakeRootState,
    core: { account: account as EdgeAccount }
  }
  const rendered = render(
    <FakeProviders initialState={initialState}>
      <MigrateWalletCompletionScene
        {...fakeEdgeAppSceneProps('migrateWalletCompletion', {
          migrateWalletList: tokenIds.map(tokenId => ({
            type: 'create',
            createWalletId: 'old',
            currencyCode: tokenId ?? 'BTC',
            displayName: tokenId ?? 'Bitcoin',
            key: `old:${tokenId ?? 'PARENT_TOKEN'}`,
            pluginId: 'bitcoin',
            tokenId,
            walletType: 'wallet:bitcoin'
          }))
        })}
      />
    </FakeProviders>
  )
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1000)
  })
  return rendered
}

/** Reads the status icon of each row, top to bottom. */
const getStatusIcons = (rendered: RenderAPI): string[] =>
  rendered
    .UNSAFE_getAllByType(VectorIcon)
    .map(icon => String(icon.props.name))
    .filter(name => /checkmark|warning/.test(name))

const getAmounts = (
  broadcasts: EdgeTransaction[]
): Array<[EdgeTokenId, string]> =>
  broadcasts.map(tx => [tx.tokenId, tx.nativeAmount])

describe('MigrateWalletCompletionScene', () => {
  beforeEach(() => {
    mockShowError.mockClear()
    mockWriteSettings.mockClear()
  })

  it('takes a token-paid fee off that token and not off mainnet', async () => {
    const { broadcasts, wallet } = makeFakeActivationWallet({
      balances: [
        [null, '5000'],
        ['purr', '30'],
        ['usdc', '1000']
      ],
      dollarTokenIds: ['usdc']
    })
    const rendered = await migrate(wallet, ['usdc', 'purr', null])
    expect(getAmounts(broadcasts)).toEqual([
      ['purr', '-30'],
      ['usdc', '-900'],
      [null, '-5000']
    ])
    expect(mockWriteSettings).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('explains a failed token send and still finishes', async () => {
    const { broadcasts, wallet } = makeFakeActivationWallet({
      balances: [
        [null, '5000'],
        ['purr', '30'],
        ['usdc', '1000']
      ],
      dollarTokenIds: ['usdc']
    })
    const oldWallet: FakeActivationWallet = {
      ...wallet,
      broadcastTx: async tx => {
        if (tx.tokenId === 'purr') throw new Error('Transfer rejected')
        return await wallet.broadcastTx(tx)
      }
    }
    const rendered = await migrate(oldWallet, ['purr', null])
    expect(mockShowError.mock.calls.map(([error]) => String(error))).toEqual([
      'Error: Transfer rejected'
    ])
    expect(getAmounts(broadcasts)).toEqual([[null, '-5000']])
    expect(getStatusIcons(rendered)).toEqual([
      'warning-outline',
      'checkmark-circle-outline'
    ])
    rendered.unmount()
  })

  it('ends with failed rows when the new wallet cannot be set up', async () => {
    const { broadcasts, wallet } = makeFakeActivationWallet({
      balances: [
        [null, '5000'],
        ['usdc', '1000']
      ],
      dollarTokenIds: ['usdc']
    })
    const rendered = await migrate(wallet, ['usdc', null], {
      changeEnabledTokenIds: async () => {
        throw new Error('Cannot enable tokens')
      }
    })
    expect(mockShowError).toHaveBeenCalledTimes(1)
    expect(broadcasts).toEqual([])
    expect(getStatusIcons(rendered)).toEqual([
      'warning-outline',
      'warning-outline'
    ])
    expect(mockWriteSettings).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('keeps going when the old wallet cannot disable its tokens', async () => {
    const { broadcasts, wallet } = makeFakeActivationWallet({
      balances: [
        [null, '5000'],
        ['usdc', '1000']
      ],
      dollarTokenIds: ['usdc']
    })
    const oldWallet = {
      ...wallet,
      changeEnabledTokenIds: async () => {
        throw new Error('Cannot disable tokens')
      }
    }
    const rendered = await migrate(oldWallet, ['usdc', null])
    expect(getAmounts(broadcasts)).toEqual([
      ['usdc', '-900'],
      [null, '-5000']
    ])
    expect(getStatusIcons(rendered)).toEqual([
      'checkmark-circle-outline',
      'checkmark-circle-outline'
    ])
    rendered.unmount()
  })
})
