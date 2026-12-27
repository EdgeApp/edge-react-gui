import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import * as React from 'react'
import { TextInput, View } from 'react-native'

import type {
  TextInputSync,
  UseTextInputSync
} from '../../testing/measure/textInputSync'
import { useTextInputSyncForm1 } from '../../testing/measure/useTextInputSyncForm1'
import { useTextInputSyncForm2 } from '../../testing/measure/useTextInputSyncForm2'

const mockCommand = jest.fn()
jest.mock('react-native/Libraries/Utilities/codegenNativeCommands', () => ({
  __esModule: true,
  default: () => ({
    setTextAndSelection: (view: unknown, ...args: unknown[]) => {
      mockCommand(...args)
    }
  })
}))

interface FieldProps {
  value: string
  disabled?: boolean
  /** What the field shows for a text typed into it; the text by default. */
  show?: (raw: string, last: string) => string
  useSync?: UseTextInputSync
}

let sync: TextInputSync
/** The text prop of every commit. */
let commits: string[] = []

const textOf = (props: TextInputSync['textProps']): string =>
  'value' in props ? props.value : props.defaultValue

const Field: React.FC<FieldProps> = props => {
  const {
    disabled = false,
    show = raw => raw,
    useSync = useTextInputSyncForm2,
    value
  } = props
  const inputRef = React.useRef<TextInput>(null)
  const result = useSync(inputRef, value)
  sync = result
  const text = textOf(result.textProps)
  React.useLayoutEffect(() => {
    commits.push(text)
  })
  return (
    <TextInput
      ref={inputRef}
      testID="input"
      editable={!disabled}
      {...result.textProps}
      onChangeText={raw => {
        result.reportText(raw, show(raw, result.getText()))
      }}
    />
  )
}

let eventCount = 0

/** One change event, as `TextInput` hands it on: `onChange`, then the text. */
function report(raw: string, cursor: number | null = raw.length): void {
  const { onChange, onChangeText } = screen.getByTestId('input').props
  eventCount += 1
  const selection =
    cursor == null ? {} : { selection: { start: cursor, end: cursor } }
  act(() => {
    onChange?.({ nativeEvent: { eventCount, text: raw, ...selection } })
    onChangeText(raw)
  })
}
const shownText = (): string =>
  textOf(screen.getByTestId('input').props as TextInputSync['textProps'])
const parentGives = (value: string, props: Partial<FieldProps> = {}): void => {
  screen.rerender(<Field value={value} {...props} />)
}

beforeEach(() => {
  mockCommand.mockClear()
  commits = []
  eventCount = 0
})

