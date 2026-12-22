import { describe, expect, it } from '@jest/globals'
import { render } from '@testing-library/react-native'
import * as React from 'react'

import { CurrencySettingsScene } from '../../components/scenes/CurrencySettingsScene'
import { defaultAccount } from '../../reducers/CoreReducer'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

describe('CurrencySettings', () => {
  it('should render', () => {
    const fakeCurrencyConfig = makeFakeCurrencyConfig({
      currencyCode: 'BTG',
      defaultSettings: {},
      denominations: [
        { name: 'BTG', multiplier: '100000000', symbol: '₿' },
        { name: 'mBTG', multiplier: '100000', symbol: 'm₿' },
        { name: 'bits', multiplier: '100', symbol: 'ƀ' }
      ],
      pluginId: 'bitcoin-gold'
    })

    const state: FakeState = {
      core: {
        account: {
          ...defaultAccount,
          currencyConfig: {
            'bitcoin-gold': fakeCurrencyConfig
          }
        }
      }
    }

    const rendered = render(
      <FakeProviders initialState={state}>
        <CurrencySettingsScene
          {...fakeEdgeAppSceneProps('currencySettings', {
            currencyInfo: fakeCurrencyConfig.currencyInfo
          })}
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('shows only the custom servers section for Zcash', () => {
    // The factory hard-codes empty user settings, so override them here:
    const fakeCurrencyConfig = {
      ...makeFakeCurrencyConfig({
        currencyCode: 'ZEC',
        defaultSettings: { enableCustomServers: false, customServers: [] },
        denominations: [{ name: 'ZEC', multiplier: '100000000', symbol: 'Z' }],
        pluginId: 'zcash'
      }),
      userSettings: { enableCustomServers: false, customServers: [] }
    }

    const state: FakeState = {
      core: {
        account: {
          ...defaultAccount,
          currencyConfig: {
            zcash: fakeCurrencyConfig
          }
        }
      }
    }

    const rendered = render(
      <FakeProviders initialState={state}>
        <CurrencySettingsScene
          {...fakeEdgeAppSceneProps('currencySettings', {
            currencyInfo: fakeCurrencyConfig.currencyInfo
          })}
        />
      </FakeProviders>
    )

    // The blockbook and electrum sections reuse this component under another
    // header, so one switch proves no other server section rendered:
    expect(rendered.getByText('Custom Servers')).toBeTruthy()
    expect(rendered.getAllByText('Enable Custom Servers')).toHaveLength(1)
    expect(rendered.queryByText('Denominations')).toBeNull()
    // The asserts above cover only the server switch and denominations. The
    // snapshot is what catches a section that must not render for Zcash,
    // such as Monero or network privacy, appearing:
    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })
})
