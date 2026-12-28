import { describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import type { EdgeCurrencyWallet } from 'edge-core-js'
import * as React from 'react'

import { AccelerateTxModalComponent } from '../../components/modals/AccelerateTxModal'
import { EdgeModal } from '../../components/modals/EdgeModal'
import { getTheme } from '../../components/services/ThemeContext'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { emptyTransaction } from '../../util/migrationFees'

const mockShowError = jest.fn<(error: unknown) => void>()
jest.mock('../../components/services/AirshipInstance', () => ({
  showError: (error: unknown) => {
    mockShowError(error)
  }
}))

describe('AccelerateTxModalComponent', () => {
  it('should render with loading props', () => {
    const fakeWallet: any = {
      addCustomToken: 'shib',
      fiatCurrencyCode: 'iso:USD',
      currencyInfo: btcCurrencyInfo,
      currencyConfig: makeFakeCurrencyConfig(btcCurrencyInfo)
    }

    const rendered = render(
      <FakeProviders>
        <AccelerateTxModalComponent
          bridge={fakeAirshipBridge}
          isoFiatCurrencyCode="iso:USD"
          replacedTx={{
            blockHeight: 0,
            currencyCode: 'BTC',
            date: 0,
            isSend: true,
            memos: [],
            nativeAmount: '-681',
            networkFee: '681',
            networkFees: [{ tokenId: null, nativeAmount: '681' }],
            otherParams: {},
            ourReceiveAddresses: ['123123123'],
            signedTx: '',
            tokenId: null,
            txid: '',
            walletId: ''
          }}
          acceleratedTx={{
            blockHeight: 0,
            currencyCode: 'BTC',
            date: 0,
            isSend: true,
            memos: [],
            nativeAmount: '-1362',
            networkFee: '1362',
            networkFees: [{ tokenId: null, nativeAmount: '681' }],
            otherParams: {},
            ourReceiveAddresses: ['123123123'],
            signedTx: '',
            tokenId: null,
            txid: '',
            walletId: ''
          }}
          wallet={fakeWallet}
          exchangeRates={{ crypto: {}, fiat: {} }}
          feeDisplayDenomination={{
            multiplier: '1000000',
            name: 'BTC'
          }}
          theme={getTheme()}
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('counts a sent transaction as sent when saving it fails', async () => {
    const saveError = new Error('Cannot save')
    const wallet: Partial<EdgeCurrencyWallet> = {
      broadcastTx: async tx => tx,
      currencyConfig: makeFakeCurrencyConfig(btcCurrencyInfo),
      currencyInfo: btcCurrencyInfo,
      saveTx: async () => {
        throw saveError
      },
      signTx: async tx => tx
    }
    const bridge = {
      ...fakeAirshipBridge,
      reject: jest.fn(),
      resolve: jest.fn()
    }
    const rendered = render(
      <FakeProviders>
        <AccelerateTxModalComponent
          bridge={bridge}
          isoFiatCurrencyCode="iso:USD"
          replacedTx={emptyTransaction}
          acceleratedTx={emptyTransaction}
          wallet={wallet as EdgeCurrencyWallet}
          exchangeRates={{ crypto: {}, fiat: {} }}
          feeDisplayDenomination={{ multiplier: '1000000', name: 'BTC' }}
          theme={getTheme()}
        />
      </FakeProviders>
    )
    await act(async () => {
      await rendered
        .UNSAFE_getByType(AccelerateTxModalComponent)
        .instance.signBroadcastAndSave()
    })
    expect(bridge.resolve).toHaveBeenCalledWith(emptyTransaction)
    expect(bridge.reject).not.toHaveBeenCalled()
    expect(mockShowError).toHaveBeenCalledWith(saveError)
    rendered.unmount()
  })

  it('stays open while the transaction is on its way', async () => {
    let finishBroadcast = (): void => {}
    const wallet: Partial<EdgeCurrencyWallet> = {
      broadcastTx: async tx => {
        await new Promise<void>(resolve => {
          finishBroadcast = resolve
        })
        return tx
      },
      currencyConfig: makeFakeCurrencyConfig(btcCurrencyInfo),
      currencyInfo: btcCurrencyInfo,
      saveTx: async () => {},
      signTx: async tx => tx
    }
    const bridge = {
      ...fakeAirshipBridge,
      reject: jest.fn(),
      resolve: jest.fn()
    }
    const rendered = render(
      <FakeProviders>
        <AccelerateTxModalComponent
          bridge={bridge}
          isoFiatCurrencyCode="iso:USD"
          replacedTx={emptyTransaction}
          acceleratedTx={emptyTransaction}
          wallet={wallet as EdgeCurrencyWallet}
          exchangeRates={{ crypto: {}, fiat: {} }}
          feeDisplayDenomination={{ multiplier: '1000000', name: 'BTC' }}
          theme={getTheme()}
        />
      </FakeProviders>
    )
    const getCancel = (): unknown =>
      rendered.UNSAFE_getByType(EdgeModal).props.onCancel
    expect(getCancel()).toBeInstanceOf(Function)

    let send = Promise.resolve()
    await act(async () => {
      send = rendered
        .UNSAFE_getByType(AccelerateTxModalComponent)
        .instance.signBroadcastAndSave()
    })
    expect(getCancel()).toBeUndefined()

    await act(async () => {
      finishBroadcast()
      await send
    })
    expect(bridge.resolve).toHaveBeenCalledTimes(1)
    expect(bridge.resolve).toHaveBeenCalledWith(emptyTransaction)
    rendered.unmount()
  })
})