describe('useTextInputSyncForm2', () => {
  it('ignores an older text that commits after newer typing', () => {
    render(<Field value="" />)
    report('P')
    report('Pi')
    report('Pir')
    commits = []
    parentGives('P')
    expect(commits).toEqual(['Pir'])
    parentGives('Pir')
    expect(shownText()).toBe('Pir')
    expect(sync.getText()).toBe('Pir')
    expect(mockCommand).not.toHaveBeenCalled()
  })

  it('ignores several older texts, with typing between them', () => {
    render(<Field value="" />)
    for (const text of ['a', 'ab', 'abc']) report(text)
    parentGives('a')
    report('abcd')
    parentGives('ab')
    parentGives('abc')
    report('abcde')
    parentGives('abcd')
    expect(shownText()).toBe('abcde')
    parentGives('abcde')
    expect(shownText()).toBe('abcde')
    expect(mockCommand).not.toHaveBeenCalled()
  })

  it("shows the screen's own text, idle and right after typing", () => {
    render(<Field value="" />)
    parentGives('pasted')
    expect(shownText()).toBe('pasted')
    report('pastedx')
    // The parent never showed the typed text before it set its own:
    parentGives('other')
    expect(shownText()).toBe('other')
    expect(sync.getText()).toBe('other')
    expect(mockCommand).not.toHaveBeenCalled()
  })

  it("keeps the text prop on the field's own text, in the report's commit", () => {
    // Every space typed is taken out:
    const show = (raw: string): string => raw.replace(/ /g, '')
    render(<Field value="500" show={show} />)
    expect(commits).toEqual(['500'])
    commits = []
    report('5001')
    expect(commits).toEqual(['5001'])
    // `shown` is not `raw`, and the tree does not hold it yet:
    commits = []
    report('5001 2')
    expect(commits).toEqual(['50012'])
    expect(mockCommand).not.toHaveBeenCalled()
    // A change of look hands over the same text, though the parent is behind:
    parentGives('500', { disabled: true, show })
    expect(shownText()).toBe('50012')
  })

  it('keeps a text the screen set when the look changes', () => {
    render(<Field value="" />)
    parentGives('set')
    parentGives('set', { disabled: true })
    parentGives('set', { disabled: false })
    expect(shownText()).toBe('set')
  })

  it('empties a typed field that mounted empty', () => {
    render(<Field value="" />)
    report('12')
    parentGives('12')
    parentGives('')
    expect(shownText()).toBe('')
    expect(sync.getText()).toBe('')
  })

  it('shows the same set text twice, with typing in between', () => {
    render(<Field value="" />)
    for (let i = 0; i < 2; ++i) {
      parentGives('set')
      expect(shownText()).toBe('set')
      report('setabc')
      parentGives('setabc')
      expect(shownText()).toBe('setabc')
    }
  })

  describe('a report whose shown text the tree already holds', () => {
    const keep = (_raw: string, last: string): string => last

    it.each([
      ['at the end', '1.234', 5, 4],
      ['in the middle', '1.2.3', 4, 3],
      ['at the start', 'x1.23', 0, 0]
    ])('sends one command, %s', (_where, raw, cursor, expected) => {
      render(<Field value="1.23" show={keep} />)
      report('1.23x')
      mockCommand.mockClear()
      report(raw, cursor)
      expect(mockCommand.mock.calls).toEqual([[2, '1.23', expected, expected]])
      expect(shownText()).toBe('1.23')
      expect(sync.getText()).toBe('1.23')
    })

    it('leaves the cursor alone when the event has no selection', () => {
      render(<Field value="1.23" show={keep} />)
      report('1.234', null)
      expect(mockCommand.mock.calls).toEqual([[1, '1.23', -1, -1]])
    })

    it('sends one for each of two in a row', () => {
      render(<Field value="1.23" show={keep} />)
      report('1.234')
      report('1.235')
      expect(mockCommand).toHaveBeenCalledTimes(2)
    })

    it('sends none for a text the tree does not hold', () => {
      render(<Field value="1923" show={raw => `${raw[0]},${raw.slice(1)}`} />)
      report('19234')
      expect(shownText()).toBe('1,9234')
      expect(mockCommand).not.toHaveBeenCalled()
    })
  })

  it('writes nothing when a late echo comes with the latest report', () => {
    // As in the wallet list: the parent's effect gives 'ab' in the very
    // render that carries the report of 'abc'.
    render(<Field value="" />)
    report('a')
    report('ab')
    commits = []
    const { onChange, onChangeText } = screen.getByTestId('input').props
    act(() => {
      onChange({ nativeEvent: { eventCount: 3, text: 'abc' } })
      onChangeText('abc')
      parentGives('ab')
    })
    expect(shownText()).toBe('abc')
    parentGives('abc')
    expect(shownText()).toBe('abc')
    expect(new Set(commits)).toEqual(new Set(['abc']))
    expect(mockCommand).not.toHaveBeenCalled()
  })

  it('goes back to an earlier text only once the parent has caught up', () => {
    render(<Field value="" />)
    report('a')
    report('ab')
    // Before: it looks the same as an echo.
    parentGives('a')
    expect(shownText()).toBe('ab')
    // After:
    parentGives('ab')
    parentGives('a')
    expect(shownText()).toBe('a')
  })

  it("ends on one text when a key overtakes the screen's own", () => {
    render(<Field value="" />)
    report('a')
    parentGives('a')
    parentGives('set')
    // The native field refuses the write, since its count is ahead:
    report('ab')
    expect(shownText()).toBe('ab')
    parentGives('ab')
    expect(shownText()).toBe('ab')
    expect(sync.getText()).toBe('ab')
  })

  it('leaves the field alone when the parent does not follow it', () => {
    render(<Field value="fixed" />)
    report('fixed1')
    parentGives('fixed')
    report('fixed12')
    parentGives('fixed')
    expect(shownText()).toBe('fixed12')
    expect(mockCommand).not.toHaveBeenCalled()
  })

  /** What a field's `clear()` does beside its native command. */
  const clear = (): void => {
    act(() => {
      sync.reportText('', '')
    })
  }

  it('clears, then types; clears twice', () => {
    render(<Field value="" />)
    report('abc')
    parentGives('abc')
    clear()
    expect(shownText()).toBe('')
    clear()
    report('x')
    parentGives('')
    expect(shownText()).toBe('x')
    parentGives('x')
    expect(shownText()).toBe('x')
    expect(mockCommand).not.toHaveBeenCalled()
  })

  it('clears while the parent is one text behind, as the slow screen is', () => {
    render(<Field value="" />)
    report('a')
    // React renders the waiting 'a' in the same pass as the clear:
    act(() => {
      sync.reportText('', '')
      parentGives('a')
    })
    expect(shownText()).toBe('')
    parentGives('')
    expect(shownText()).toBe('')
    report('b')
    expect(shownText()).toBe('b')
  })

  it('clears while the parent is two texts behind', () => {
    render(<Field value="" />)
    report('abc')
    clear()
    for (const text of ['abc', '']) {
      parentGives(text)
      expect(shownText()).toBe('')
    }
    // In step again, so an earlier text is now the parent's own:
    parentGives('abc')
    expect(shownText()).toBe('abc')
  })

  it('types and clears twice before the parent echoes any of it', () => {
    render(<Field value="" />)
    report('abc')
    clear()
    report('de')
    clear()
    for (const text of ['abc', '', 'de', '']) {
      parentGives(text)
      expect(shownText()).toBe('')
    }
    parentGives('de')
    expect(shownText()).toBe('de')
  })

  it('shows a text typed earlier when the parent, which kept up, sets it', () => {
    render(<Field value="" />)
    for (const text of ['a', 'ab', 'abc']) {
      report(text)
      parentGives(text)
    }
    parentGives('ab')
    expect(shownText()).toBe('ab')
    expect(sync.getText()).toBe('ab')
  })

  // KNOWN LIMIT. The parent never showed 'abc' or the clear, so 'abc' set by
  // the parent itself looks just like its late echo. The hook takes it for
  // one, and the field stays empty until the parent gives another text.
  it('keeps a cleared field empty when the parent, which skipped the typing, sets that text', () => {
    render(<Field value="" />)
    report('abc')
    clear()
    parentGives('')
    parentGives('abc')
    expect(shownText()).toBe('')
    parentGives('other')
    expect(shownText()).toBe('other')
  })

  it('stays on the typed text with a parent always two renders behind', () => {
    render(<Field value="" />)
    const texts = ['a', 'ab', 'a', '', 'b', 'ba', '', 'c']
    texts.forEach((text, i) => {
      report(text)
      if (i >= 2) parentGives(texts[i - 2])
      expect(shownText()).toBe(text)
    })
    parentGives('')
    parentGives('c')
    expect(shownText()).toBe('c')
  })

  it('keeps the typed text whatever echoes a late parent gives or skips', () => {
    let seed = 7
    const random = (n: number): number => {
      seed = (seed * 48271) % 2147483647
      return seed % n
    }
    for (let round = 0; round < 200; ++round) {
      const { unmount } = render(<Field value="" />)
      const texts = ['']
      let given = 0
      for (let step = 0; step < 24; ++step) {
        if (step < 12 && random(2) === 0) {
          const text = ['', 'a', 'ab', 'b'][random(4)]
          texts.push(text)
          report(text)
        } else if (given < texts.length - 1) {
          given += 1 + random(texts.length - 1 - given)
          parentGives(texts[given])
        }
        expect(shownText()).toBe(texts[texts.length - 1])
      }
      unmount()
    }
  })

  describe('a parent that reformats what is typed', () => {
    it('shows the reformatted text', () => {
      render(<Field value="" />)
      report('abc')
      parentGives('ABC')
      expect(shownText()).toBe('ABC')
      report('ABCd')
      parentGives('ABCD')
      expect(shownText()).toBe('ABCD')
      expect(sync.getText()).toBe('ABCD')
    })

    it('keeps a key that lands before the effect of an older render', () => {
      // The parent keeps up: it sets its state in the change event.
      const Upper: React.FC = () => {
        const [value, setValue] = React.useState('')
        const result = useTextInputSyncForm2(React.useRef(null), value)
        const text = textOf(result.textProps)
        const type = (raw: string): void => {
          result.reportText(raw, raw)
          setValue(raw.toUpperCase())
        }
        React.useLayoutEffect(() => {
          commits.push(text)
          if (text === 'abc') type('abcd')
        })
        return <TextInput testID="input" value={text} onChangeText={type} />
      }
      render(<Upper />)
      fireEvent.changeText(screen.getByTestId('input'), 'abc')
      expect(commits).toEqual(['', 'abc', 'abcd', 'ABCD'])
    })

    // KNOWN LIMIT. The late 'ABC' was never typed, so it looks just like a
    // text the parent set itself, and it is written over the newer letters.
    // The field is right again once the parent gives its next text; a key
    // typed in between builds on the older one.
    it('shows an older text for a moment when that parent is a render behind', () => {
      render(<Field value="" />)
      report('abc')
      report('abcd')
      parentGives('ABC')
      expect(shownText()).toBe('ABC')
      parentGives('ABCD')
      expect(shownText()).toBe('ABCD')
      expect(sync.getText()).toBe('ABCD')
    })
  })

  it('shows a new text of a parent that rejected the typing', () => {
    render(<Field value="12" />)
    report('12x')
    parentGives('12')
    parentGives('12', { disabled: true })
    // As today, the parent's silence does not undo the typing:
    expect(shownText()).toBe('12x')
    parentGives('99')
    expect(shownText()).toBe('99')
    expect(sync.getText()).toBe('99')
  })

  it('writes nothing when the parent jumps to the end of a long burst', () => {
    render(<Field value="" />)
    const burst = 'badogalumitenorapisu'
    for (let i = 1; i <= burst.length; ++i) report(burst.slice(0, i))
    commits = []
    parentGives(burst)
    expect(commits).toEqual([burst])
    expect(mockCommand).not.toHaveBeenCalled()
    // Even one that was typed on the way:
    parentGives('bad')
    expect(shownText()).toBe('bad')
    parentGives('own')
    expect(shownText()).toBe('own')
  })

  it('opens with a text, and with another when it is mounted again', () => {
    render(
      <View>
        <Field key="one" value="500" />
      </View>
    )
    expect(shownText()).toBe('500')
    report('5001')
    screen.rerender(
      <View>
        <Field key="two" value="7" />
      </View>
    )
    expect(shownText()).toBe('7')
    expect(sync.getText()).toBe('7')
  })

  it('moves textProgress with timing when the text becomes empty or not', () => {
    const wait = (): void => {
      act(() => {
        jest.advanceTimersByTime(1000)
      })
    }
    render(<Field value="500" />)
    expect(sync.textProgress.value).toBe(1)
    clear()
    expect(sync.textProgress.value).toBeGreaterThan(0)
    wait()
    expect(sync.textProgress.value).toBe(0)
    parentGives('')
    parentGives('set')
    wait()
    expect(sync.textProgress.value).toBe(1)
  })
})

