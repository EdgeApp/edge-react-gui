import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render, waitFor } from '@testing-library/react-native'
import type {
  EdgeCurrencyConfig,
  EdgeCurrencyWallet,
  EdgeTransaction
} from 'edge-core-js'
import * as React from 'react'

import { TransactionCard } from '../../components/themed/TransactionListRow'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'

const mockShareOpen = jest.fn<(options: { url?: string }) => void>()
jest.mock('react-native-share', () => ({
  open: async (options: { url?: string }) => {
    mockShareOpen(options)
  }
}))

const makeFakeWallet = (
  currencyConfig: EdgeCurrencyConfig
): EdgeCurrencyWallet => {
  const fakeWallet: Pick<
    EdgeCurrencyWallet,
    'currencyConfig' | 'currencyInfo' | 'fiatCurrencyCode' | 'id' | 'watch'
  > = {
    currencyConfig,
    currencyInfo: currencyConfig.currencyInfo,
    fiatCurrencyCode: 'iso:USD',
    id: 'lmnop',
    watch: () => () => {}
  }
  return fakeWallet as EdgeCurrencyWallet
}

describe('TransactionListRow', () => {
  it('should render with loading props', () => {
    const fakeCurrencyConfig = makeFakeCurrencyConfig(btcCurrencyInfo)
    const fakeWallet = makeFakeWallet(fakeCurrencyConfig)

    const mockStore: FakeState = {
      core: {
        account: {
          currencyConfig: {
            bitcoin: fakeCurrencyConfig
          }
        }
      }
    }

    const rendered = render(
      <FakeProviders initialState={mockStore}>
        <TransactionCard
          navigation={fakeNavigation}
          wallet={fakeWallet}
          transaction={{
            blockHeight: 10,
            currencyCode: 'BTC',
            date: 123456789,
            nativeAmount: '-100001',
            isSend: true,
            memos: [],
            networkFee: '100000',
            networkFees: [],
            ourReceiveAddresses: [],
            signedTx: '0x12897491827459823745',
            tokenId: null,
            txid: '0x182748768724897ef897234',
            walletId: 'lmnop'
          }}
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  // Long-presses a row and returns the link it shares:
  const shareRow = async (
    otherParams: EdgeTransaction['otherParams']
  ): Promise<string | undefined> => {
    const fakeCurrencyConfig = makeFakeCurrencyConfig({
      ...btcCurrencyInfo,
      transactionExplorer: 'https://example.com/tx/%s'
    })
    const rendered = render(
      <FakeProviders
        initialState={{
          core: { account: { currencyConfig: { bitcoin: fakeCurrencyConfig } } }
        }}
      >
        <TransactionCard
          navigation={fakeNavigation}
          wallet={makeFakeWallet(fakeCurrencyConfig)}
          transaction={{
            blockHeight: 10,
            currencyCode: 'BTC',
            date: 123456789,
            metadata: { name: 'Shared row' },
            nativeAmount: '-100001',
            isSend: true,
            memos: [],
            networkFee: '100000',
            networkFees: [],
            otherParams,
            ourReceiveAddresses: [],
            signedTx: '',
            tokenId: null,
            txid: 'wallet-txid',
            walletId: 'lmnop'
          }}
        />
      </FakeProviders>
    )
    mockShareOpen.mockClear()
    fireEvent(rendered.getByText('Shared row'), 'longPress')
    await waitFor(() => {
      expect(mockShareOpen).toHaveBeenCalledTimes(1)
    })
    rendered.unmount()
    return mockShareOpen.mock.calls[0][0].url
  }

  it('should share the explorer path a plugin provides', async () => {
    expect(await shareRow({ explorerPath: '0xhash' })).toBe(
      'https://example.com/tx/0xhash'
    )
  })

  it('should share the txid without a usable explorer path', async () => {
    const txidUrl = 'https://example.com/tx/wallet-txid'
    expect(await shareRow(undefined)).toBe(txidUrl)
    expect(await shareRow({})).toBe(txidUrl)
    expect(await shareRow({ explorerPath: { path: '0xhash' } })).toBe(txidUrl)
  })
})
