import { describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import type { EdgeTokenId, EdgeTransaction, EdgeTxAmount } from 'edge-core-js'
import * as React from 'react'

import { EdgeRow } from '../../components/rows/EdgeRow'
import { TxCryptoAmountRow } from '../../components/rows/TxCryptoAmountRow'
import { TransactionDetailsScene } from '../../components/scenes/TransactionDetailsScene'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import {
  makeFakeCurrencyConfig,
  makeFakeToken
} from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import { emptyTransaction } from '../../util/migrationFees'

const mockGetRate = jest.fn<(pluginId: string, tokenId: EdgeTokenId) => void>()
jest.mock('../../util/exchangeRates', () => ({
  ...jest.requireActual<object>('../../util/exchangeRates'),
  getHistoricalCryptoRate: async (
    pluginId: string,
    tokenId: EdgeTokenId
  ): Promise<number> => {
    mockGetRate(pluginId, tokenId)
    return tokenId === 'usdc' ? 2 : 0
  }
}))

const fakeCurrencyConfig = makeFakeCurrencyConfig(btcCurrencyInfo, {
  purr: makeFakeToken('PURR'),
  usdc: makeFakeToken('USDC')
})

const fakeCoreWallet: any = {
  balanceMap: new Map([[null, '123123']]),
  blockHeight: 12345,
  currencyConfig: fakeCurrencyConfig,
  currencyInfo: fakeCurrencyConfig.currencyInfo,
  enabledTokenIds: [],
  fiatCurrencyCode: 'iso:USD',
  id: '123',
  name: 'wallet name',
  type: 'wallet:bitcoin',
  watch() {}
}

describe('TransactionDetailsScene', () => {
  const fakeState: FakeState = {
    core: {
      account: {
        currencyWallets: { '123': fakeCoreWallet },
        currencyConfig: { bitcoin: fakeCurrencyConfig },
        watch() {}
      }
    },
    contacts: [
      {
        givenName: 'Timmy',
        thumbnailPath: 'thumb/nail/path'
      }
    ],
    exchangeRates: {
      crypto: {
        bitcoin: {
          '': {
            'iso:USD': {
              current: 10000
            }
          }
        }
      },
      fiat: {
        'iso:USD': { 'iso:USD': { current: 10000 } }
      }
    }
  }

  it('should render', () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <TransactionDetailsScene
          {...fakeEdgeAppSceneProps('transactionDetails', {
            edgeTransaction: {
              blockHeight: 0,
              currencyCode: 'BTC',
              date: 1535752780.947, // 2018-08-31T21:59:40.947Z
              isSend: false,
              memos: [],
              metadata: { name: 'timmy' },
              nativeAmount: '12300000',
              networkFee: '1',
              networkFees: [],
              otherParams: {},
              ourReceiveAddresses: ['this is an address'],
              signedTx: 'this is a signed tx',
              tokenId: null,
              txid: 'this is the txid',
              walletId: fakeCoreWallet.id
            },
            walletId: fakeCoreWallet.id
          })}
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('should render with negative nativeAmount and fiatAmount', () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <TransactionDetailsScene
          {...fakeEdgeAppSceneProps('transactionDetails', {
            edgeTransaction: {
              blockHeight: 0,
              currencyCode: 'BTC',
              date: 1535752780.947, // 2018-08-31T21:59:40.947Z
              isSend: true,
              memos: [],
              metadata: {
                exchangeAmount: { 'iso:USD': -6392.93 },
                name: 'timmy'
              },
              nativeAmount: '-12300000',
              networkFee: '1',
              networkFees: [],
              otherParams: {},
              ourReceiveAddresses: ['this is an address'],
              signedTx: 'this is a signed tx',
              tokenId: null,
              txid: 'this is the txid',
              walletId: fakeCoreWallet.id
            },
            walletId: fakeCoreWallet.id
          })}
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  /** Renders a send, and returns the text of its crypto amount row. */
  const renderAmount = async (
    tokenId: EdgeTokenId,
    nativeAmount: string,
    networkFees: EdgeTxAmount[]
  ): Promise<string> => {
    const edgeTransaction: EdgeTransaction = {
      blockHeight: 0,
      currencyCode: tokenId ?? 'BTC',
      date: 1535752780.947,
      isSend: true,
      memos: [],
      nativeAmount,
      networkFee:
        networkFees.find(fee => fee.tokenId === tokenId)?.nativeAmount ?? '0',
      networkFees,
      ourReceiveAddresses: [],
      signedTx: '',
      tokenId,
      txid: 'this is the txid',
      walletId: fakeCoreWallet.id
    }
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <TransactionDetailsScene
          {...fakeEdgeAppSceneProps('transactionDetails', {
            edgeTransaction,
            walletId: fakeCoreWallet.id
          })}
        />
      </FakeProviders>
    )
    await act(async () => {
      await jest.advanceTimersByTimeAsync(100)
    })
    const text = rendered.getByText(/ fee\)$/).props.children
    rendered.unmount()
    return text
  }

  it('shows a fee that a token pays for a mainnet send', async () => {
    const text = await renderAmount(null, '-500000000', [
      { tokenId: 'usdc', nativeAmount: '100' }
    ])
    expect(text).toBe('₿ 5 (+1 USDC ($ 2.00) fee)')
  })

  it('shows a fee that another token pays for a token send', async () => {
    const text = await renderAmount('purr', '-300', [
      { tokenId: 'usdc', nativeAmount: '100' }
    ])
    expect(text).toBe('PURR 3 (+1 USDC ($ 2.00) fee)')
  })

  it('takes a fee in the sent asset off the amount', async () => {
    const text = await renderAmount('usdc', '-600', [
      { tokenId: 'usdc', nativeAmount: '100' }
    ])
    expect(text).toBe('USDC 5 (+1 fee)')
  })

  it('leaves out the fiat value when there is no rate', async () => {
    const text = await renderAmount('purr', '-300', [
      { tokenId: null, nativeAmount: '200000000' }
    ])
    expect(text).toBe('PURR 3 (+2 BTC fee)')
  })

  it('shows no other asset for a free token send', async () => {
    mockGetRate.mockClear()
    const text = await renderAmount('purr', '-300', [])
    expect(text).toBe('PURR 3 (+0 fee)')
    // Nothing needs the price of the parent currency:
    expect(mockGetRate).not.toHaveBeenCalledWith('bitcoin', null)
  })

  it.each([
    ['send', '-300', '0', 'GONE unknown amount (+0 fee)'],
    [
      'send with a fee',
      '-300',
      '100',
      'GONE unknown amount (+unknown amount fee)'
    ],
    ['receive', '300', '0', ' unknown amount']
  ])(
    'shows a %s whose custom token is gone',
    (_, nativeAmount, fee, expected) => {
      const transaction: EdgeTransaction = {
        ...emptyTransaction,
        currencyCode: 'GONE',
        nativeAmount,
        networkFees: [{ tokenId: 'gone', nativeAmount: fee }],
        tokenId: 'gone'
      }
      const rendered = render(
        <FakeProviders initialState={fakeState}>
          <TxCryptoAmountRow
            transaction={transaction}
            wallet={fakeCoreWallet}
          />
        </FakeProviders>
      )
      const row = rendered.UNSAFE_getByType(EdgeRow)
      expect(row.props.title).toContain('GONE')
      expect(row.props.body).toBe(expected)
      rendered.unmount()
    }
  )

  it.each([
    ['send', '-250000000', undefined, 'TON 2.5 (+0 fee)'],
    ['swap payout', '250000000', 'TON', 'TON 2.5'],
    ['receive', '250000000', undefined, ' 2.5']
  ])(
    'formats a %s on a chain without a symbol',
    (_, nativeAmount, payoutCurrencyCode, expected) => {
      const currencyConfig = makeFakeCurrencyConfig({
        ...btcCurrencyInfo,
        currencyCode: 'TON',
        denominations: [{ name: 'TON', multiplier: '100000000', symbol: '' }]
      })
      const transaction: EdgeTransaction = {
        ...emptyTransaction,
        currencyCode: 'TON',
        nativeAmount,
        swapData:
          payoutCurrencyCode == null
            ? undefined
            : {
                isEstimate: false,
                payoutAddress: '',
                payoutCurrencyCode,
                payoutNativeAmount: nativeAmount,
                payoutTokenId: null,
                payoutWalletId: '',
                plugin: { pluginId: 'fake', displayName: 'Fake' }
              }
      }
      const rendered = render(
        <FakeProviders initialState={fakeState}>
          <TxCryptoAmountRow
            transaction={transaction}
            wallet={{ ...fakeCoreWallet, currencyConfig }}
          />
        </FakeProviders>
      )
      expect(rendered.UNSAFE_getByType(EdgeRow).props.body).toBe(expected)
      rendered.unmount()
    }
  )
})
