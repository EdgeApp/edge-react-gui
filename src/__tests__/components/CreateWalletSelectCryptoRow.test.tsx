import { describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'
import IonIcon from 'react-native-vector-icons/Ionicons'

import { CreateWalletSelectCryptoRow } from '../../components/themed/CreateWalletSelectCryptoRow'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'

describe('WalletListRow', () => {
  const mockState: FakeState = {
    core: {
      account: {
        currencyConfig: {
          bitcoin: makeFakeCurrencyConfig(btcCurrencyInfo)
        },
        watch: () => () => {}
      }
    }
  }

  it('should render with loading props', () => {
    const pluginId = 'bitcoin'
    const walletName = 'My bitcoin wallet'
    const onPress = (): void => {}
    const rightSide = (
      <IonIcon size={26} color="#66EDA8" name="chevron-forward-outline" />
    )

    const rendered = render(
      <FakeProviders initialState={mockState}>
        <CreateWalletSelectCryptoRow
          pluginId={pluginId}
          tokenId={null}
          walletName={walletName}
          onPress={onPress}
          rightSide={rightSide}
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('ignores presses until the last one is handled', async () => {
    let finishPress = (): void => {}
    const handlePress = jest.fn(async () => {
      await new Promise<void>(resolve => {
        finishPress = resolve
      })
    })
    const rendered = render(
      <FakeProviders initialState={mockState}>
        <CreateWalletSelectCryptoRow
          pluginId="bitcoin"
          tokenId={null}
          walletName="My bitcoin wallet"
          onPress={handlePress}
        />
      </FakeProviders>
    )
    const row = rendered.getByText('My bitcoin wallet')

    fireEvent.press(row)
    fireEvent.press(row)
    expect(handlePress).toHaveBeenCalledTimes(1)

    await act(async () => {
      finishPress()
    })
    fireEvent.press(row)
    expect(handlePress).toHaveBeenCalledTimes(2)
    await act(async () => {
      finishPress()
    })
    rendered.unmount()
  })
})
