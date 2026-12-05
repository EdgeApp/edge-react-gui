import { describe, expect, it } from '@jest/globals'
import { render } from '@testing-library/react-native'
import * as React from 'react'

import {
  getDisplayCurrencyCode,
  walletRowTestId
} from '../../components/themed/WalletListCurrencyRow'
import { WalletListSwipeableCurrencyRow } from '../../components/themed/WalletListSwipeableCurrencyRow'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'

function makeFakeWallet(pluginId: string, currencyCode: string): any {
  const currencyConfig = makeFakeCurrencyConfig({
    pluginId,
    currencyCode,
    denominations: [{ name: currencyCode, multiplier: '1' }]
  })
  return {
    id: 'wallet-1',
    currencyConfig,
    currencyInfo: currencyConfig.currencyInfo,
    name: 'My Bitcoin',
    balanceMap: new Map(),
    watch: () => () => {}
  }
}

describe('WalletListSwipeableCurrencyRow', () => {
  it('gives each swipe action a testID under the row', () => {
    const wallet = makeFakeWallet('bitcoin', 'BTC')
    const fakeState: FakeState = {
      core: {
        account: {
          currencyConfig: { bitcoin: wallet.currencyConfig },
          currencyWalletErrors: {},
          watch: () => () => {}
        }
      }
    }

    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletListSwipeableCurrencyRow
          navigation={{} as any}
          tokenId={null}
          wallet={wallet}
        />
      </FakeProviders>
    )

    // The row itself, and both underlays, which stay mounted:
    const row = 'walletListRow.My Bitcoin.BTC'
    for (const testID of [
      row,
      `${row}.request`,
      `${row}.request.menu`,
      `${row}.send`,
      `${row}.send.menu`
    ]) {
      expect(rendered.getAllByTestId(testID)).toHaveLength(1)
    }
    rendered.unmount()
  })
})

describe('walletRowTestId', () => {
  it('joins the prefix, wallet name and display code', () => {
    expect(walletRowTestId('My Bitcoin', 'BTC')).toBe(
      'walletListRow.My Bitcoin.BTC'
    )
    expect(walletRowTestId('My Bitcoin', 'BTC', 'walletPickerRow')).toBe(
      'walletPickerRow.My Bitcoin.BTC'
    )
  })
})

describe('getDisplayCurrencyCode', () => {
  const token: any = { currencyCode: 'USD', displayName: 'US Dollar' }

  it('uses the currency code', () => {
    const wallet = makeFakeWallet('bitcoin', 'BTC')
    expect(getDisplayCurrencyCode(wallet, null)).toBe('BTC')
    expect(getDisplayCurrencyCode(wallet, 'usd', token)).toBe('USD')
  })

  it("uses a token's name where the chain shows token names", () => {
    const wallet = makeFakeWallet('ripple', 'XRP')
    expect(getDisplayCurrencyCode(wallet, null)).toBe('XRP')
    expect(getDisplayCurrencyCode(wallet, 'usd', token)).toBe('US Dollar')
  })

  it("looks a token up in the wallet's tokens", () => {
    const wallet = makeFakeWallet('ripple', 'XRP')
    wallet.currencyConfig.allTokens = { usd: token }
    expect(getDisplayCurrencyCode(wallet, 'usd')).toBe('US Dollar')
  })
})
