import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import type { EdgeCurrencyConfig, EdgeTokenId } from 'edge-core-js'
import * as React from 'react'

import { createWallet } from '../../actions/CreateWalletActions'
import { CoinRankingDetailsScene } from '../../components/scenes/CoinRankingDetailsScene'
import { lstrings } from '../../locales/strings'
import { asCoinRankingData } from '../../types/coinrankTypes'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import {
  fakeEdgeAppSceneProps,
  fakeNavigation
} from '../../util/fake/fakeSceneProps'

jest.mock('../../actions/CreateWalletActions', () => ({
  ...jest.requireActual<object>('../../actions/CreateWalletActions'),
  createWallet: jest.fn(() => async () => ({ id: 'new-wallet' }))
}))
jest.mock('../../components/charts/SwipeChart', () => ({
  SwipeChart: () => null
}))
jest.mock('../../plugins/stake-plugins/stakePlugins', () => ({
  getStakePlugins: async () => []
}))
// Leaves the scene on the data passed through its route:
jest.mock('../../util/network', () => ({
  ...jest.requireActual<object>('../../util/network'),
  fetchRates: jest.fn(async () => await new Promise(() => {}))
}))

const mockCreateWallet = createWallet as jest.MockedFunction<
  typeof createWallet
>

const coinRankingData = asCoinRankingData({
  allTimeHigh: 1,
  allTimeLow: 1,
  assetId: 'test-coin',
  currencyCode: 'tst',
  currencyName: 'Test Coin',
  high24h: 1,
  imageUrl: '',
  low24h: 1,
  marketCap: 1,
  percentChange: { hours1: 0, hours24: 0, days7: 0, days30: 0, year1: 0 },
  price: 1,
  priceChange24h: 0,
  rank: 1,
  volume24h: 1
})

interface FakeWallet {
  id: string
  balanceMap: Map<EdgeTokenId, string>
  currencyConfig: EdgeCurrencyConfig
  currencyInfo: EdgeCurrencyConfig['currencyInfo']
  enabledTokenIds: string[]
}

const makeConfig = (pluginId: string): EdgeCurrencyConfig =>
  makeFakeCurrencyConfig({ pluginId, currencyCode: 'TST' })

const makeWallet = (id: string, pluginId: string): FakeWallet => {
  const currencyConfig = makeConfig(pluginId)
  return {
    id,
    balanceMap: new Map([[null, '1000']]),
    currencyConfig,
    currencyInfo: currencyConfig.currencyInfo,
    enabledTokenIds: []
  }
}

/** Shows the page for a coin whose code is TST. */
const renderScene = async (
  configs: EdgeCurrencyConfig[],
  wallets: FakeWallet[] = []
): Promise<ReturnType<typeof render>> => {
  const currencyConfig = Object.fromEntries(
    configs.map(config => [config.currencyInfo.pluginId, config])
  )
  const initialState: FakeState = {
    ...fakeRootState,
    core: {
      account: {
        currencyConfig,
        currencyWallets: Object.fromEntries(
          wallets.map(wallet => [wallet.id, wallet])
        ),
        watch: () => () => {}
      }
    },
    // Makes a bitcoingold wallet the most valuable one:
    exchangeRates: {
      ...fakeRootState.exchangeRates,
      crypto: {
        ...fakeRootState.exchangeRates?.crypto,
        bitcoingold: {
          '': {
            'iso:USD': {
              current: 1000000,
              yesterday: 0,
              expiration: 0,
              yesterdayTimestamp: 0
            }
          }
        }
      }
    }
  }
  const rendered = render(
    <FakeProviders initialState={initialState}>
      <CoinRankingDetailsScene
        {...fakeEdgeAppSceneProps('coinRankingDetails', {
          assetId: 'test-coin',
          coinRankingData
        })}
      />
    </FakeProviders>
  )
  await act(async () => {
    await Promise.resolve()
  })
  return rendered
}

describe('CoinRankingDetailsScene', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    mockCreateWallet.mockClear()
  })

  it('offers no trading buttons for a keys-only coin', async () => {
    const rendered = await renderScene([makeConfig('bitcoingold')])

    expect(rendered.queryByText('Test Coin (TST)')).not.toBeNull()
    expect(rendered.queryByText(lstrings.title_buy)).toBeNull()
    expect(rendered.queryByText(lstrings.title_sell)).toBeNull()
    expect(rendered.queryByText(lstrings.swap)).toBeNull()
    rendered.unmount()
  })

  it('creates the wallet on the live chain, not the keys-only one', async () => {
    const rendered = await renderScene([
      makeConfig('bitcoingold'),
      makeConfig('bitcoin')
    ])

    await act(async () => {
      fireEvent.press(rendered.getByText(lstrings.swap))
    })
    expect(mockCreateWallet).toHaveBeenCalledTimes(1)
    expect(mockCreateWallet.mock.calls[0][1].walletType).toBe('wallet:bitcoin')
    rendered.unmount()
  })

  it('offers no trading buttons for a token on a keys-only chain', async () => {
    const rendered = await renderScene([
      makeFakeCurrencyConfig(
        { pluginId: 'bitcoingold', currencyCode: 'BTG' },
        {
          token: {
            currencyCode: 'TST',
            denominations: [{ multiplier: '1', name: 'TST' }],
            displayName: 'Test Token',
            networkLocation: {}
          }
        }
      )
    ])

    expect(rendered.queryByText('Test Coin (TST)')).not.toBeNull()
    expect(rendered.queryByText(lstrings.title_buy)).toBeNull()
    expect(rendered.queryByText(lstrings.swap)).toBeNull()
    rendered.unmount()
  })

  it('does not pick a keys-only wallet to swap from', async () => {
    const navigate = jest
      .spyOn(fakeNavigation, 'navigate')
      .mockImplementation(() => undefined)
    const rendered = await renderScene(
      [makeConfig('bitcoin')],
      [makeWallet('old', 'bitcoingold'), makeWallet('live', 'ethereum')]
    )

    await act(async () => {
      fireEvent.press(rendered.getByText(lstrings.swap))
    })
    expect(navigate).toHaveBeenCalledWith('edgeTabs', {
      screen: 'swapTab',
      params: {
        screen: 'swapCreate',
        params: expect.objectContaining({
          fromWalletId: 'live',
          toWalletId: 'new-wallet'
        })
      }
    })
    rendered.unmount()
  })
})
