import { describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'

import { writeAccountNotifInfo } from '../../actions/LocalSettingsActions'
import { NotificationCenterScene } from '../../components/scenes/NotificationCenterScene'
import { showError } from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { asLocalAccountSettings } from '../../types/types'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

const mockSettings = asLocalAccountSettings({
  notifState: {
    'promoCard-1': {
      dateReceived: '2026-01-01T00:00:00.000Z',
      params: {
        promoCard: {
          messageId: '1',
          title: 'Promo title',
          body: 'Promo body',
          ctaUrl: 'https://example.com/?to=%BTG%'
        }
      }
    }
  }
})

jest.mock('../../actions/LocalSettingsActions', () => ({
  ...jest.requireActual<object>('../../actions/LocalSettingsActions'),
  useAccountSettings: () => mockSettings,
  writeAccountNotifInfo: jest.fn(async () => {})
}))
jest.mock('../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>('../../components/services/AirshipInstance'),
  showError: jest.fn()
}))

describe('NotificationCenterScene', () => {
  it('shows why a promo link did not open', async () => {
    const initialState: FakeState = {
      ...fakeRootState,
      core: {
        account: {
          currencyConfig: {
            bitcoingold: makeFakeCurrencyConfig({
              pluginId: 'bitcoingold',
              currencyCode: 'BTG'
            })
          },
          currencyWallets: {},
          watch: () => () => {}
        }
      }
    }
    const rendered = render(
      <FakeProviders initialState={initialState}>
        <NotificationCenterScene
          {...fakeEdgeAppSceneProps('notificationCenter', undefined)}
        />
      </FakeProviders>
    )

    await act(async () => {
      fireEvent.press(rendered.getByText('Promo title'))
    })
    expect(showError).toHaveBeenCalledWith(
      new Error(lstrings.wallet_list_referral_link_currency_invalid)
    )
    expect(writeAccountNotifInfo).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })
})
