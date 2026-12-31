import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import DateTimePicker from '@react-native-community/datetimepicker'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import { type Disklet, makeMemoryDisklet } from 'disklet'
import * as React from 'react'
import { AirshipModal } from 'react-native-airship'

import {
  LOCAL_SETTINGS_FILENAME,
  resetLocalAccountSettingsCache
} from '../../actions/LocalSettingsActions'
import { ReviewTriggerTestScene } from '../../components/scenes/ReviewTriggerTestScene'
import { Airship } from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { asLocalAccountSettings } from '../../types/types'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeSceneProps } from '../../util/fake/fakeSceneProps'

const CHOSEN = new Date('1999-05-06T12:00:00.000Z')
const TRACK = 'Track App Usage After Upgrade'
const SET_NEXT = 'Set Next Trigger Date'

let localDisklet: Disklet
const readTrigger = async (): Promise<unknown> =>
  asLocalAccountSettings(
    JSON.parse(await localDisklet.getText(LOCAL_SETTINGS_FILENAME))
  ).reviewTrigger

const openScene = async (): Promise<void> => {
  const initialState: FakeState = { core: { account: { localDisklet } } }
  render(
    <FakeProviders initialState={initialState}>
      <Airship>
        <ReviewTriggerTestScene
          {...fakeSceneProps('reviewTriggerTest', undefined)}
        />
      </Airship>
    </FakeProviders>
  )
  await finish()
}
const openDialog = async (button: string): Promise<void> => {
  await act(async () => {
    fireEvent.press(screen.getByText(button))
  })
}
const turnWheel = async (): Promise<void> => {
  await act(async () => {
    screen
      .UNSAFE_getByType(DateTimePicker)
      .props.onChange({ type: 'set' }, CHOSEN)
  })
}
const finish = async (): Promise<void> => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1000)
  })
}

describe('ReviewTriggerTestScene', () => {
  beforeEach(async () => {
    resetLocalAccountSettingsCache()
    localDisklet = makeMemoryDisklet()
    await localDisklet.setText(
      LOCAL_SETTINGS_FILENAME,
      JSON.stringify({
        reviewTrigger: {
          swapCount: 0,
          depositAmountUsd: 0,
          transactionCount: 0,
          fiatPurchaseCount: 0,
          accountUpgraded: true,
          daysSinceUpgrade: []
        }
      })
    )
  })

  it.each([TRACK, SET_NEXT])(
    'records nothing when the dialog of "%s" is cancelled',
    async button => {
      const before = await readTrigger()
      await openScene()
      await openDialog(button)
      await turnWheel()
      await act(async () => {
        screen.UNSAFE_getByType(AirshipModal).props.onCancel()
      })
      await finish()
      expect(await readTrigger()).toEqual(before)
    }
  )

  it.each([
    [TRACK, { daysSinceUpgrade: ['1999-05-06'] }],
    [SET_NEXT, { nextTriggerDate: CHOSEN }]
  ])('records the date chosen for "%s"', async (button, expected) => {
    await openScene()
    await openDialog(button)
    await turnWheel()
    await act(async () => {
      fireEvent.press(screen.getByText(lstrings.string_done_cap))
    })
    await finish()
    expect(await readTrigger()).toMatchObject(expected)
  })
})
