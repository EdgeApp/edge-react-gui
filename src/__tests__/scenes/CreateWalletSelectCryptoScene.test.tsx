import { describe, expect, it } from '@jest/globals'
import { fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'

import { GradientFadeOut } from '../../components/modals/GradientFadeout'
import { CreateWalletSelectCryptoScene } from '../../components/scenes/CreateWalletSelectCryptoScene'
import { avaxCurrencyInfo } from '../../util/fake/fakeAvaxInfo'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

describe('CreateWalletSelectCrypto', () => {
  const mockState: FakeState = {
    core: {
      account: {
        currencyConfig: {
          ethereum: makeFakeCurrencyConfig(ethCurrencyInfo, {
            '1985365e9f78359a9b6ad760e32412f4a445e862': {
              currencyCode: 'REP',
              denominations: [
                { name: 'REP', multiplier: '1000000000000000000' }
              ],
              displayName: 'Augur',
              networkLocation: {
                contractAddress: '0x1985365e9f78359a9B6AD760e32412f4a445E862'
              }
            },
            '221657776846890989a759ba2973e427dff5c9bb': {
              currencyCode: 'REPV2',
              denominations: [
                { name: 'REPV2', multiplier: '1000000000000000000' }
              ],
              displayName: 'Augur v2',
              networkLocation: {
                contractAddress: '0x221657776846890989a759BA2973e427DfF5C9bB'
              }
            },
            '2e91e3e54c5788e9fdd6a181497fdcea1de1bcc1': {
              currencyCode: 'HERC',
              denominations: [
                { name: 'HERC', multiplier: '1000000000000000000' }
              ],
              displayName: 'Hercules',
              networkLocation: {
                contractAddress: '0x2e91E3e54C5788e9FdD6A181497FDcEa1De1bcc1'
              }
            },
            '6b175474e89094c44da98b954eedeac495271d0f': {
              currencyCode: 'DAI',
              denominations: [
                { name: 'DAI', multiplier: '1000000000000000000' }
              ],
              displayName: 'Dai Stablecoin',
              networkLocation: {
                contractAddress: '0x6B175474E89094C44Da98b954EedeAC495271d0F'
              }
            }
          })
        },
        currencyWallets: {
          '123SomeWalletId': {
            currencyInfo: {
              currencyCode: 'ETH',
              displayName: 'Ethereum',
              pluginId: 'ethereum'
            }
          }
        },
        watch: () => () => {}
      }
    }
  }

  it('should render with loading props', () => {
    const rendered = render(
      <FakeProviders initialState={mockState}>
        <CreateWalletSelectCryptoScene
          {...fakeEdgeAppSceneProps('createWalletSelectCrypto', {})}
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('lists defaults, then priority assets, and selects only the defaults', () => {
    const state: FakeState = {
      core: {
        account: {
          currencyConfig: {
            bitcoin: makeFakeCurrencyConfig(btcCurrencyInfo),
            ethereum: makeFakeCurrencyConfig(ethCurrencyInfo),
            avalanche: makeFakeCurrencyConfig(avaxCurrencyInfo)
          },
          currencyWallets: {},
          watch: () => () => {}
        }
      }
    }

    const rendered = render(
      <FakeProviders initialState={state}>
        <CreateWalletSelectCryptoScene
          {...fakeEdgeAppSceneProps('createWalletSelectCrypto', {
            defaultSelection: [{ pluginId: 'avalanche', tokenId: null }],
            prioritySelection: [{ pluginId: 'ethereum', tokenId: null }],
            disableLegacy: true
          })}
        />
      </FakeProviders>
    )

    const rowIds = rendered
      .getAllByTestId(/^createWalletRow\./)
      .map(row => row.props.testID)
    expect(rowIds).toEqual([
      'createWalletRow.create-wallet:avalanche-avalanche',
      'createWalletRow.create-wallet:ethereum-ethereum',
      'createWalletRow.create-wallet:bitcoin-bitcoin'
    ])
    const switchValues = rendered
      .getAllByRole('switch')
      .map(toggle => toggle.props.value)
    expect(switchValues).toEqual([true, false, false])
    rendered.unmount()
  })

  it('clears every selection with Deselect All in the new-account flow', () => {
    const state: FakeState = {
      core: {
        account: {
          currencyConfig: {
            bitcoin: makeFakeCurrencyConfig(btcCurrencyInfo),
            ethereum: makeFakeCurrencyConfig(ethCurrencyInfo),
            avalanche: makeFakeCurrencyConfig(avaxCurrencyInfo)
          },
          currencyWallets: {},
          watch: () => () => {}
        }
      }
    }

    const rendered = render(
      <FakeProviders initialState={state}>
        <CreateWalletSelectCryptoScene
          {...fakeEdgeAppSceneProps('createWalletSelectCrypto', {
            newAccountFlow: async () => {},
            defaultSelection: [
              { pluginId: 'bitcoin', tokenId: null },
              { pluginId: 'ethereum', tokenId: null }
            ],
            disableLegacy: true
          })}
        />
      </FakeProviders>
    )

    const switchValues = (): boolean[] =>
      rendered.getAllByRole('switch').map(toggle => toggle.props.value)
    expect(switchValues()).toEqual([true, true, false])

    expect(rendered.getByTestId('moreWalletsHint')).toBeTruthy()
    expect(rendered.UNSAFE_queryByType(GradientFadeOut)).not.toBeNull()
    fireEvent.press(rendered.getByTestId('deselectAllButton'))

    expect(switchValues()).toEqual([false, false, false])
    expect(rendered.queryByTestId('deselectAllButton')).toBeNull()
    expect(rendered.queryByTestId('nextButton')).toBeNull()
    rendered.unmount()
  })

  it('has no Deselect All, more-wallets hint or fade outside the new-account flow', () => {
    const state: FakeState = {
      core: {
        account: {
          currencyConfig: {
            bitcoin: makeFakeCurrencyConfig(btcCurrencyInfo)
          },
          currencyWallets: {},
          watch: () => () => {}
        }
      }
    }

    const rendered = render(
      <FakeProviders initialState={state}>
        <CreateWalletSelectCryptoScene
          {...fakeEdgeAppSceneProps('createWalletSelectCrypto', {
            defaultSelection: [{ pluginId: 'bitcoin', tokenId: null }],
            disableLegacy: true
          })}
        />
      </FakeProviders>
    )

    expect(rendered.queryByTestId('deselectAllButton')).toBeNull()
    expect(rendered.queryByTestId('moreWalletsHint')).toBeNull()
    expect(rendered.UNSAFE_queryByType(GradientFadeOut)).toBeNull()
    rendered.unmount()
  })
})
