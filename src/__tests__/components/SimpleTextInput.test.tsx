import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import * as React from 'react'
import { Platform, Text, TextInput, View } from 'react-native'
import { getAnimatedStyle } from 'react-native-reanimated'

import type { AnimatedIconComponent } from '../../components/icons/ThemedIcons'
import {
  SimpleTextInput,
  type SimpleTextInputProps,
  type SimpleTextInputRef
} from '../../components/themed/SimpleTextInput'

let mockReducedMotion = false
jest.mock('react-native-reanimated', () => ({
  ...jest.requireActual<object>('react-native-reanimated'),
  __esModule: true,
  useReducedMotion: () => mockReducedMotion
}))
const { ReducedMotionManager } = jest.requireActual<{
  ReducedMotionManager: { setEnabled: (enabled: boolean) => void }
}>('react-native-reanimated/lib/module/ReducedMotion')
/** Both what the field asks for, and what Reanimated follows by itself. */
const setReducedMotion = (enabled: boolean): void => {
  mockReducedMotion = enabled
  ReducedMotionManager.setEnabled(enabled)
}

const SearchIcon: AnimatedIconComponent = () => <Text testID="searchIcon" />

const ref = React.createRef<SimpleTextInputRef>()
let held = ''

interface ScreenProps extends Partial<SimpleTextInputProps> {
  /** What the screen sets itself. */
  text?: string
}

/** A screen that holds the text, as every screen with a field does. */
const Screen: React.FC<ScreenProps> = props => {
  const { text = '', onChangeText, ...rest } = props
  const [value, setValue] = React.useState(text)
  React.useEffect(() => {
    setValue(text)
  }, [text])
  held = value
  return (
    <SimpleTextInput
      {...rest}
      ref={ref}
      iconComponent={SearchIcon}
      testID="field"
      value={value}
      onChangeText={text => {
        setValue(text)
        onChangeText?.(text)
      }}
    />
  )
}

type Instance = typeof screen.root

const input = (): Instance => screen.getByTestId('field.textInput')
const shown = (): string => input().props.defaultValue
const press = (id: string): void => {
  fireEvent.press(screen.getByTestId(id))
}

const styleOf = (instance: Instance): Record<string, any> =>
  getAnimatedStyle(instance as any)
/** The first animated view inside an element, or the closest around one. */
const animatedIn = (node: Instance): Instance =>
  node.findAll(node => node.props.jestAnimatedStyle != null)[0]
const animatedAround = (id: string): Instance => {
  let node = screen.getByTestId(id)
  while (node.props.jestAnimatedStyle == null) node = node.parent!
  return node
}

interface Part {
  size: number
  opacity: number
}
interface Frame {
  search: Part
  back: Part
  clear: Part
  text: number
  slot?: number
}
const partOf = (instance: Instance): Part => {
  const { opacity, transform } = styleOf(instance)
  return { opacity, size: transform[0].scale }
}
const frame = (): Frame => {
  // The first child is the field, and on iPhone the second is Cancel's slot:
  const [, slot] = screen.root.children as Instance[]
  return {
    search: partOf(animatedAround('searchIcon')),
    back: partOf(animatedIn(screen.getByTestId('field.doneButton'))),
    clear: partOf(animatedIn(screen.getByTestId('field.clearIcon'))),
    text: styleOf(input()).opacity,
    slot: slot == null ? undefined : styleOf(animatedIn(slot)).width
  }
}
const frames = (ms: number = 900): Frame[] => {
  const out = [frame()]
  for (let i = 0; i < ms; i += 16) {
    act(() => {
      jest.advanceTimersByTime(16)
    })
    out.push(frame())
  }
  return out
}

/** Lays Cancel out, which Jest does not do. */
const measureCancel = (): void => {
  const views = screen.UNSAFE_queryAllByType(View)
  const child = views.find(view => view.props.onLayout != null)
  if (child != null)
    fireEvent(child, 'layout', { nativeEvent: { layout: { width: 60 } } })
}
const focus = (): void => {
  fireEvent(input(), 'focus')
  measureCancel()
}
const blur = (): void => {
  fireEvent(input(), 'blur')
}

beforeEach(() => {
  Platform.OS = 'ios'
  setReducedMotion(false)
})

type NativeMethods = Record<
  'blur' | 'clear' | 'focus' | 'isFocused' | 'setNativeProps',
  jest.Mock
>
/** The native field's own methods, which the Jest preset mocks. */
const native = (): NativeMethods =>
  screen.UNSAFE_getByType(TextInput).instance as unknown as NativeMethods

