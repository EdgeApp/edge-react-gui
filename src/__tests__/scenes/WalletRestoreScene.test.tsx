import { describe, expect, it } from '@jest/globals'
import { render } from '@testing-library/react-native'
import * as React from 'react'

import { WalletRestoreCard } from '../../components/cards/WalletRestoreCard'
import { WalletRestoreScene } from '../../components/scenes/WalletRestoreScene'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

describe('WalletRestoreScene', () => {
  it('offers archived and deleted currency wallets, oldest first', () => {
    const makeInfo = (id: string, extra: object): object => ({
      id,
      type: btcCurrencyInfo.walletType,
      archived: false,
      deleted: false,
      created: new Date('2026-05-01'),
      ...extra
    })
    const state: FakeState = {
      core: {
        account: {
          allKeys: [
            makeInfo('active', {}),
            makeInfo('archived', {
              archived: true,
              created: new Date('2026-05-02')
            }),
            makeInfo('vault', { archived: true, type: 'secrets-vault' }),
            makeInfo('deleted', { deleted: true })
          ],
          currencyConfig: {
            [btcCurrencyInfo.pluginId]: makeFakeCurrencyConfig(btcCurrencyInfo)
          },
          watch: () => () => {}
        }
      }
    }
    const rendered = render(
      <FakeProviders initialState={state}>
        <WalletRestoreScene
          {...fakeEdgeAppSceneProps('walletRestore', undefined)}
        />
      </FakeProviders>
    )
    expect(
      rendered
        .UNSAFE_getAllByType(WalletRestoreCard)
        .map(({ props }) => props.walletInfo.id)
    ).toEqual(['deleted', 'archived'])
    rendered.unmount()
  })
})
