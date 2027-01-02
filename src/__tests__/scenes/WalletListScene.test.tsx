import { describe, expect, it, jest } from '@jest/globals'
import { render } from '@testing-library/react-native'
import * as React from 'react'

import { WalletListScene } from '../../components/scenes/WalletListScene'
import { lstrings } from '../../locales/strings'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeWalletsTabSceneProps } from '../../util/fake/fakeSceneProps'

/** The list itself has its own tests. This draws only what ends it. */
jest.mock('../../components/themed/WalletListSwipeable', () => ({
  WalletListSwipeable: (props: { footer: React.ReactElement }) => props.footer
}))

describe('WalletListScene', () => {
  it('offers a restore only for currency wallets', () => {
    for (const { type, count } of [
      { type: 'secrets-vault', count: 0 },
      { type: 'wallet:bitcoin', count: 1 }
    ]) {
      const state: FakeState = {
        core: {
          account: {
            activeWalletIds: [],
            allKeys: [{ id: 'one', type, archived: false, deleted: true }],
            currencyConfig: {},
            currencyWallets: {},
            watch: () => () => {}
          }
        }
      }
      const rendered = render(
        <FakeProviders initialState={state}>
          <WalletListScene
            {...fakeWalletsTabSceneProps('walletList', undefined)}
          />
        </FakeProviders>
      )
      expect(
        rendered.queryAllByText(lstrings.restore_wallets_modal_title)
      ).toHaveLength(count)
      rendered.unmount()
    }
  })
})
