import { describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import type {
  EdgeCurrencyInfo,
  EdgeCurrencyWallet,
  EdgeToken,
  EdgeTokenId
} from 'edge-core-js'
import * as React from 'react'
import { sprintf } from 'sprintf-js'

import compromisedIcon from '../../assets/images/compromisedIcon.png'
import { CryptoIcon } from '../../components/icons/CryptoIcon'
import { WalletIcon } from '../../components/icons/WalletIcon'
import { WalletSyncCircle } from '../../components/progress-indicators/WalletSyncCircle'
import type { CustomAsset } from '../../components/rows/CustomAssetRow'
import { WalletListCurrencyRow } from '../../components/themed/WalletListCurrencyRow'
import { lstrings } from '../../locales/strings'
import { initialState as initialSettings } from '../../reducers/scenes/SettingsReducer'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'

type WatchMock = jest.Mock<(name: string, callback: unknown) => () => void>

interface FakeWallet {
  wallet: EdgeCurrencyWallet
  watch: WatchMock
}

const usdcTokenId = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const usdcToken: EdgeToken = {
  currencyCode: 'USDC',
  displayName: 'USD Coin',
  denominations: [{ name: 'USDC', multiplier: '1000000' }],
  networkLocation: { contractAddress: `0x${usdcTokenId}` }
}

/**
 * A wallet whose `watch` hands out a fresh unsubscribe per call, since the
 * row subscribes to several properties (name, balanceMap, syncRatio).
 */
function makeFakeWallet(
  id: string,
  currencyInfo: EdgeCurrencyInfo,
  tokens: Record<string, EdgeToken> = {}
): FakeWallet {
  const watch: WatchMock = jest.fn(() => jest.fn<() => void>())
  const fakeWallet = {
    balanceMap: new Map<EdgeTokenId, string>([[null, '123123']]),
    currencyConfig: makeFakeCurrencyConfig(currencyInfo, tokens),
    currencyInfo,
    enabledTokenIds: Object.keys(tokens),
    fiatCurrencyCode: 'iso:USD',
    id,
    name: `${currencyInfo.displayName} wallet`,
    syncRatio: 0.5,
    type: currencyInfo.walletType,
    watch
  }
  // A partial fake, cast once where it is defined:
  return { wallet: fakeWallet as unknown as EdgeCurrencyWallet, watch }
}

function makeState(
  wallets: EdgeCurrencyWallet[],
  opts: {
    errors?: Record<string, Error>
    pausedIds?: string[]
    compromisedIds?: string[]
  } = {}
): FakeState {
  const { errors = {}, pausedIds = [], compromisedIds = [] } = opts
  const currencyWallets: Record<string, EdgeCurrencyWallet> = {}
  for (const wallet of wallets) currencyWallets[wallet.id] = wallet
  const securityCheckedWallets: Record<
    string,
    { checked: boolean; modalShown: number }
  > = {}
  for (const id of compromisedIds) {
    securityCheckedWallets[id] = { checked: true, modalShown: 1 }
  }
  return {
    core: {
      account: {
        currencyWallets,
        currencyWalletErrors: errors,
        watch: () => () => {}
      }
    },
    ui: {
      settings: {
        ...initialSettings,
        isAccountBalanceVisible: true,
        securityCheckedWallets,
        userPausedWalletsSet: new Set(pausedIds)
      }
    }
  } as unknown as FakeState
}

describe('WalletListCurrencyRow', () => {
  it('shows a sync circle on a syncing row', () => {
    const { wallet, watch } = makeFakeWallet('btc-1', btcCurrencyInfo)
    const rendered = render(
      <FakeProviders initialState={makeState([wallet])}>
        <WalletListCurrencyRow tokenId={null} wallet={wallet} />
      </FakeProviders>
    )

    const circles = rendered.UNSAFE_getAllByType(WalletSyncCircle)
    expect(circles).toHaveLength(1)
    expect(circles[0].props.wallet).toBe(wallet)
    expect(watch.mock.calls.some(call => call[0] === 'syncRatio')).toBe(true)
    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('releases the sync subscription on unmount', () => {
    const { wallet, watch } = makeFakeWallet('btc-1', btcCurrencyInfo)
    const rendered = render(
      <FakeProviders initialState={makeState([wallet])}>
        <WalletListCurrencyRow tokenId={null} wallet={wallet} />
      </FakeProviders>
    )

    const index = watch.mock.calls.findIndex(call => call[0] === 'syncRatio')
    expect(index).toBeGreaterThanOrEqual(0)
    const result = watch.mock.results[index]
    if (result.type !== 'return') throw new Error('watch did not return')
    const unsubscribe = result.value as jest.Mock
    expect(unsubscribe).not.toHaveBeenCalled()

    rendered.unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('moves the sync circle to the new wallet when a row is recycled', () => {
    const first = makeFakeWallet('btc-1', btcCurrencyInfo)
    const second = makeFakeWallet('btc-2', btcCurrencyInfo)
    const state = makeState([first.wallet, second.wallet])
    const rendered = render(
      <FakeProviders initialState={state}>
        <WalletListCurrencyRow tokenId={null} wallet={first.wallet} />
      </FakeProviders>
    )

    const index = first.watch.mock.calls.findIndex(
      call => call[0] === 'syncRatio'
    )
    expect(index).toBeGreaterThanOrEqual(0)
    const result = first.watch.mock.results[index]
    if (result.type !== 'return') throw new Error('watch did not return')
    const firstUnsubscribe = result.value as jest.Mock
    const firstCircle = rendered.UNSAFE_getByType(WalletSyncCircle)

    rendered.rerender(
      <FakeProviders initialState={state}>
        <WalletListCurrencyRow tokenId={null} wallet={second.wallet} />
      </FakeProviders>
    )

    // The ring remounts with a fresh shared value, not just a new subscription:
    expect(rendered.UNSAFE_getByType(WalletSyncCircle)).not.toBe(firstCircle)
    expect(firstUnsubscribe).toHaveBeenCalledTimes(1)
    expect(second.watch.mock.calls.some(call => call[0] === 'syncRatio')).toBe(
      true
    )
    const circles = rendered.UNSAFE_getAllByType(WalletSyncCircle)
    expect(circles).toHaveLength(1)
    expect(circles[0].props.wallet).toBe(second.wallet)
    rendered.unmount()
  })

  it('remounts the sync circle when a row switches tokens on one wallet', () => {
    const { wallet } = makeFakeWallet('eth-1', ethCurrencyInfo, {
      [usdcTokenId]: usdcToken
    })
    const state = makeState([wallet])
    const rendered = render(
      <FakeProviders initialState={state}>
        <WalletListCurrencyRow tokenId={null} wallet={wallet} />
      </FakeProviders>
    )
    const parentCircle = rendered.UNSAFE_getByType(WalletSyncCircle)

    rendered.rerender(
      <FakeProviders initialState={state}>
        <WalletListCurrencyRow tokenId={usdcTokenId} wallet={wallet} />
      </FakeProviders>
    )

    // The effect deps do not cover the token, so only the key remounts it:
    const tokenCircle = rendered.UNSAFE_getByType(WalletSyncCircle)
    expect(tokenCircle).not.toBe(parentCircle)
    expect(tokenCircle.props.wallet).toBe(wallet)
    rendered.unmount()
  })

  it('keeps the icon size and margins', () => {
    const { wallet } = makeFakeWallet('btc-1', btcCurrencyInfo)
    const rendered = render(
      <FakeProviders initialState={makeState([wallet])}>
        <WalletListCurrencyRow tokenId={null} wallet={wallet} />
      </FakeProviders>
    )

    const icon = rendered.UNSAFE_getByType(CryptoIcon)
    expect(icon.props.sizeRem).toBe(2)
    expect(icon.props.marginRem).toEqual([0, 0.75, 0, 0.25])
    expect(icon.props.pluginId).toBe('bitcoin')
    expect(icon.props.tokenId).toBeNull()
    rendered.unmount()
  })

  it('passes the token to the icon on a token row', () => {
    const { wallet } = makeFakeWallet('eth-1', ethCurrencyInfo, {
      [usdcTokenId]: usdcToken
    })
    const rendered = render(
      <FakeProviders initialState={makeState([wallet])}>
        <WalletListCurrencyRow tokenId={usdcTokenId} wallet={wallet} />
      </FakeProviders>
    )

    expect(rendered.UNSAFE_getByType(CryptoIcon).props.tokenId).toBe(
      usdcTokenId
    )
    const walletIcon = rendered.UNSAFE_getByType(WalletIcon)
    expect(walletIcon.props.tokenId).toBe(usdcTokenId)
    expect(walletIcon.props.wallet).toBe(wallet)
    expect(rendered.UNSAFE_getAllByType(WalletSyncCircle)).toHaveLength(1)
    // The network label shows for a token on its parent chain:
    expect(rendered.getByText('Ethereum')).toBeTruthy()
    rendered.unmount()
  })

  it('shows the compromised badge on a compromised wallet', () => {
    const { wallet } = makeFakeWallet('btc-1', btcCurrencyInfo)
    const rendered = render(
      <FakeProviders
        initialState={makeState([wallet], { compromisedIds: ['btc-1'] })}
      >
        <WalletListCurrencyRow tokenId={null} wallet={wallet} />
      </FakeProviders>
    )

    expect(
      rendered.UNSAFE_getByType(CryptoIcon).props.secondaryIconOverride
    ).toBe(compromisedIcon)
    expect(
      rendered.getByText(lstrings.compromised_key_label, { exact: false })
    ).toBeTruthy()
    rendered.unmount()
  })

  it('shows no badge on a wallet that is not compromised', () => {
    const { wallet } = makeFakeWallet('btc-1', btcCurrencyInfo)
    const rendered = render(
      <FakeProviders initialState={makeState([wallet])}>
        <WalletListCurrencyRow tokenId={null} wallet={wallet} />
      </FakeProviders>
    )

    expect(
      rendered.UNSAFE_getByType(CryptoIcon).props.secondaryIconOverride
    ).toBeUndefined()
    expect(
      rendered.queryByText(lstrings.compromised_key_label, { exact: false })
    ).toBeNull()
    rendered.unmount()
  })

  it('renders a custom asset row without a sync circle', () => {
    const { wallet } = makeFakeWallet('eth-1', ethCurrencyInfo, {
      [usdcTokenId]: usdcToken
    })
    const customAsset: CustomAsset = {
      currencyCode: 'aUSDC',
      displayName: 'Aave USDC',
      nativeBalance: '1000000',
      referenceTokenId: usdcTokenId,
      wallet
    }
    const rendered = render(
      <FakeProviders initialState={makeState([wallet])}>
        <WalletListCurrencyRow
          customAsset={customAsset}
          tokenId={null}
          wallet={wallet}
        />
      </FakeProviders>
    )

    expect(rendered.UNSAFE_queryAllByType(WalletSyncCircle)).toHaveLength(0)
    // CustomAssetRow draws the asset's own name in place of the wallet row:
    expect(rendered.getByText('Aave USDC')).toBeTruthy()
    expect(rendered.queryByText('Ethereum wallet')).toBeNull()
    rendered.unmount()
  })

  it('draws the engine error overlay over the ringed icon', () => {
    const { wallet } = makeFakeWallet('btc-1', btcCurrencyInfo)
    const rendered = render(
      <FakeProviders
        initialState={makeState([wallet], {
          errors: { 'btc-1': new Error('boom') }
        })}
      >
        <WalletListCurrencyRow tokenId={null} wallet={wallet} />
      </FakeProviders>
    )

    expect(
      rendered.getByText(
        sprintf(lstrings.fragment_wallets_wallet_engine_failed_1s, 'boom')
      )
    ).toBeTruthy()
    expect(rendered.UNSAFE_getAllByType(WalletSyncCircle)).toHaveLength(1)
    rendered.unmount()
  })

  it('draws the paused overlay over the ringed icon', () => {
    const { wallet } = makeFakeWallet('btc-1', btcCurrencyInfo)
    const rendered = render(
      <FakeProviders
        initialState={makeState([wallet], { pausedIds: ['btc-1'] })}
      >
        <WalletListCurrencyRow tokenId={null} wallet={wallet} />
      </FakeProviders>
    )

    expect(
      rendered.getByText(lstrings.fragment_wallets_wallet_paused)
    ).toBeTruthy()
    expect(rendered.UNSAFE_getAllByType(WalletSyncCircle)).toHaveLength(1)
    rendered.unmount()
  })

  it('calls the press handlers', async () => {
    const { wallet } = makeFakeWallet('btc-1', btcCurrencyInfo)
    const handlePress = jest.fn<() => void>()
    const handleLongPress = jest.fn<() => void>()
    const rendered = render(
      <FakeProviders initialState={makeState([wallet])}>
        <WalletListCurrencyRow
          tokenId={null}
          wallet={wallet}
          onLongPress={handleLongPress}
          onPress={handlePress}
        />
      </FakeProviders>
    )

    const title = rendered.getByText('BTC')
    await act(async () => {
      fireEvent.press(title)
    })
    expect(handlePress).toHaveBeenCalledWith('btc-1', null, undefined)
    fireEvent(title, 'longPress')
    expect(handleLongPress).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })
})