describe('SimpleTextInput', () => {
  it('shows what is typed and what the screen sets, without setNativeProps', () => {
    render(<Screen />)
    native().setNativeProps.mockClear()
    fireEvent.changeText(input(), 'abc')
    expect([held, shown()]).toEqual(['abc', 'abc'])
    screen.rerender(<Screen text="from the screen" />)
    expect([held, shown()]).toEqual(['from the screen', 'from the screen'])
    screen.rerender(<Screen text="from the screen" disabled />)
    expect(shown()).toBe('from the screen')
    screen.rerender(<Screen text="" disabled />)
    expect([held, shown()]).toEqual(['', ''])
    expect(native().setNativeProps).not.toHaveBeenCalled()
  })

  it('keeps a text typed after mounting when it is disabled', () => {
    render(<Screen text="500" />)
    expect(shown()).toBe('500')
    fireEvent.changeText(input(), '5001')
    screen.rerender(<Screen text="500" disabled />)
    expect(shown()).toBe('5001')
  })

  it.each([false, true])('clears, with blurOnClear %s', blurOnClear => {
    const onChangeText = jest.fn()
    const onClear = jest.fn()
    render(
      <Screen
        blurOnClear={blurOnClear}
        text="abc"
        onChangeText={onChangeText}
        onClear={onClear}
      />
    )
    native().clear.mockClear()
    native().blur.mockClear()
    press('field.clearIcon')
    expect([held, shown()]).toEqual(['', ''])
    expect(onChangeText.mock.calls).toEqual([['']])
    expect(onClear).toHaveBeenCalledTimes(1)
    expect(native().clear).toHaveBeenCalledTimes(1)
    expect(native().blur).toHaveBeenCalledTimes(blurOnClear ? 1 : 0)
  })

  it('shows Cancel while it has the focus, which clears and blurs', () => {
    const calls: string[] = []
    render(
      <Screen
        text="abc"
        onBlur={() => calls.push('blur')}
        onCancel={() => calls.push('cancel')}
        onClear={() => calls.push('clear')}
        onFocus={() => calls.push('focus')}
        onSubmitEditing={() => calls.push('submit')}
      />
    )
    expect(screen.queryByTestId('field.cancelButton')).toBeNull()
    focus()
    fireEvent(input(), 'submitEditing')
    native().blur.mockClear()
    press('field.cancelButton')
    expect(native().blur).toHaveBeenCalledTimes(1)
    expect([held, shown()]).toEqual(['', ''])
    blur()
    expect(screen.queryByTestId('field.cancelButton')).toBeNull()
    expect(calls).toEqual(['focus', 'submit', 'clear', 'cancel', 'blur'])
  })

  it('has no Cancel on Android', () => {
    Platform.OS = 'android'
    render(<Screen active />)
    focus()
    expect(screen.queryByTestId('field.cancelButton')).toBeNull()
  })

  it("has the ref's methods", () => {
    render(<Screen text="abc" />)
    const mocks = native()
    mocks.focus.mockClear()
    mocks.blur.mockClear()
    mocks.setNativeProps.mockClear()
    act(() => {
      const field = ref.current!
      field.focus()
      field.blur()
      field.setNativeProps({ opacity: 1 })
      mocks.isFocused.mockReturnValueOnce(true)
      expect(field.isFocused()).toBe(true)
      field.clear()
    })
    expect(mocks.focus).toHaveBeenCalledTimes(1)
    expect(mocks.blur).toHaveBeenCalledTimes(1)
    expect(mocks.setNativeProps.mock.calls).toEqual([[{ opacity: 1 }]])
    expect([held, shown()]).toEqual(['', ''])

    // A press on the box focuses the field, unless it is disabled:
    press('field')
    expect(mocks.focus).toHaveBeenCalledTimes(2)
    screen.rerender(<Screen text="abc" disabled />)
    press('field')
    expect(mocks.focus).toHaveBeenCalledTimes(2)
  })

  const last = <T,>(list: T[]): T => list[list.length - 1]
  const sizes = (list: Frame[], part: 'search' | 'back' | 'clear'): number[] =>
    list.map(frame => frame[part].size)

  it('moves the icons when a text comes or goes without the focus', () => {
    render(<Screen />)
    expect(frame()).toMatchObject({ search: { size: 1 }, clear: { size: 0 } })
    screen.rerender(<Screen text="set" />)
    const coming = frames()
    expect(new Set(sizes(coming, 'search')).size).toBeGreaterThan(10)
    for (const { clear, search, text } of coming) {
      expect(clear.size).toBeCloseTo(1 - search.size)
      expect([clear.opacity, search.opacity, text]).toEqual([1, 1, 1])
    }
    expect(last(coming)).toMatchObject({
      search: { size: 0 },
      clear: { size: 1 }
    })

    press('field.clearIcon')
    const going = frames()
    expect(new Set(sizes(going, 'clear')).size).toBeGreaterThan(10)
    expect(last(going)).toMatchObject({
      search: { size: 1 },
      clear: { size: 0 }
    })
  })

  it('starts with the icons of the text it mounts with', () => {
    render(<Screen text="500" />)
    expect(frame()).toMatchObject({ search: { size: 0 }, clear: { size: 1 } })
  })

  it.each<['ios' | 'android', number]>([
    ['ios', 0],
    ['android', 1]
  ])('moves the icons with the focus on %s', (os, back) => {
    Platform.OS = os
    render(<Screen />)
    focus()
    const focusing = frames()
    expect(new Set(sizes(focusing, 'clear')).size).toBeGreaterThan(10)
    expect(last(focusing)).toMatchObject({
      search: { size: 0 },
      back: { size: back },
      clear: { size: 1 },
      slot: os === 'ios' ? 60 : undefined
    })
    blur()
    expect(last(frames())).toMatchObject({
      search: { size: 1 },
      back: { size: 0 },
      clear: { size: 0 },
      slot: os === 'ios' ? 0 : undefined
    })
  })

  it('hides the search icon while a search is active', () => {
    render(<Screen active />)
    expect(last(frames()).search.size).toBe(0)
    screen.rerender(<Screen active text="abc" />)
    expect(last(frames()).search.size).toBe(0)
  })

  it('keeps it hidden throughout while a field with text turns active', () => {
    render(<Screen active={false} text="abc" />)
    for (const active of [true, false]) {
      screen.rerender(<Screen active={active} text="abc" />)
      expect(new Set(sizes(frames(), 'search'))).toEqual(new Set([0]))
    }
  })

  describe('under Reduce Motion', () => {
    beforeEach(() => {
      setReducedMotion(true)
    })

    /**
     * Everything that changed its size or place between two frames was faded
     * out. The frames fall on either side of the halfway point, so together
     * they are at most one frame's worth of fading away from it.
     */
    const ONE_FRAME = 0.22
    const expectNoVisibleMove = (all: Frame[]): void => {
      for (let i = 1; i < all.length; ++i) {
        const [before, after] = [all[i - 1], all[i]]
        for (const part of ['search', 'back', 'clear'] as const) {
          expect([0, 1]).toContain(after[part].size)
          if (before[part].size === after[part].size) continue
          expect(before[part].opacity + after[part].opacity).toBeLessThan(
            ONE_FRAME
          )
          // The two icons before the text move it:
          if (part === 'clear') continue
          expect(before.text + after.text).toBeLessThan(ONE_FRAME)
        }
        if (before.slot !== after.slot) {
          expect(after.clear.opacity).toBeLessThan(0.01)
        }
      }
      const { back, clear, search, text } = last(all)
      expect([back.opacity, clear.opacity, search.opacity, text]).toEqual([
        1, 1, 1, 1
      ])
    }
    const steps = (all: Frame[], part: 'search' | 'back' | 'clear'): number =>
      all.filter(
        (frame, i) => i > 0 && frame[part].size !== all[i - 1][part].size
      ).length

    describe.each(['ios', 'android'] as const)('on %s', os => {
      beforeEach(() => {
        Platform.OS = os
      })

      it.each(['', 'abc'])('focus and blur, with the text "%s"', text => {
        render(<Screen text={text} />)
        for (const act of [focus, blur]) {
          act()
          const all = frames()
          expectNoVisibleMove(all)
          const moves = text === '' ? 1 : 0
          expect(steps(all, 'search')).toBe(moves)
          expect(steps(all, 'clear')).toBe(moves)
          expect(steps(all, 'back')).toBe(os === 'android' ? 1 : 0)
          expect(new Set(all.map(frame => frame.slot)).size).toBe(
            os === 'ios' ? 2 : 1
          )
          // The text fades only for an icon that moves it:
          const lowest = Math.min(...all.map(frame => frame.text))
          if (text === '' || os === 'android')
            expect(lowest).toBeLessThan(ONE_FRAME)
          else expect(lowest).toBe(1)
        }
      })

      it('a text set and cleared', () => {
        render(<Screen />)
        screen.rerender(<Screen text="set" />)
        const coming = frames()
        expectNoVisibleMove(coming)
        expect(steps(coming, 'search')).toBe(1)
        press('field.clearIcon')
        const going = frames()
        expectNoVisibleMove(going)
        expect(steps(going, 'clear')).toBe(1)
      })

      it.each(['', 'abc'])('active on and off, with the text "%s"', text => {
        render(<Screen active={false} text={text} />)
        for (const active of [true, false]) {
          screen.rerender(<Screen active={active} text={text} />)
          measureCancel()
          const all = frames()
          expectNoVisibleMove(all)
          expect(steps(all, 'search')).toBe(text === '' ? 1 : 0)
        }
      })

      it('typing in a focused field, whose letters never fade', () => {
        render(<Screen />)
        focus()
        frames()
        for (const text of ['a', 'ab', '', 'b']) {
          fireEvent.changeText(input(), text)
          for (const frame of frames(320)) {
            expect(frame.text).toBe(1)
            expect(frame.clear).toEqual({ opacity: 1, size: 1 })
          }
        }
      })
    })
  })
})
