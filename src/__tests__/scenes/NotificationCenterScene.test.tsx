import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import { makeMemoryDisklet } from 'disklet'
import type { EdgeAccount } from 'edge-core-js'
import * as React from 'react'

import {
  getLocalAccountSettings,
  resetLocalAccountSettingsCache,
  writeAccountNotifInfo
} from '../../actions/LocalSettingsActions'
import { linkReferralWithCurrencies } from '../../actions/WalletListActions'
import { NotificationCenterScene } from '../../components/scenes/NotificationCenterScene'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

// An import cycle runs this factory more than once, so every copy has to
// report to the same function:
const mockShowError = jest.fn()
jest.mock('../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>('../../components/services/AirshipInstance'),
  showError: (error: unknown) => {
    mockShowError(error)
  }
}))
jest.mock('../../actions/WalletListActions', () => ({
  ...jest.requireActual<object>('../../actions/WalletListActions'),
  linkReferralWithCurrencies: jest.fn()
}))
const mockFollowLink = linkReferralWithCurrencies as jest.MockedFunction<
  typeof linkReferralWithCurrencies
>

const CARD_KEY = 'promoCard-survey'

describe('NotificationCenterScene promo card', () => {
  /** Taps the card, and returns true if that retired it. */
  const tapCard = async (follow: () => Promise<boolean>): Promise<boolean> => {
    mockFollowLink.mockReturnValue(follow)
    const fakeAccount: Partial<EdgeAccount> = {
      currencyWallets: {},
      localDisklet: makeMemoryDisklet(),
      rootLoginId: 'bob',
      watch: () => () => {}
    }
    const account = fakeAccount as EdgeAccount
    await writeAccountNotifInfo(account, CARD_KEY, {
      params: {
        promoCard: {
          messageId: 'survey',
          title: 'Take our survey',
          body: 'Two minutes',
          ctaUrl: 'https://1zvfhgkjjfy.typeform.com/to/LehMeyre'
        }
      }
    })

    const initialState: FakeState = { core: { account } }
    const rendered = render(
      <FakeProviders initialState={initialState}>
        <NotificationCenterScene
          {...fakeEdgeAppSceneProps('notificationCenter', undefined)}
        />
      </FakeProviders>
    )
    await act(async () => {
      fireEvent.press(rendered.getByText('Take our survey'))
    })
    expect(mockFollowLink).toHaveBeenCalledTimes(1)
    rendered.unmount()

    const { notifState } = await getLocalAccountSettings(account)
    return notifState[CARD_KEY].isCompleted
  }

  beforeEach(() => {
    resetLocalAccountSettingsCache()
    jest.clearAllMocks()
  })

  it('retires a card whose link opened', async () => {
    expect(await tapCard(async () => true)).toBe(true)
    expect(mockShowError).not.toHaveBeenCalled()
  })

  it('keeps a card whose link the user backed out of', async () => {
    expect(await tapCard(async () => false)).toBe(false)
    expect(mockShowError).not.toHaveBeenCalled()
  })

  it('shows the error and keeps a card whose link failed to open', async () => {
    const error = new Error('No browser')
    const isRetired = await tapCard(async () => {
      throw error
    })
    expect(isRetired).toBe(false)
    expect(mockShowError).toHaveBeenCalledWith(error)
  })
})
