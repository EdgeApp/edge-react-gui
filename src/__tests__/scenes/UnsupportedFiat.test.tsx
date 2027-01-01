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
import { sprintf } from 'sprintf-js'

import { CoinRankingDetailsScene } from '../../components/scenes/CoinRankingDetailsScene'
import { TransactionCard } from '../../components/themed/TransactionListRow'
import { lstrings } from '../../locales/strings'
import { initialState } from '../../reducers/scenes/SettingsReducer'
import { getCoingeckoFiat } from '../../selectors/SettingsSelectors'
import { clearRateCache } from '../../util/exchangeRates'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import {
  fakeEdgeAppSceneProps,
  fakeNavigation
} from '../../util/fake/fakeSceneProps'
import { makeTestWallet } from '../../util/fake/fakeSearchTestData'

const mockFetchRates =
  jest.fn<(path: string, options?: { body?: string }) => Promise<unknown>>()
jest.mock('../../util/network', () => ({
  ...jest.requireActual<object>('../../util/network'),
  fetchRates: async (path: string, options?: { body?: string }) =>
    await mockFetchRates(path, options)
}))

// The market details also ask the staking providers for their pools:
jest.mock('../../plugins/stake-plugins/stakePlugins', () => ({
  getStakePlugins: async () => []
}))

// The chart draws with native gestures, and fetches its own history:
jest.mock('../../components/charts/SwipeChart', () => ({
  SwipeChart: () => null
}))

// The app offers the Icelandic krona, and CoinGecko has no prices in it:
const UNSUPPORTED = 'iso:ISK'

const currencyConfig = makeFakeCurrencyConfig(btcCurrencyInfo)

function makeState(defaultIsoFiat: string): FakeState {
  return {
    core: {
      account: {
        currencyConfig: { bitcoin: currencyConfig },
        currencyWallets: {},
        watch: () => () => {}
      }
    },
    ui: { settings: { ...initialState, defaultIsoFiat } }
  }
}

