import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render, screen } from '@testing-library/react-native'
import * as React from 'react'
import { ActivityIndicator } from 'react-native'

import { busyWait } from '../../testing/busyWait'
import TextInputsFixture, {
  SLOW_RENDER_MS
} from '../../testing/fixtures/TextInputsFixture'

jest.mock('../../testing/busyWait', () => ({ busyWait: jest.fn() }))
const slowWork = jest.mocked(busyWait)

const IDS = [
  'appSimple',
  'appFilled',
  'appFilledNumber',
  'appFilledShort',
  'appFilledPassword',
  'appSimpleMounted',
  'appFilledMounted',
  'loginSimple',
  'loginFilled'
]

const held = (id: string): unknown =>
  screen.getByTestId(`${id}.held`).props.children
const type = (id: string, text: string): void => {
  fireEvent.changeText(screen.getByTestId(`${id}.textInput`), text)
}
const spinners = (): number =>
  screen.UNSAFE_queryAllByType(ActivityIndicator).length

beforeEach(() => {
  slowWork.mockClear()
})

describe('TextInputsFixture', () => {
  it('shows every section, the mounted ones with their text', () => {
    render(<TextInputsFixture />)
    for (const id of IDS) {
      const text = id.endsWith('Mounted') ? '500' : ''
      expect(held(id)).toBe(`[${text}]`)
      const { defaultValue, value } = screen.getByTestId(
        `${id}.textInput`
      ).props
      expect(value ?? defaultValue).toBe(text)
    }
  })

  it.each(IDS)('keeps the text of %s typed, set and emptied', id => {
    render(<TextInputsFixture />)
    type(id, '12')
    expect(held(id)).toBe('[12]')
    fireEvent.press(screen.getByTestId(`${id}.set`))
    expect(held(id)).toMatch(/^\[.{3,}\]$/)
    fireEvent.press(screen.getByTestId(`${id}.empty`))
    expect(held(id)).toBe('[]')
    // No other section changed:
    for (const other of IDS.filter(other => other !== id))
      expect(held(other)).toBe(other.endsWith('Mounted') ? '[500]' : '[]')
  })

  it('hands the fields a text one commit after the slow screen has it', () => {
    const commits: unknown[] = []
    let typing = false
    render(
      <React.Profiler
        id="fixture"
        onRender={() => {
          if (typing) commits.push(held('appSimple'))
        }}
      >
        <TextInputsFixture />
      </React.Profiler>
    )
    typing = true
    type('appSimple', 'a')
    expect(commits).toEqual(['[]', '[a]'])
  })

  it('works slowly only with the slow screen on, once for each change', () => {
    render(<TextInputsFixture />)
    type('appSimple', 'a')
    expect(slowWork).not.toHaveBeenCalled()

    fireEvent.press(screen.getByText('Slow screen'))
    slowWork.mockClear()
    type('appSimple', 'ab')
    // Showing the fields does not render the slow screen again:
    expect(slowWork.mock.calls).toEqual([[SLOW_RENDER_MS]])

    fireEvent.press(screen.getByText('Slow screen'))
    slowWork.mockClear()
    type('appSimple', 'abc')
    expect(slowWork).not.toHaveBeenCalled()
    expect(held('appSimple')).toBe('[abc]')
  })

  it("disables the app's fields", () => {
    render(<TextInputsFixture />)
    const disabled = (): string[] =>
      IDS.filter(
        id =>
          screen.getByTestId(`${id}.textInput`).props.accessibilityState
            .disabled === true
      )
    expect(disabled()).toEqual([])
    fireEvent.press(screen.getByText('Disable the app fields'))
    expect(disabled()).toEqual(IDS.filter(id => id.startsWith('app')))
    fireEvent.press(screen.getByText('Disable the app fields'))
    expect(disabled()).toEqual([])
  })

  it('shows the spinner in the two form fields that have one', () => {
    render(<TextInputsFixture />)
    const before = spinners()
    fireEvent.press(screen.getByText('Show the spinner'))
    expect(spinners()).toBe(before + 2)
    fireEvent.press(screen.getByText('Show the spinner'))
    expect(spinners()).toBe(before)
  })

  it('says when the short field is nearly full, and full', () => {
    render(<TextInputsFixture />)
    const before = spinners()
    type('appFilledShort', '12345678')
    expect(screen.queryByText('Room for one more')).toBeNull()
    type('appFilledShort', '123456789')
    expect(screen.getByText('Room for one more')).toBeTruthy()
    expect(spinners()).toBe(before)
    type('appFilledShort', '1234567890')
    expect(screen.queryByText('Room for one more')).toBeNull()
    expect(screen.getByText('The field is full')).toBeTruthy()
    expect(spinners()).toBe(before + 1)
  })
})

describe('busyWait', () => {
  it('returns once the time has passed, and not before', () => {
    const { busyWait: realBusyWait } = jest.requireActual<{
      busyWait: typeof busyWait
    }>('../../testing/busyWait')
    let now = 1000
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => (now += 50))
    try {
      realBusyWait(SLOW_RENDER_MS)
      expect(now).toBeGreaterThanOrEqual(1000 + SLOW_RENDER_MS)
      expect(now).toBeLessThan(1000 + 2 * SLOW_RENDER_MS)
    } finally {
      clock.mockRestore()
    }
  })
})