/**
 * A native field that takes React Native's writes as Android's does: one
 * whose event count is behind is refused. The parent passes each text on
 * late, as the slow screen does, and keys land anywhere.
 */
function typeOnSlowScreen(useSync: UseTextInputSync, seed: number): string {
  let state = seed
  const random = (limit: number): number => {
    state = (state * 1103515245 + 12345) % 2147483648
    return Math.floor((state / 2147483648) * limit)
  }
  const letters = 'abcdefghijkl'.split('')
  const native = { text: '', count: 0 }
  // What JavaScript has seen: the latest count, the tree's text, and the
  // text React Native last knew the field to hold.
  const js = { count: 0, tree: '', lastNative: '' }
  const events: Array<{ text: string; count: number }> = []
  const values: string[] = []
  const write = (text: string): void => {
    if (js.count >= native.count) native.text = text
  }
  const afterCommit = (): void => {
    const { textProps } = sync
    const text = textOf(textProps)
    if (text !== js.tree) {
      js.tree = text
      write(text)
    }
    // `useTextInputStateSynchronization`, only with a `value`:
    if ('value' in textProps && text !== js.lastNative) {
      js.lastNative = text
      write(text)
    }
  }

  const view = render(<Field value="" useSync={useSync} />)
  while (letters.length + events.length + values.length > 0) {
    const step = random(3)
    if (step === 0 && letters.length > 0) {
      native.text += letters.shift()
      native.count += 1
      events.push({ ...native })
    } else if (step === 1 && events.length > 0) {
      const { text, count } = events.shift()!
      const { onChange, onChangeText } = view.getByTestId('input').props
      js.lastNative = text
      js.count = count
      act(() => {
        onChange?.({ nativeEvent: { eventCount: count, text } })
        onChangeText(text)
      })
      values.push(text)
      afterCommit()
    } else if (step === 2 && values.length > 0) {
      view.rerender(<Field value={values.shift()!} useSync={useSync} />)
      afterCommit()
    }
  }
  view.unmount()
  return native.text
}

describe('typing on a slow screen, against a model of the native field', () => {
  const losses = (useSync: UseTextInputSync): number => {
    let lost = 0
    for (let seed = 1; seed <= 200; ++seed) {
      if (typeOnSlowScreen(useSync, seed) !== 'abcdefghijkl') ++lost
    }
    return lost
  }

  it('form 2 keeps every letter', () => {
    expect(losses(useTextInputSyncForm2)).toBe(0)
  })

  it('form 1 does not, so the two can be told apart', () => {
    expect(losses(useTextInputSyncForm1)).toBeGreaterThan(20)
  })
})
