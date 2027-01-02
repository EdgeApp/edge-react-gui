import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import * as React from 'react'

import { WalletListScene } from '../../components/scenes/WalletListScene'
import { Airship } from '../../components/services/AirshipInstance'
import { WalletListHeader } from '../../components/themed/WalletListHeader'
import { WalletListSortable } from '../../components/themed/WalletListSortable'
import { lstrings } from '../../locales/strings'
import { passTime } from '../../util/fake/fakeFades'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeWalletsTabSceneProps } from '../../util/fake/fakeSceneProps'

// The tab bar draws the footer in the app, and nothing here looks at it:
jest.mock('../../components/common/SceneWrapper', () => ({
  SceneWrapper: ({ children }: any) =>
    children({ insetStyle: {}, undoInsetStyle: {} })
}))
jest.mock('../../components/progress-indicators/AccountSyncBar', () => ({
  AccountSyncBar: () => null
}))
jest.mock('../../components/themed/WalletListSortable', () => ({
  WalletListSortable: () => null
}))

const account: any = {
  activeWalletIds: [],
  allKeys: [],
  currencyConfig: {},
  currencyWalletErrors: {},
  currencyWallets: {},
  watch: () => () => {}
}
const state: FakeState = { core: { account } }

describe('WalletListScene', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('keeps the header in the old list when manual sorting starts', async () => {
    jest.spyOn(Airship, 'show').mockResolvedValue('manual')
    const rendered = render(
      <FakeProviders initialState={state}>
        <WalletListScene
          {...fakeWalletsTabSceneProps('walletList', undefined)}
        />
      </FakeProviders>
    )
    await passTime(600)
    expect(rendered.queryByTestId('sortButton')).not.toBeNull()
    expect(rendered.UNSAFE_queryByType(WalletListSortable)).toBeNull()

    await act(async () => {
      rendered.UNSAFE_getByType(WalletListHeader).props.openSortModal()
    })
    await passTime(100)
    // Both lists show while they cross, and the old one still has its header:
    expect(rendered.UNSAFE_queryByType(WalletListSortable)).not.toBeNull()
    expect(rendered.queryByTestId('sortButton')).not.toBeNull()
    expect(rendered.queryByTestId('shareButton')).not.toBeNull()

    await passTime(1000)
    expect(rendered.queryByTestId('sortButton')).toBeNull()
    rendered.unmount()
  })

  it('offers a restore only for currency wallets', () => {
    for (const { type, count } of [
      { type: 'secrets-vault', count: 0 },
      { type: 'wallet:bitcoin', count: 1 }
    ]) {
      const allKeys = [{ id: 'one', type, archived: false, deleted: true }]
      const rendered = render(
        <FakeProviders
          initialState={{ core: { account: { ...account, allKeys } } }}
        >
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
