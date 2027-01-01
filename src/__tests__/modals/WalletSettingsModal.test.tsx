import { describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'

import { WalletSettingsModal } from '../../components/modals/WalletSettingsModal'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'

describe('WalletSettingsModal', () => {
  // A keyboard puts a space after a word picked from its suggestions:
  it('names a new wallet without the space after the name', async () => {
    const resolve = jest.fn()
    const bridge: any = { ...fakeAirshipBridge, resolve }
    const rendered = render(
      <FakeProviders>
        <WalletSettingsModal
          bridge={bridge}
          initialName="My Bitcoin"
          initialSettings={{}}
          pluginId="bitcoin"
        />
      </FakeProviders>
    )
    const input = rendered.getByTestId('walletSettingsNameInput.textInput')
    fireEvent.changeText(input, 'Savings ')
    await act(async () => {
      fireEvent.press(rendered.getByText('Done'))
    })

    expect(resolve).toHaveBeenCalledWith({ name: 'Savings', settings: {} })
    rendered.unmount()
  })

  it.each([
    ['Savings', []],
    ['Travel', [['Savings']]]
  ])('renames a wallet named "%s" to "Savings "', async (oldName, calls) => {
    const renameWallet = jest.fn(async () => {})
    const resolve = jest.fn()
    const bridge: any = { ...fakeAirshipBridge, resolve }
    const wallet: any = {
      name: oldName,
      renameWallet,
      currencyConfig: { userSettings: {} }
    }
    const rendered = render(
      <FakeProviders>
        <WalletSettingsModal
          bridge={bridge}
          initialName={oldName}
          initialSettings={{}}
          pluginId="bitcoin"
          wallet={wallet}
        />
      </FakeProviders>
    )
    const input = rendered.getByTestId('walletSettingsNameInput.textInput')
    fireEvent.changeText(input, 'Savings ')
    await act(async () => {
      fireEvent.press(rendered.getByText('Done'))
    })

    expect(renameWallet.mock.calls).toEqual(calls)
    expect(resolve).toHaveBeenCalledWith(undefined)
    rendered.unmount()
  })

  // One can be there from before, or from another app:
  it('leaves a name that ends in a space alone when it is not edited', async () => {
    const renameWallet = jest.fn(async () => {})
    const wallet: any = {
      name: 'Savings ',
      renameWallet,
      currencyConfig: { userSettings: {} }
    }
    const rendered = render(
      <FakeProviders>
        <WalletSettingsModal
          bridge={fakeAirshipBridge}
          initialName="Savings "
          initialSettings={{}}
          pluginId="bitcoin"
          wallet={wallet}
        />
      </FakeProviders>
    )
    await act(async () => {
      fireEvent.press(rendered.getByText('Done'))
    })
    expect(renameWallet).not.toHaveBeenCalled()
    rendered.unmount()
  })
})
