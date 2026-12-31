import { describe, expect, it, jest } from '@jest/globals'
import DateTimePicker from '@react-native-community/datetimepicker'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import * as React from 'react'
import { AirshipModal } from 'react-native-airship'

import {
  DateModalAndroid,
  DateModalIos
} from '../../components/modals/DateModal'
import { getTheme } from '../../components/services/ThemeContext'
import { lstrings } from '../../locales/strings'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'

const OPENED_AT = new Date(2001, 1, 3)
const CHOSEN = new Date(1999, 4, 6)

/** Sends what the native picker sends. */
const pick = (type: string, date?: Date): void => {
  act(() => {
    screen.UNSAFE_getByType(DateTimePicker).props.onChange({ type }, date)
  })
}

describe('DateModalIos', () => {
  it('should render with loading props', () => {
    const rendered = render(
      <FakeProviders>
        <DateModalIos
          bridge={fakeAirshipBridge}
          // Chancellor on brink of second bailout for banks:
          initialValue={new Date('2009-01-03T18:15:05.000Z')}
          theme={getTheme()}
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  const open = (): jest.Mock => {
    const resolve = jest.fn()
    render(
      <FakeProviders>
        <DateModalIos
          bridge={{ ...fakeAirshipBridge, resolve }}
          initialValue={OPENED_AT}
          theme={getTheme()}
        />
      </FakeProviders>
    )
    return resolve
  }
  const pressDone = (): void => {
    fireEvent.press(screen.getByText(lstrings.string_done_cap))
  }

  it('gives the date it opened at on Done', () => {
    const resolve = open()
    pressDone()
    expect(resolve.mock.calls).toEqual([[OPENED_AT]])
  })

  it('gives the chosen date on Done', () => {
    const resolve = open()
    pick('set', CHOSEN)
    expect(resolve).not.toHaveBeenCalled()
    pressDone()
    expect(resolve.mock.calls).toEqual([[CHOSEN]])
  })

  it('gives no date on a tap outside, even after the wheel turned', () => {
    const resolve = open()
    pick('set', CHOSEN)
    act(() => {
      screen.UNSAFE_getByType(AirshipModal).props.onCancel()
    })
    expect(resolve.mock.calls).toEqual([[undefined]])
  })

  it('ignores a picker event without a date', () => {
    const resolve = open()
    pick('set', CHOSEN)
    pick('set')
    pressDone()
    expect(resolve.mock.calls).toEqual([[CHOSEN]])
  })
})

describe('DateModalAndroid', () => {
  it.each([
    ['the date on set', 'set', CHOSEN, CHOSEN],
    // The picker sends the date it opened with when it is dismissed:
    ['no date on dismissed', 'dismissed', OPENED_AT, undefined]
  ])('gives %s, and closes', (_what, type, sent, expected) => {
    const resolve = jest.fn()
    const remove = jest.fn()
    render(
      <DateModalAndroid
        bridge={{ ...fakeAirshipBridge, resolve, remove }}
        initialValue={OPENED_AT}
      />
    )
    expect(screen.UNSAFE_getByType(DateTimePicker).props.value).toBe(OPENED_AT)
    pick(type, sent)
    expect(resolve.mock.calls).toEqual([[expected]])
    expect(remove).toHaveBeenCalledTimes(1)
  })
})
