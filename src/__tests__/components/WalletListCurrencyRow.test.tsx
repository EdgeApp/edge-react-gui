import { describe, expect, it } from '@jest/globals'
import { render } from '@testing-library/react-native'
import * as React from 'react'

import { WalletListCurrencyRow } from '../../components/themed/WalletListCurrencyRow'
import { initialState } from '../../reducers/scenes/SettingsReducer'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { makeTestWallet } from '../../util/fake/fakeSearchTestData'

describe('WalletListCurrencyRow', () => {
  // One bitcoin is worth $30,000, so one satoshi is $0.0003. Only the balance
  // is limited to cents: the unit price beside it keeps more digits on
  // purpose, so a coin worth less than a cent still shows a price. The row cuts
  // the extra digits, so it never shows more than the wallet holds.
  it.each([
    ['above a thousand dollars', '12345678', '$3,703.70'],
    ['with a long fraction', '4115', '$1.23'],
    ['just under the next cent', '4126', '$1.23'], // $1.2378
    ['of a few cents', '110', '$0.03'],
    ['below a cent', '10', '$0.00'],
    ['of nothing', '0', '$0']
  ])(
    'C762544: shows a balance %s with two decimals at most',
    (_what, nativeAmount, expected) => {
      const wallet = Object.assign(makeTestWallet(btcCurrencyInfo), {
        balanceMap: new Map([[null, nativeAmount]])
      })
      const state: FakeState = {
        core: {
          account: {
            currencyConfig: { bitcoin: wallet.currencyConfig },
            currencyWalletErrors: {},
            watch: () => () => {}
          }
        },
        exchangeRates: {
          crypto: { bitcoin: { '': { 'iso:USD': { current: 30000 } } } },
          fiat: { 'iso:USD': { 'iso:USD': { current: 1 } } }
        },
        ui: { settings: { ...initialState, defaultIsoFiat: 'iso:USD' } }
      }
      const rendered = render(
        <FakeProviders initialState={state}>
          <WalletListCurrencyRow tokenId={null} wallet={wallet} />
        </FakeProviders>
      )
      expect(rendered.getByText(expected)).toBeTruthy()
      rendered.unmount()
    }
  )
})
