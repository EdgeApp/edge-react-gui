import { describe, expect, it, jest } from '@jest/globals'
import { render } from '@testing-library/react-native'
import * as React from 'react'
import { Text } from 'react-native'

import { WalletListModal } from '../../components/modals/WalletListModal'
import type { EdgeAsset } from '../../types/types'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'
import {
  makeTestWallet,
  makeTestWalletListItem
} from '../../util/fake/fakeSearchTestData'
import { upgradeCurrencyCodes } from '../../util/tokenIdTools'

jest.mock('../../components/themed/WalletListCurrencyRow', () => ({
  WalletListCurrencyRow: (props: { wallet: { name: string } }) =>
    mockRow(props.wallet.name)
}))
const mockRow = (name: string): React.ReactElement => (
  <Text testID="row">{name}</Text>
)

describe('WalletListModal', () => {
  it('lists a wallet that was used lately once, before the others', () => {
    const names = ['One', 'Two', 'Three', 'Four', 'Five']
    const wallets = names.map(name => ({
      ...makeTestWallet(btcCurrencyInfo, name),
      id: name
    }))
    const rendered = render(
      <FakeProviders
        initialState={{
          sortedWalletList: wallets.map(wallet =>
            makeTestWalletListItem(wallet)
          ),
          ui: {
            settings: {
              mostRecentWallets: [{ id: wallets[3].id, tokenId: null }]
            }
          }
        }}
      >
        <WalletListModal
          bridge={fakeAirshipBridge}
          navigation={fakeNavigation}
          headerTitle="Wallet List"
        />
      </FakeProviders>
    )
    expect(
      rendered.getAllByTestId('row').map(row => String(row.props.children))
    ).toEqual(['Four', 'One', 'Two', 'Three', 'Five'])
    rendered.unmount()
  })

  it('should render with loading props', () => {
    const rendered = render(
      <FakeProviders>
        <WalletListModal
          bridge={fakeAirshipBridge}
          navigation={fakeNavigation}
          headerTitle="Wallet List"
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it("Should upgrade currency codes to token ID's", () => {
    const data: Record<string, EdgeAsset[]> = {
      ETH: [{ pluginId: 'ethereum', tokenId: null }],
      BNB: [
        { pluginId: 'binance', tokenId: null },
        { pluginId: 'ethereum', tokenId: '1234abcd' }
      ]
    }
    function lookup(currencyCode: string): EdgeAsset[] {
      return data[currencyCode.toUpperCase()] ?? []
    }

    // Check ambiguous currency codes:
    expect(upgradeCurrencyCodes(lookup, ['ETH', 'BNB'])).toEqual([
      { pluginId: 'ethereum', tokenId: null },
      { pluginId: 'binance', tokenId: null },
      { pluginId: 'ethereum', tokenId: '1234abcd' }
    ])

    // Check scoped currency codes:
    expect(upgradeCurrencyCodes(lookup, ['ETH', 'ETH-BNB'])).toEqual([
      { pluginId: 'ethereum', tokenId: null },
      { pluginId: 'ethereum', tokenId: '1234abcd' }
    ])

    // Check missing currency codes:
    expect(upgradeCurrencyCodes(lookup, ['ETH', 'LOL'])).toEqual([
      { pluginId: 'ethereum', tokenId: null }
    ])
  })
})
