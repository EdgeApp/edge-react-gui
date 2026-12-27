import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import * as React from 'react'

import { busyWait } from '../../testing/busyWait'
import { SLOW_RENDER_MS } from '../../testing/fixtures/TextInputsFixture'
import TextInputsMeasureFixture from '../../testing/fixtures/TextInputsMeasureFixture'

jest.mock('../../testing/busyWait', () => ({ busyWait: jest.fn() }))
const slowWork = jest.mocked(busyWait)

const FORM_FIELDS = [
  'simple',
  'filled',
  'number',
  'simpleMounted',
  'filledMounted'
]
const CHOICES = [
  ['simple', 'filled'],
  FORM_FIELDS,
  FORM_FIELDS,
  ['simple', 'filled']
]

const textOf = (id: string): unknown => screen.getByTestId(id).props.children
const native = (id: string): string => {
  const { defaultValue, value } = screen.getByTestId(`${id}.textInput`).props
  return value ?? defaultValue
}
const press = (id: string): void => {
  fireEvent.press(screen.getByTestId(id))
}
const type = (id: string, text: string): void => {
  const input = screen.getByTestId(`${id}.textInput`)
  act(() => {
    input.props.onChange?.({ nativeEvent: { eventCount: 1, text } })
    input.props.onChangeText(text)
  })
}
/** Taps on to a field, from the first one of the first setup. */
const choose = (setup: number, field: string): string => {
  for (let i = 1; i < setup; ++i) press('measure.setup')
  const at = CHOICES[setup - 1].indexOf(field)
  for (let i = 0; i < at; ++i) press('measure.field')
  return `s${setup}.${field}`
}

beforeEach(() => {
  slowWork.mockClear()
})

describe('TextInputsMeasureFixture', () => {
  it('shows one field at a time, and goes round them all', () => {
    render(<TextInputsMeasureFixture />)
    CHOICES.forEach((fields, index) => {
      for (const field of fields) {
        const id = `s${index + 1}.${field}`
        const text = field.endsWith('Mounted') ? '500' : ''
        expect(screen.getAllByTestId(/\.held$/)).toHaveLength(1)
        expect(textOf(`${id}.held`)).toBe(`[${text}]`)
        expect(native(id)).toBe(text)

        type(id, '12')
        expect(textOf(`${id}.held`)).toBe('[12]')
        expect(native(id)).toBe('12')
        press(`${id}.set`)
        expect(native(id)).toBe(field === 'number' ? '1,234.5' : 'from the app')
        press(`${id}.empty`)
        expect(native(id)).toBe('')
        press('measure.field')
      }
      press('measure.setup')
    })
    // Round again, on a new field:
    expect(textOf('s1.simple.held')).toBe('[]')
  })

  it('says what the switches and the focus are, and what is slow', () => {
    render(<TextInputsMeasureFixture />)
    const id = choose(3, 'filled')
    expect(textOf(`${id}.look`)).toBe('enabled plain blurred')
    fireEvent.press(screen.getByText('Disable the app fields'))
    fireEvent.press(screen.getByText('Show the spinner'))
    fireEvent(screen.getByTestId(`${id}.textInput`), 'focus')
    expect(textOf(`${id}.look`)).toBe('disabled spinner focused')

    expect(textOf('measure.slow')).toBe('0')
    fireEvent.press(screen.getByText('Slow screen'))
    expect(textOf('measure.slow')).toBe(String(SLOW_RENDER_MS))
    slowWork.mockClear()
    type(id, 'ab')
    expect(slowWork).toHaveBeenCalledTimes(1)
  })

  it.each([2, 3])('formats and rejects numbers in setup %d', setup => {
    render(<TextInputsMeasureFixture />)
    const id = choose(setup, 'number')
    type(id, '1923,456')
    expect(native(id)).toBe('1,923,456')
    type(id, '19823,456')
    expect(native(id)).toBe('19,823,456')
    type(id, '1.23')
    type(id, '1.2.3')
    expect(native(id)).toBe('1.23')
    expect(textOf(`${id}.held`)).toBe('[1.23]')
    // The digit after it, where the separator was typed:
    type(id, '1.293')
    expect(native(id)).toBe('1.29')
  })
})
