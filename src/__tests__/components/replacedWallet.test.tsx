import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import * as React from 'react'
import { Text } from 'react-native'

import { withWallet } from '../../components/hoc/withWallet'
import * as AirshipInstance from '../../components/services/AirshipInstance'
import { SortedWalletList } from '../../components/services/SortedWalletList'
import { WalletLifecycleComponent } from '../../components/services/WalletLifecycle'
import { useSelector } from '../../types/reactRedux'
import type { WalletListItem } from '../../types/types'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'

const WALLET_ID = 'wallet-a'

/** An account whose core can take a wallet away and give back a new object. */
function makeAccount(): any {
  const watchers = new Map<string, Set<(value: unknown) => void>>()
  const account: any = {
    activeWalletIds: [WALLET_ID],
    allKeys: [{ id: WALLET_ID, archived: false, deleted: false }],
    currencyConfig: {
      bitcoin: {
        allTokens: {},
        currencyInfo: btcCurrencyInfo,
        watch: () => () => {}
      }
    },
    currencyWallets: {},
    waitForCurrencyWallet: async () => await new Promise(() => {}),
    watch: (name: string, callback: (value: unknown) => void) => {
      const callbacks = watchers.get(name) ?? new Set()
      watchers.set(name, callbacks.add(callback))
      return () => callbacks.delete(callback)
    },
    update: async (changes: object) => {
      await act(async () => {
        Object.assign(account, changes)
        for (const [name, value] of Object.entries(changes)) {
          for (const callback of watchers.get(name) ?? []) callback(value)
        }
      })
    }
  }
  return account
}

const makeWallet = (name: string, extra: object = {}): any => ({
  id: WALLET_ID,
  name,
  balanceMap: new Map(),
  currencyInfo: btcCurrencyInfo,
  enabledTokenIds: [],
  paused: true,
  syncRatio: 0,
  changePaused: jest.fn(async () => {}),
  watch: () => () => {},
  ...extra
})

describe('a wallet whose object the core replaces', () => {
  let account: any
  let state: FakeState
  const oldWallet = makeWallet('Old')
  const newWallet = makeWallet('New')

  beforeEach(() => {
    account = makeAccount()
    account.currencyWallets = { [WALLET_ID]: oldWallet }
    state = { ...fakeRootState, core: { account } }
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const renderScene = (): {
    goBack: jest.Mock
    rendered: ReturnType<typeof render>
  } => {
    const Scene = withWallet((props: { wallet: any }) => (
      <Text>{props.wallet.name}</Text>
    ))
    const goBack = jest.fn()
    const rendered = render(
      <FakeProviders initialState={state}>
        <Scene
          navigation={{ goBack }}
          route={{ params: { walletId: WALLET_ID } }}
        />
      </FakeProviders>
    )
    return { goBack, rendered }
  }

  it('keeps a wallet scene open until the new one is there', async () => {
    const { goBack, rendered } = renderScene()
    expect(rendered.queryByText('Old')).not.toBeNull()

    // Core leaves it out of both while it starts the wallet over:
    await account.update({ activeWalletIds: [], currencyWallets: {} })
    expect(rendered.queryByText('Old')).toBeNull()
    await account.update({ activeWalletIds: [WALLET_ID] })
    await account.update({ currencyWallets: { [WALLET_ID]: newWallet } })
    expect(rendered.queryByText('New')).not.toBeNull()
    expect(goBack).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('leaves a wallet scene once the wallet is gone', async () => {
    for (const change of [{ archived: true }, { deleted: true }]) {
      await account.update({ currencyWallets: { [WALLET_ID]: oldWallet } })
      const { goBack, rendered } = renderScene()
      await account.update({
        allKeys: [
          { id: WALLET_ID, archived: false, deleted: false, ...change }
        ],
        currencyWallets: {}
      })
      expect(goBack).toHaveBeenCalledTimes(1)
      rendered.unmount()
    }
  })

  it('leaves a wallet scene whose wallet never was there', () => {
    account.currencyWallets = {}
    const { goBack, rendered } = renderScene()
    expect(goBack).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('puts the new object in the wallet list', async () => {
    let items: WalletListItem[] = []
    const Reader: React.FC = () => {
      items = useSelector(state => state.sortedWalletList)
      return null
    }
    const rendered = render(
      <FakeProviders initialState={state}>
        <SortedWalletList account={account} />
        <Reader />
      </FakeProviders>
    )
    expect(items).toEqual([expect.objectContaining({ wallet: oldWallet })])

    // One render can bring both changes:
    await account.update({ currencyWallets: { [WALLET_ID]: newWallet } })
    const [item] = items
    expect(item.type === 'asset' ? item.wallet : undefined).toBe(newWallet)
    rendered.unmount()
  })

  it('starts the new wallet, and is silent about the old one', async () => {
    const showError = jest
      .spyOn(AirshipInstance, 'showError')
      .mockReturnValue(undefined)
    let fail = (_error: Error): void => {}
    const startingWallet = makeWallet('Old', {
      changePaused: jest.fn(async () => {
        await new Promise<void>((resolve, reject) => {
          fail = reject
        })
      })
    })
    account.currencyWallets = { [WALLET_ID]: startingWallet }
    const context: any = { paused: false, watch: () => () => {} }
    const lifecycle = (wallet: any): React.JSX.Element => (
      <WalletLifecycleComponent
        account={account}
        context={context}
        sortedWalletList={[
          { type: 'asset', key: WALLET_ID, tokenId: null, wallet }
        ]}
        userPausedWalletsSet={new Set()}
      />
    )
    const rendered = render(lifecycle(startingWallet))
    // The account changes first, and then the list:
    await account.update({ currencyWallets: { [WALLET_ID]: newWallet } })
    expect(startingWallet.changePaused).toHaveBeenCalledTimes(1)
    rendered.rerender(lifecycle(newWallet))
    expect(newWallet.changePaused).toHaveBeenCalledWith(false)
    await act(async () => {
      fail(new TypeError('Closed proxy'))
    })
    expect(showError).not.toHaveBeenCalled()
    rendered.unmount()
  })
})
