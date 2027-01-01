import { describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import * as React from 'react'

import type * as LocalSettings from '../../actions/LocalSettingsActions'
import { NotificationView } from '../../components/notification/NotificationView'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'

/** `ip2FaReminder` is not one: its card waits for the password's to go. */
const CARDS = [
  'lightAccountReminder',
  'otpReminder',
  'pwReminder',
  'newToken-w1'
]

jest.mock('../../actions/LocalSettingsActions', () => ({
  ...jest.requireActual<typeof LocalSettings>(
    '../../actions/LocalSettingsActions'
  ),
  useAccountSettings: () => mockSettings
}))

const mockSettings = {
  notifState: Object.fromEntries(
    CARDS.map(id => [id, { isBannerHidden: false }])
  )
}

describe('NotificationView', () => {
  // The phone tests tell by these ids what the cards lie over:
  it('gives every card an id that starts with "notif"', () => {
    const initialState: FakeState = {
      core: {
        account: {
          currencyWallets: {
            w1: { name: 'My Ether', currencyInfo: { currencyCode: 'ETH' } }
          },
          watch: () => () => {}
        },
        enabledDetectedTokens: { w1: ['token'] }
      }
    }
    const rendered = render(
      <FakeProviders initialState={initialState}>
        <NotificationView
          navigation={fakeNavigation}
          hasTabs
          footerHeight={0}
        />
      </FakeProviders>
    )
    // The cards show after a short debounce:
    act(() => {
      jest.advanceTimersByTime(300)
    })
    const ids = rendered.getAllByTestId(/^notif/).map(card => card.props.testID)
    expect(new Set(ids)).toEqual(
      new Set(['notifBackup', 'notifNewToken', 'notifOtp', 'notifPassword'])
    )
    rendered.unmount()
  })
})
