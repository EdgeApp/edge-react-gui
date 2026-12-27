import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, render, type RenderAPI } from '@testing-library/react-native'
import type {
  EdgeAccount,
  EdgeCurrencyWallet,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'
import * as React from 'react'
import { sprintf } from 'sprintf-js'

import { SceneButtons } from '../../components/buttons/SceneButtons'
import { MigrateWalletCompletionScene } from '../../components/scenes/MigrateWalletCompletionScene'
import type { MigrateWalletItem } from '../../components/scenes/MigrateWalletSelectCryptoScene'
import { VectorIcon } from '../../components/themed/VectorIcon'
import { lstrings } from '../../locales/strings'
import {
  type FakeActivationWallet,
  makeFakeActivationWallet
} from '../../util/fake/fakeActivationWallet'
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

interface MockSettings {
  defaultFiat?: string
  securityCheckedWallets: Record<
    string,
    { checked: boolean; modalShown: number }
  >
}
let mockSettings: MockSettings = { securityCheckedWallets: {} }
const mockReadSettings = jest.fn(async () => mockSettings)
const mockWriteSettings = jest.fn<(settings: MockSettings) => void>()
jest.mock('../../actions/SettingsActions', () => ({
  ...jest.requireActual<object>('../../actions/SettingsActions'),
  readSyncedSettingsToUpdate: async () => await mockReadSettings(),
  writeSyncedSettings: async (
    _account: EdgeAccount,
    settings: MockSettings
  ) => {
    mockWriteSettings(settings)
  }
}))

const currencyConfig = makeFakeCurrencyConfig(btcCurrencyInfo, {
  purr: makeFakeToken('PURR'),
  usdc: makeFakeToken('USDC'),
  usdt: makeFakeToken('USDT')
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
  oldWallet: Partial<EdgeCurrencyWallet>,
  tokenIds: EdgeTokenId[],
  newWallet: Partial<EdgeCurrencyWallet> = {}
): Promise<RenderAPI> => {
  const makeItem = (tokenId: EdgeTokenId): MigrateWalletItem => ({
    type: 'create',
    createWalletId: 'old',
    currencyCode: tokenId ?? 'BTC',
    displayName: tokenId ?? 'Bitcoin',
    key: `old:${tokenId ?? 'PARENT_TOKEN'}`,
    pluginId: 'bitcoin',
    tokenId,
    walletType: 'wallet:bitcoin'
  })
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
          migrateWalletList: tokenIds.map(makeItem)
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
    mockSettings = { securityCheckedWallets: {} }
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

  it('keeps the mainnet balance to retry a failed token', async () => {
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
      'Error: Transfer rejected',
      sprintf(lstrings.migrate_wallet_kept_mainnet_1s, 'BTC')
    ])
    expect(getAmounts(broadcasts)).toEqual([])
    expect(getStatusIcons(rendered)).toEqual([
      'warning-outline',
      'warning-outline'
    ])
    expect(mockWriteSettings).toHaveBeenCalledWith({
      securityCheckedWallets: { old: { checked: false, modalShown: 0 } }
    })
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

  it('finishes a wallet that only holds tokens', async () => {
    const { broadcasts, wallet } = makeFakeActivationWallet({
      balances: [['usdc', '1000']],
      dollarTokenIds: ['usdc']
    })
    const rendered = await migrate(wallet, ['usdc'])
    expect(getAmounts(broadcasts)).toEqual([['usdc', '-900']])
    expect(getStatusIcons(rendered)).toEqual(['checkmark-circle-outline'])
    expect(mockShowError).not.toHaveBeenCalled()
    expect(mockWriteSettings).toHaveBeenCalledWith({
      securityCheckedWallets: { old: { checked: true, modalShown: 0 } }
    })
    rendered.unmount()
  })

  it.each<[string, string, boolean, EdgeTokenId[], string]>([
    ['still warns about', 'tokens-only', false, ['usdc'], '30'],
    ['forgets', 'tokens-only', true, ['usdc'], '0'],
    ['still warns about', 'mainnet', false, ['usdc', null], '30'],
    ['forgets', 'mainnet', true, ['usdc', null], '0']
  ])(
    '%s a wallet after a %s migration by what is left in it',
    async (_verb, _kind, checked, tokenIds, leftBalance) => {
      const { broadcasts, wallet } = makeFakeActivationWallet({
        balances: [
          [null, tokenIds.includes(null) ? '5000' : '0'],
          ['purr', leftBalance],
          ['usdc', '1000']
        ],
        dollarTokenIds: ['usdc']
      })
      const rendered = await migrate(wallet, tokenIds)
      expect(broadcasts).toHaveLength(tokenIds.length)
      expect(mockWriteSettings).toHaveBeenCalledWith({
        securityCheckedWallets: { old: { checked, modalShown: 0 } }
      })
      rendered.unmount()
    }
  )

  it('leaves an unselected mainnet balance alone', async () => {
    const { broadcasts, wallet } = makeFakeActivationWallet({
      balances: [
        [null, '5000'],
        ['usdc', '1000']
      ],
      dollarTokenIds: ['usdc']
    })
    const rendered = await migrate(wallet, ['usdc'])
    expect(getAmounts(broadcasts)).toEqual([['usdc', '-900']])
    expect(mockWriteSettings).toHaveBeenCalledWith({
      securityCheckedWallets: { old: { checked: false, modalShown: 0 } }
    })
    rendered.unmount()
  })

  it('still warns about a balance that a bundled send left out', async () => {
    const { broadcasts, wallet } = makeFakeActivationWallet({
      balances: [
        [null, '5000'],
        ['usdc', '1000']
      ],
      dollarTokenIds: []
    })
    const makeMaxSpend = async (): Promise<EdgeTransaction> => emptyTransaction
    const rendered = await migrate(
      { ...wallet, otherMethods: { makeMaxSpend } },
      ['usdc']
    )
    expect(broadcasts).toHaveLength(1)
    expect(mockWriteSettings).toHaveBeenCalledWith({
      securityCheckedWallets: { old: { checked: false, modalShown: 0 } }
    })
    rendered.unmount()
  })

  it('does not take off a fee the balances already show', async () => {
    const { broadcasts, wallet } = makeFakeActivationWallet({
      balances: [
        [null, '5000'],
        ['purr', '30'],
        ['usdc', '1000']
      ],
      dollarTokenIds: ['usdc'],
      refreshBalances: true
    })
    const rendered = await migrate(wallet, ['usdc', 'purr', null])
    expect(getAmounts(broadcasts)).toEqual([
      ['purr', '-30'],
      ['usdc', '-900'],
      [null, '-5000']
    ])
    rendered.unmount()
  })

  it('does not mark a wallet checked if its only send fails', async () => {
    const { wallet } = makeFakeActivationWallet({
      balances: [['usdc', '1000']],
      dollarTokenIds: ['usdc']
    })
    const oldWallet: FakeActivationWallet = {
      ...wallet,
      broadcastTx: async () => {
        throw new Error('Transfer rejected')
      }
    }
    const rendered = await migrate(oldWallet, ['usdc'])
    expect(getStatusIcons(rendered)).toEqual(['warning-outline'])
    expect(mockWriteSettings).toHaveBeenCalledWith({
      securityCheckedWallets: { old: { checked: false, modalShown: 0 } }
    })
    rendered.unmount()
  })

  it('keeps a wallet checked when its migration fails', async () => {
    mockSettings = {
      securityCheckedWallets: { old: { checked: true, modalShown: 2 } }
    }
    const { wallet } = makeFakeActivationWallet({
      balances: [['usdc', '1000']],
      dollarTokenIds: ['usdc']
    })
    const oldWallet: FakeActivationWallet = {
      ...wallet,
      broadcastTx: async () => {
        throw new Error('Transfer rejected')
      }
    }
    const rendered = await migrate(oldWallet, ['usdc'])
    expect(mockWriteSettings).toHaveBeenCalledWith(mockSettings)
    rendered.unmount()
  })

  it('leaves tokens it did not move enabled', async () => {
    const { wallet } = makeFakeActivationWallet({
      balances: [
        ['purr', '30'],
        ['usdc', '1000']
      ],
      dollarTokenIds: ['usdc']
    })
    const changeEnabledTokenIds = jest.fn(async (_tokenIds: string[]) => {})
    const rendered = await migrate(
      { ...wallet, changeEnabledTokenIds, enabledTokenIds: ['purr', 'usdc'] },
      ['usdc']
    )
    expect(changeEnabledTokenIds.mock.calls).toEqual([[['purr']]])
    rendered.unmount()
  })

  it('finishes when the settings cannot be written', async () => {
    const { wallet } = makeFakeActivationWallet({
      balances: [[null, '5000']],
      dollarTokenIds: []
    })
    // Nothing charges a fee here:
    const oldWallet: FakeActivationWallet = {
      ...wallet,
      makeSpend: async () => emptyTransaction
    }
    const error = new Error('Disk full')
    mockWriteSettings.mockImplementationOnce(() => {
      throw error
    })
    const rendered = await migrate(oldWallet, [null])
    expect(mockShowError.mock.calls).toEqual([[error]])
    expect(getStatusIcons(rendered)).toEqual(['checkmark-circle-outline'])
    expect(
      rendered.UNSAFE_getByType(SceneButtons).props.primary?.disabled
    ).toBe(false)
    rendered.unmount()
  })

  it('does not write settings that it cannot read', async () => {
    const { broadcasts, wallet } = makeFakeActivationWallet({
      balances: [['usdc', '1000']],
      dollarTokenIds: ['usdc']
    })
    const error = new Error('Cannot read settings')
    mockReadSettings.mockImplementationOnce(async () => {
      throw error
    })
    const rendered = await migrate(wallet, ['usdc'])
    expect(broadcasts).toHaveLength(1)
    expect(mockWriteSettings).not.toHaveBeenCalled()
    expect(mockShowError.mock.calls).toEqual([[error]])
    expect(getStatusIcons(rendered)).toEqual(['checkmark-circle-outline'])
    expect(
      rendered.UNSAFE_getByType(SceneButtons).props.primary?.disabled
    ).toBe(false)
    rendered.unmount()
  })

  it.each<[string, EdgeTokenId, boolean]>([
    ['token', 'usdc', false],
    ['mainnet', null, false],
    ['bundled', 'usdc', true]
  ])(
    'names the asset a failed %s send is short of',
    async (_, tokenId, isBundled) => {
      const { wallet } = makeFakeActivationWallet({
        balances: [[tokenId, '1000']],
        dollarTokenIds: []
      })
      const throwFundsError = async (): Promise<EdgeTransaction> => {
        throw makeBridgedFundsError('usdt')
      }
      const rendered = await migrate(
        {
          ...wallet,
          makeSpend: throwFundsError,
          otherMethods: isBundled ? { makeMaxSpend: throwFundsError } : {}
        },
        [tokenId]
      )
      expect(mockShowError.mock.calls).toEqual([
        [new Error('Insufficient USDT')]
      ])
      expect(getStatusIcons(rendered)).toEqual(['warning-outline'])
      rendered.unmount()
    }
  )

  it('keeps settings that change during the migration', async () => {
    const { wallet } = makeFakeActivationWallet({
      balances: [['usdc', '1000']],
      dollarTokenIds: ['usdc']
    })
    const oldWallet: FakeActivationWallet = {
      ...wallet,
      broadcastTx: async tx => {
        mockSettings = {
          defaultFiat: 'EUR',
          securityCheckedWallets: {
            old: { checked: false, modalShown: 3 },
            other: { checked: true, modalShown: 1 }
          }
        }
        return await wallet.broadcastTx(tx)
      }
    }
    const rendered = await migrate(oldWallet, ['usdc'])
    expect(mockWriteSettings).toHaveBeenCalledWith({
      defaultFiat: 'EUR',
      securityCheckedWallets: {
        old: { checked: true, modalShown: 3 },
        other: { checked: true, modalShown: 1 }
      }
    })
    rendered.unmount()
  })

  it('counts a send as done when saving it fails', async () => {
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
      saveTx: async () => {
        throw new Error('Disk full')
      }
    }
    const rendered = await migrate(oldWallet, ['usdc', 'purr', null])
    expect(getAmounts(broadcasts)).toEqual([
      ['purr', '-30'],
      ['usdc', '-900'],
      [null, '-5000']
    ])
    expect(getStatusIcons(rendered)).toEqual([
      'checkmark-circle-outline',
      'checkmark-circle-outline',
      'checkmark-circle-outline'
    ])
    expect(mockShowError).toHaveBeenCalledTimes(3)
    expect(mockWriteSettings).toHaveBeenCalledWith({
      securityCheckedWallets: { old: { checked: true, modalShown: 0 } }
    })
    rendered.unmount()
  })

  it.each(['changeEnabledTokenIds', 'saveTx'])(
    'counts a bundled send as done when %s fails',
    async method => {
      const { broadcasts, wallet } = makeFakeActivationWallet({
        balances: [],
        dollarTokenIds: []
      })
      const makeMaxSpend = jest.fn(
        async (_params: { tokenIds: EdgeTokenId[] }) => emptyTransaction
      )
      const rendered = await migrate(
        {
          ...wallet,
          otherMethods: { makeMaxSpend },
          [method]: async () => {
            throw new Error('Disk full')
          }
        },
        ['usdc', null]
      )
      expect(makeMaxSpend).toHaveBeenCalledWith(
        expect.objectContaining({ tokenIds: ['usdc', null] })
      )
      expect(broadcasts).toHaveLength(1)
      expect(getStatusIcons(rendered)).toEqual([
        'checkmark-circle-outline',
        'checkmark-circle-outline'
      ])
      expect(mockShowError).toHaveBeenCalledTimes(1)
      expect(mockWriteSettings).toHaveBeenCalledWith({
        securityCheckedWallets: { old: { checked: true, modalShown: 0 } }
      })
      rendered.unmount()
    }
  )
})
