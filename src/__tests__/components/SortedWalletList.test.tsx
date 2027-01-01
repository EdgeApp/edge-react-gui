import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { render } from '@testing-library/react-native'
import type { EdgeAccount, EdgeCurrencyWallet } from 'edge-core-js'
import * as React from 'react'
import { Text } from 'react-native'

import { SortedWalletList } from '../../components/services/SortedWalletList'
import { useSelector } from '../../types/reactRedux'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { makeTestWallet } from '../../util/fake/fakeSearchTestData'

const RATES = {
  bitcoin: 50000,
  ethereum: 2000
}

/** One wallet of the account: its balance is in whole coins. */
interface Row {
  name: string
  chain: 'bitcoin' | 'ethereum'
  coins: number
}

/** A wallet that has not loaded has an id and nothing else. */
const LOADING = 'still loading'

const Order: React.FC = () => {
  const list = useSelector(state => state.sortedWalletList)
  return (
    <Text testID="order">
      {list
        .map(item => (item.type === 'asset' ? item.wallet.name : item.walletId))
        .join(', ')}
    </Text>
  )
}

/** The order the service gives an account's wallets. */
function orderOf(walletsSort: 'highest' | 'lowest', rows: Row[]): string {
  const currencyWallets: Record<string, EdgeCurrencyWallet> = {}
  for (const { name, chain, coins } of rows) {
    const currencyInfo = chain === 'bitcoin' ? btcCurrencyInfo : ethCurrencyInfo
    const multiplier = chain === 'bitcoin' ? 1e8 : 1e18
    currencyWallets[name] = {
      ...makeTestWallet(currencyInfo, name),
      id: name,
      balanceMap: new Map([[null, String(coins * multiplier)]])
    }
  }
  const account = {
    activeWalletIds: [LOADING, ...rows.map(({ name }) => name)],
    currencyConfig: {
      bitcoin: makeFakeCurrencyConfig(btcCurrencyInfo),
      ethereum: makeFakeCurrencyConfig(ethCurrencyInfo)
    },
    currencyWallets,
    watch: () => () => {}
  } as unknown as EdgeAccount

  const rate = (current: number): object => ({ '': { 'iso:USD': { current } } })
  const rendered = render(
    <FakeProviders
      initialState={{
        exchangeRates: {
          crypto: {
            bitcoin: rate(RATES.bitcoin),
            ethereum: rate(RATES.ethereum)
          },
          fiat: {}
        },
        ui: { settings: { defaultIsoFiat: 'iso:USD', walletsSort } }
      }}
    >
      <SortedWalletList account={account} />
      <Order />
    </FakeProviders>
  )
  const order = String(rendered.getByTestId('order').props.children)
  rendered.unmount()
  return order
}

/**
 * Has every sort mix up equal values, as a phone's engine may, where Node's
 * keeps their order: a sort starts from the array backwards.
 */
function makeSortsUnstable(): void {
  const realSort = Array.prototype.sort
  jest
    .spyOn(Array.prototype, 'sort')

    .mockImplementation(function (this: any[], compare) {
      return realSort.call(this.reverse(), compare)
    })
}

describe('SortedWalletList', () => {
  beforeEach(makeSortsUnstable)
  afterEach(() => {
    jest.restoreAllMocks()
  })

  // More coins are not more value: 10 ETH are 20,000 USD, and 1 BTC is 50,000.
  const rows: Row[] = [
    { name: 'some ether', chain: 'ethereum', coins: 10 },
    { name: 'a bitcoin', chain: 'bitcoin', coins: 1 },
    // Neither by name nor by id, which is the name here:
    { name: 'empty two', chain: 'ethereum', coins: 0 },
    { name: 'empty one', chain: 'bitcoin', coins: 0 }
  ]

  it('sorts by the highest value, equal ones as they were and loading ones last', () => {
    expect(orderOf('highest', rows)).toBe(
      'a bitcoin, some ether, empty two, empty one, still loading'
    )
  })

  it('sorts by the lowest value, equal ones as they were and loading ones last', () => {
    expect(orderOf('lowest', rows)).toBe(
      'empty two, empty one, some ether, a bitcoin, still loading'
    )
  })
})
