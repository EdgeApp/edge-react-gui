import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render, screen } from '@testing-library/react-native'
import * as React from 'react'
import { ActivityIndicator, Switch } from 'react-native'

import {
  MOUNTED_TEXT,
  PLACEHOLDERS,
  SET_NUMBER,
  SET_TEXT,
  SHORT_LENGTH,
  SHORT_MESSAGE,
  TEXT_INPUT_SECTIONS,
  TEXT_INPUT_SWITCHES,
  TEXT_INPUTS_FIXTURE
} from '../../../e2e/core/textInputs'
import { busyWait } from '../../testing/busyWait'
import { componentFixtures } from '../../testing/fixtures'
import TextInputsFixture, {
  SLOW_RENDER_MS
} from '../../testing/fixtures/TextInputsFixture'

jest.mock('../../testing/busyWait', () => ({ busyWait: jest.fn() }))
const slowWork = jest.mocked(busyWait)

const IDS = TEXT_INPUT_SECTIONS.map(({ id }) => id)
const { slow, disable, spinner } = TEXT_INPUT_SWITCHES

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
  it('has what the end-to-end tests know of it, in their order', () => {
    expect(Object.keys(componentFixtures)).toContain(TEXT_INPUTS_FIXTURE)
    render(<TextInputsFixture />)
    const json = JSON.stringify(screen.toJSON())
    const texts = TEXT_INPUT_SECTIONS.flatMap(({ id, title }) => [
      `"${title}"`,
      `"${id}.held"`,
      `"${id}.textInput"`,
      `"${id}.set"`,
      `"${id}.empty"`
    ])
    const places = texts.map(text => json.indexOf(text))
    expect(places).not.toContain(-1)
    expect(places).toEqual([...places].sort((a, b) => a - b))
    // No section or switch the tests do not know:
    expect(screen.getAllByTestId(/\.held$/)).toHaveLength(IDS.length)
    const switches = screen.UNSAFE_getAllByType(Switch)
    expect(switches.map(({ props }) => props.testID)).toEqual(
      Object.values(TEXT_INPUT_SWITCHES).map(({ id }) => id)
    )
    for (const text of PLACEHOLDERS) expect(json).toContain(`"${text}"`)
    // A checkpoint takes the word for a failure:
    expect(json).not.toContain('Error')
  })

  it.each(Object.values(TEXT_INPUT_SWITCHES))(
    'turns the switch $id by its label',
    ({ id, label }) => {
      render(<TextInputsFixture />)
      expect(screen.getByTestId(id).props.value).toBe(false)
      fireEvent.press(screen.getByText(label))
      expect(screen.getByTestId(id).props.value).toBe(true)
    }
  )

  it('shows every section, the mounted ones with their text', () => {
    render(<TextInputsFixture />)
    for (const id of IDS) {
      const text = id.endsWith('Mounted') ? MOUNTED_TEXT : ''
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
    const set =
      id === 'appFilledNumber'
        ? SET_NUMBER
        : id === 'appFilledShort'
        ? 'short'
        : SET_TEXT
    expect(held(id)).toBe(`[${set}]`)
    fireEvent.press(screen.getByTestId(`${id}.empty`))
    expect(held(id)).toBe('[]')
    // No other section changed:
    for (const other of IDS.filter(other => other !== id))
      expect(held(other)).toBe(
        other.endsWith('Mounted') ? `[${MOUNTED_TEXT}]` : '[]'
      )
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

    fireEvent.press(screen.getByText(slow.label))
    slowWork.mockClear()
    type('appSimple', 'ab')
    // Showing the fields does not render the slow screen again:
    expect(slowWork.mock.calls).toEqual([[SLOW_RENDER_MS]])

    fireEvent.press(screen.getByText(slow.label))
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
    fireEvent.press(screen.getByText(disable.label))
    expect(disabled()).toEqual(IDS.filter(id => id.startsWith('app')))
    fireEvent.press(screen.getByText(disable.label))
    expect(disabled()).toEqual([])
  })

  it('shows the spinner in the two form fields that have one', () => {
    render(<TextInputsFixture />)
    const before = spinners()
    fireEvent.press(screen.getByText(spinner.label))
    expect(spinners()).toBe(before + 2)
    fireEvent.press(screen.getByText(spinner.label))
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
    expect('1234567890').toHaveLength(SHORT_LENGTH)
    expect(screen.queryByText('Room for one more')).toBeNull()
    expect(screen.getByText(SHORT_MESSAGE)).toBeTruthy()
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