describe('an unsupported default fiat', () => {
  beforeEach(() => {
    mockFetchRates.mockReset()
    mockFetchRates.mockRejectedValue(new Error('No answer set'))
  })

  // The app keeps every rate it gets, which would price the next test's row:
  afterEach(() => {
    clearRateCache()
  })

  it('C779606: uses US dollars for market prices', () => {
    const marketFiat = (isoFiat: string): string =>
      getCoingeckoFiat(makeState(isoFiat) as any)
    expect(marketFiat(UNSUPPORTED)).toBe('USD')
    expect(marketFiat('iso:EUR')).toBe('EUR')
    expect(marketFiat('iso:USD')).toBe('USD')
  })

  /** Opens Bitcoin's market details, priced at 432.10 in any fiat. */
  async function renderMarketDetails(
    defaultIsoFiat: string
  ): Promise<ReturnType<typeof render>> {
    mockFetchRates.mockImplementation(async () => ({
      ok: true,
      json: async () => ({
        data: {
          assetId: 'bitcoin',
          currencyCode: 'btc',
          currencyName: 'Bitcoin',
          imageUrl: 'https://example.com/btc.png',
          allTimeHigh: 500,
          allTimeLow: 1,
          high24h: 450,
          low24h: 400,
          marketCap: 1000000,
          priceChange24h: 5,
          percentChange: {
            hours1: 1,
            hours24: 1,
            days7: 1,
            days30: 1,
            year1: 1
          },
          price: 432.1,
          rank: 1,
          volume24h: 5000
        }
      })
    }))
    const rendered = render(
      <FakeProviders initialState={makeState(defaultIsoFiat)}>
        <CoinRankingDetailsScene
          {...fakeEdgeAppSceneProps('coinRankingDetails', {
            assetId: 'bitcoin'
          })}
        />
      </FakeProviders>
    )
    await act(async () => {})
    return rendered
  }
  const fiatWarning = (shown: string, chosen: string): string =>
    sprintf(lstrings.coin_rank_currency_rates_warning_message_2s, shown, chosen)

  it('C779606: shows the market details in US dollars and says so', async () => {
    const rendered = await renderMarketDetails(UNSUPPORTED)
    expect(mockFetchRates).toHaveBeenCalledWith(
      'v2/coinrankAsset/bitcoin?fiatCode=iso:USD',
      undefined
    )
    expect(rendered.getByText('432.10 USD')).toBeTruthy()
    expect(rendered.getByText(fiatWarning('USD', 'ISK'))).toBeTruthy()
    rendered.unmount()
  })

  it('C779606: shows the market details in a supported fiat with no warning', async () => {
    const rendered = await renderMarketDetails('iso:EUR')
    expect(mockFetchRates).toHaveBeenCalledWith(
      'v2/coinrankAsset/bitcoin?fiatCode=iso:EUR',
      undefined
    )
    expect(rendered.getByText('432.10 EUR')).toBeTruthy()
    expect(
      rendered.queryByText(lstrings.coin_rank_currency_rates_warning_title)
    ).toBeNull()
    rendered.unmount()
  })

  /** A sent 50,000 satoshis, as the transaction list shows it. */
  async function renderTransaction(): Promise<ReturnType<typeof render>> {
    const wallet = makeTestWallet(btcCurrencyInfo)
    const rendered = render(
      <FakeProviders initialState={makeState(UNSUPPORTED)}>
        <TransactionCard
          navigation={fakeNavigation}
          wallet={wallet}
          transaction={{
            blockHeight: 10,
            currencyCode: 'BTC',
            date: 1700000000,
            isSend: true,
            memos: [],
            metadata: { name: 'Coffee' },
            nativeAmount: '-50000',
            networkFee: '1000',
            networkFees: [],
            ourReceiveAddresses: [],
            signedTx: '',
            tokenId: null,
            txid: 'tx-1',
            walletId: wallet.id
          }}
        />
      </FakeProviders>
    )
    // Let the queued rate request go out and come back:
    await act(async () => {
      await jest.advanceTimersByTimeAsync(2000)
    })
    return rendered
  }

  /** The fiat each history request asked for its prices in. */
  function askedFiats(): string[] {
    return mockFetchRates.mock.calls.map(([path, options]) => {
      expect(path).toBe('v3/rates')
      return JSON.parse(options?.body ?? '{}').targetFiat
    })
  }

  it('C779606: prices the history through US dollars', async () => {
    // Bitcoin at $40,000 and a krona at $0.008, so 0.0005 BTC is kr2,500:
    mockFetchRates.mockImplementation(async (_path, options) => {
      const { targetFiat, crypto, fiat } = JSON.parse(options?.body ?? '{}')
      return {
        ok: true,
        json: async () => ({
          targetFiat,
          crypto: crypto.map((entry: object) => ({ ...entry, rate: 40000 })),
          fiat: fiat.map((entry: { fiatCode: string }) => ({
            ...entry,
            rate: entry.fiatCode === 'ISK' ? 0.008 : 1
          }))
        })
      }
    })
    const rendered = await renderTransaction()
    expect(askedFiats()).toStrictEqual(['USD'])
    expect(rendered.getByText('kr2500.00')).toBeTruthy()
    rendered.unmount()
  })

  it('C779606: still lists a transaction it cannot price', async () => {
    mockFetchRates.mockImplementation(async () => ({
      ok: false,
      text: async () => 'Unsupported fiat'
    }))
    const rendered = await renderTransaction()
    expect(askedFiats()).toStrictEqual(['USD'])
    expect(rendered.getByText('Coffee')).toBeTruthy()
    expect(rendered.getByText('-₿ 0.0005')).toBeTruthy()
    expect(rendered.getByText('kr0.00')).toBeTruthy()
    rendered.unmount()
  })
})
