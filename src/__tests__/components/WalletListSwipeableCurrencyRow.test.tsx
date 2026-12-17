import { describe, expect, it } from '@jest/globals'
import { render } from '@testing-library/react-native'
import type { EdgeCurrencyWallet, EdgeToken, EdgeTokenMap } from 'edge-core-js'
import * as React from 'react'

import {
  getDisplayCurrencyCode,
  resolveRowToken,
  walletRowTestId
} from '../../components/themed/WalletListCurrencyRow'
import { WalletListSwipeableCurrencyRow } from '../../components/themed/WalletListSwipeableCurrencyRow'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeWalletsTabSceneProps } from '../../util/fake/fakeSceneProps'
import {
  makeTestCurrencyInfo,
  makeTestWallet
} from '../../util/fake/fakeSearchTestData'

function makeFakeWallet(
  pluginId: string,
  currencyCode: string,
  tokens?: EdgeTokenMap
): EdgeCurrencyWallet {
  return makeTestWallet(
    makeTestCurrencyInfo({
      pluginId,
      currencyCode,
      denominations: [{ name: currencyCode, multiplier: '1' }]
    }),
    'My Bitcoin',
    tokens
  )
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
          navigation={
            fakeWalletsTabSceneProps('walletList', undefined).navigation
          }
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

const token: EdgeToken = {
  currencyCode: 'USD',
  displayName: 'US Dollar',
  denominations: [{ name: 'USD', multiplier: '1' }],
  networkLocation: undefined
}

describe('getDisplayCurrencyCode', () => {
  it('uses the currency code', () => {
    const { currencyInfo } = makeFakeWallet('bitcoin', 'BTC')
    expect(getDisplayCurrencyCode(currencyInfo)).toBe('BTC')
    expect(getDisplayCurrencyCode(currencyInfo, token)).toBe('USD')
  })

  it("uses a token's name where the chain shows token names", () => {
    const { currencyInfo } = makeFakeWallet('ripple', 'XRP')
    expect(getDisplayCurrencyCode(currencyInfo)).toBe('XRP')
    expect(getDisplayCurrencyCode(currencyInfo, token)).toBe('US Dollar')
  })
})

describe('resolveRowToken', () => {
  it("takes the given token, else looks its id up in the wallet's", () => {
    const other: EdgeToken = { ...token, currencyCode: 'EUR' }
    const wallet = makeFakeWallet('ripple', 'XRP', { usd: token })
    expect(resolveRowToken(wallet, null)).toBe(undefined)
    expect(resolveRowToken(wallet, 'usd')).toBe(token)
    expect(resolveRowToken(wallet, 'usd', other)).toBe(other)
    expect(resolveRowToken(wallet, 'eur')).toBe(undefined)
  })
})
