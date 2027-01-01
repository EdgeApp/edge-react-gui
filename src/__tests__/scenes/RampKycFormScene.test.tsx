import { describe, expect, it, jest } from '@jest/globals'
import DateTimePicker from '@react-native-community/datetimepicker'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import * as React from 'react'
import { AirshipModal } from 'react-native-airship'

import {
  type RampKycFormParams,
  RampKycFormScene
} from '../../components/scenes/RampKycFormScene'
import { Airship } from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeBuyTabSceneProps } from '../../util/fake/fakeSceneProps'

const openForm = (initialDateOfBirth?: string): void => {
  const params: RampKycFormParams = {
    headerTitle: 'Made-up form',
    initialDateOfBirth,
    onSubmit: async () => {},
    onCancel: () => {}
  }
  render(
    <FakeProviders>
      <Airship>
        <RampKycFormScene {...fakeBuyTabSceneProps('kycForm', params)} />
      </Airship>
    </FakeProviders>
  )
}

const birthDate = (): string =>
  screen.UNSAFE_getAllByProps({
    label: lstrings.form_field_title_date_of_birth
  })[0].props.value

const openDialog = async (): Promise<void> => {
  const [icon] = screen.UNSAFE_getAllByProps({ name: 'calendar-outline' })
  await act(async () => {
    fireEvent.press(icon)
  })
}
const turnTo = async (date: Date): Promise<void> => {
  await act(async () => {
    screen
      .UNSAFE_getByType(DateTimePicker)
      .props.onChange({ type: 'set' }, date)
  })
}

describe('RampKycFormScene', () => {
  it.each([
    ['an empty', undefined, ''],
    ['an entered', '2001-02-03', '2001-02-03']
  ])(
    'keeps %s birth date when its dialog is cancelled',
    async (_what, initial, expected) => {
      openForm(initial)
      await openDialog()
      await turnTo(new Date(1999, 4, 6))
      await act(async () => {
        screen.UNSAFE_getByType(AirshipModal).props.onCancel()
        await jest.advanceTimersByTimeAsync(1000)
      })
      expect(screen.UNSAFE_queryByType(DateTimePicker)).toBeNull()
      expect(birthDate()).toBe(expected)
    }
  )

  it('takes a chosen birth date', async () => {
    openForm('2001-02-03')
    await openDialog()
    expect(screen.UNSAFE_getByType(DateTimePicker).props.value).toEqual(
      new Date(2001, 1, 3)
    )
    await turnTo(new Date(1999, 4, 6))
    await act(async () => {
      fireEvent.press(screen.getByText(lstrings.string_done_cap))
      await jest.advanceTimersByTimeAsync(1000)
    })
    expect(screen.UNSAFE_queryByType(DateTimePicker)).toBeNull()
    expect(birthDate()).toBe('1999-05-06')
  })
})
