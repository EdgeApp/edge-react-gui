import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { render } from '@testing-library/react-native'
import * as React from 'react'
import { Platform } from 'react-native'

import { CreateWalletImportScene } from '../../components/scenes/CreateWalletImportScene'
import { FilledTextInput } from '../../components/themed/FilledTextInput'
import { lstrings } from '../../locales/strings'
import { defaultAccount } from '../../reducers/CoreReducer'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

// Jest doesn't like direct SVG imports
jest.mock('../../assets/images/import-key-icon.svg', () => 'ImportKeySvg')

describe('CreateWalletImportScene', () => {
  const mockState: FakeState = {
    core: {
      account: {
        ...defaultAccount,
        currencyConfig: {
          bitcoin: makeFakeCurrencyConfig(btcCurrencyInfo)
        }
      }
    }
  }

  it('should render with loading props', () => {
    const rendered = render(
      <FakeProviders initialState={mockState}>
        <CreateWalletImportScene
          {...fakeEdgeAppSceneProps('createWalletImport', {
            createWalletList: [
              {
                type: 'create',
                key: `create-wallet:bitcoin-bip49-bitcoin`,
                currencyCode: 'BTC',
                displayName: 'Bitcoin',
                pluginId: 'bitcoin',
                tokenId: null,
                walletType: 'wallet:bitcoin-bip49'
              }
            ],
            walletNames: { 'create-wallet:bitcoin-bip49-bitcoin': 'My Bitcoin' }
          })}
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  describe('keyboards', () => {
    /** The keyboard each field asks for, by its placeholder. */
    const keyboardTypes = (
      pluginId: string
    ): Record<string, string | undefined> => {
      const rendered = render(
        <FakeProviders initialState={mockState}>
          <CreateWalletImportScene
            {...fakeEdgeAppSceneProps('createWalletImport', {
              createWalletList: [
                {
                  type: 'create',
                  key: `create-wallet:${pluginId}`,
                  currencyCode: 'TEST',
                  displayName: 'Test',
                  pluginId,
                  tokenId: null,
                  walletType: `wallet:${pluginId}`
                }
              ],
              walletNames: {}
            })}
          />
        </FakeProviders>
      )
      const out: Record<string, string | undefined> = {}
      for (const field of rendered.UNSAFE_getAllByType(FilledTextInput)) {
        out[field.props.placeholder] = field.props.keyboardType
      }
      rendered.unmount()
      return out
    }

    const keyField = lstrings.create_wallet_import_input_key_or_seed_prompt
    const passphrase = lstrings.create_wallet_import_options_passphrase
    const birthday = `${lstrings.create_wallet_import_options_birthday_height} (${lstrings.fragment_required})`

    afterEach(() => {
      jest.restoreAllMocks()
    })

    it('asks for the protected keyboard by name on Android', () => {
      jest.replaceProperty(Platform, 'OS', 'android')
      expect(keyboardTypes('zano')).toEqual({
        [keyField]: 'visible-password',
        [passphrase]: 'visible-password'
      })
      expect(keyboardTypes('monero')).toEqual({
        [keyField]: 'visible-password',
        [birthday]: 'number-pad'
      })
    })

    it('keeps its keyboards on an iPhone', () => {
      expect(keyboardTypes('zano')).toEqual({
        [keyField]: 'email-address',
        [passphrase]: 'default'
      })
      expect(keyboardTypes('monero')).toEqual({
        [keyField]: 'email-address',
        [birthday]: 'number-pad'
      })
    })
  })
})
