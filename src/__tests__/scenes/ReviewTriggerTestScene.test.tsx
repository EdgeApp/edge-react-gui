import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import { type Disklet, makeMemoryDisklet } from 'disklet'
import type { EdgeAccount } from 'edge-core-js'
import * as React from 'react'
import { StyleSheet } from 'react-native'
import { requestReview } from 'react-native-store-review'

import {
  LOCAL_SETTINGS_FILENAME,
  resetLocalAccountSettingsCache
} from '../../actions/LocalSettingsActions'
import { ReviewTriggerTestScene } from '../../components/scenes/ReviewTriggerTestScene'
import {
  Airship,
  showError,
  showToast
} from '../../components/services/AirshipInstance'
import {
  asLocalAccountSettings,
  type ReviewTriggerData
} from '../../types/types'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import { flushPromises } from '../../util/fake/flushPromises'

jest.mock('react-native-store-review', () => ({ requestReview: jest.fn() }))
jest.mock('react-native-in-app-review', () => ({
  isAvailable: jest.fn(() => false)
}))
jest.mock('../../components/services/AirshipInstance', () => ({
  Airship: { show: jest.fn() },
  showError: jest.fn(),
  showToast: jest.fn()
}))

describe('ReviewTriggerTestScene', () => {
  let account: EdgeAccount
  let disklet: Disklet
  let rendered: ReturnType<typeof render>

  const press = async (label: string): Promise<void> => {
    await act(async () => {
      fireEvent.press(rendered.getByText(label))
      await flushPromises()
    })
  }

  const readTrigger = async (): Promise<ReviewTriggerData | undefined> =>
    asLocalAccountSettings(
      JSON.parse(await disklet.getText(LOCAL_SETTINGS_FILENAME))
    ).reviewTrigger

  beforeEach(async () => {
    disklet = makeMemoryDisklet()
    const fakeAccount = {
      username: 'some user',
      currencyConfig: {},
      disklet,
      localDisklet: disklet,
      watch: () => () => {}
    }
    account = fakeAccount as unknown as EdgeAccount
    const state: FakeState = { core: { account: fakeAccount } }
    rendered = render(
      <FakeProviders initialState={state}>
        <ReviewTriggerTestScene
          {...fakeEdgeAppSceneProps('reviewTriggerTest', undefined)}
        />
      </FakeProviders>
    )
    await act(async () => {
      await flushPromises()
    })
  })

  afterEach(() => {
    rendered.unmount()
    resetLocalAccountSettingsCache(account)
    jest.restoreAllMocks()
    jest.mocked(showError).mockClear()
    jest.mocked(showToast).mockClear()
  })

  it('saves and shows each counter', async () => {
    expect(rendered.getByText('No review trigger data')).toBeTruthy()

    fireEvent.changeText(
      rendered.getByPlaceholderText('Enter deposit amount (USD)'),
      '25'
    )
    await press('Update')
    await press('Increment Transaction Count')
    await press('Increment Fiat Purchase Count')
    await press('Mark Account Upgraded')

    expect(await readTrigger()).toMatchObject({
      accountUpgraded: true,
      depositAmountUsd: 25,
      fiatPurchaseCount: 1,
      transactionCount: 1
    })
    expect(rendered.getByText(/Deposit Amount: \$25\.00/)).toBeTruthy()
    expect(rendered.getByText('Account Upgraded: Yes')).toBeTruthy()
  })

  it('leaves the deposit field tappable beside its button', () => {
    let button = rendered.getByText('Update').parent
    while (button != null && button.props.hitSlop == null) {
      button = button.parent
    }
    // A wider tap area would cover the text field in the same row:
    const gap = StyleSheet.flatten(
      rendered.getByPlaceholderText('Enter deposit amount (USD)').props.style
    ).marginRight
    expect(gap).toBeGreaterThan(0)
    expect(button?.props.hitSlop).toBeLessThanOrEqual(gap)
  })

  it('refuses a deposit that is not a number', async () => {
    fireEvent.changeText(
      rendered.getByPlaceholderText('Enter deposit amount (USD)'),
      'abc'
    )
    await press('Update')
    expect(showToast).toHaveBeenCalledWith('Please enter a valid number')
    expect(await disklet.list()).toEqual({})
  })

  it('keeps the counters when it sets the next date', async () => {
    const date = new Date('2030-01-02T00:00:00.000Z')
    jest.spyOn(Airship, 'show').mockResolvedValue(date)

    await press('Set Next Trigger Date')
    expect(showToast).toHaveBeenCalledWith('No review trigger data found')

    await press('Increment Transaction Count')
    await press('Set Next Trigger Date')
    expect(await readTrigger()).toMatchObject({
      nextTriggerDate: date,
      transactionCount: 1
    })
    expect(
      rendered.getByText('Next Trigger Date: 2030-01-02T00:00:00.000Z')
    ).toBeTruthy()
  })

  it('records a day of use after an upgrade', async () => {
    jest
      .spyOn(Airship, 'show')
      .mockResolvedValue(new Date('2023-01-01T00:00:00Z'))
    await press('Mark Account Upgraded')
    await press('Track App Usage After Upgrade')
    expect((await readTrigger())?.daysSinceUpgrade).toEqual(['2023-01-01'])
  })

  it('resets the counters', async () => {
    await press('Reset All Data')
    expect(showToast).toHaveBeenCalledWith('No review trigger data to reset')

    await press('Increment Transaction Count')
    await press('Reset All Data')
    expect((await readTrigger())?.transactionCount).toBe(0)
  })

  it('requests a review', async () => {
    await press('Request Review')
    expect(requestReview).toHaveBeenCalledTimes(1)
  })

  it('shows a failed save instead of a success message', async () => {
    jest.spyOn(disklet, 'setText').mockRejectedValue(new Error('disk full'))
    await press('Increment Transaction Count')
    expect(showError).toHaveBeenCalledWith(new Error('disk full'))
    expect(showToast).not.toHaveBeenCalled()
  })

  it('shows that the counters to reset could not be read', async () => {
    resetLocalAccountSettingsCache(account)
    await disklet.setText(LOCAL_SETTINGS_FILENAME, '{ damaged')
    await press('Reset All Data')
    expect(showError).toHaveBeenCalledTimes(1)
    expect(showToast).not.toHaveBeenCalled()
  })

  it('shows why an action failed', async () => {
    await press('Increment Transaction Count')
    jest.spyOn(Airship, 'show').mockRejectedValue(new Error('closed'))
    await press('Track App Usage After Upgrade')
    expect(showError).toHaveBeenCalledTimes(1)
    expect(showError).toHaveBeenCalledWith(new Error('closed'))
  })
})
