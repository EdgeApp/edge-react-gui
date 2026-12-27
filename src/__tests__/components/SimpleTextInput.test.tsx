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

const { ReducedMotionManager } = jest.requireActual<{
  ReducedMotionManager: { setEnabled: (enabled: boolean) => void }
}>('react-native-reanimated/lib/module/ReducedMotion')
/** The system's Reduce Motion, as Reanimated follows it. */
const setReducedMotion = (enabled: boolean): void => {
  ReducedMotionManager.setEnabled(enabled)
}

const mockDisableAnimations = { current: false }
jest.mock('../../actions/DeviceSettingsActions', () => ({
  ...jest.requireActual<object>('../../actions/DeviceSettingsActions'),
  getDeviceSettings: () => ({
    disableAnimations: mockDisableAnimations.current
  })
}))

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

/** The size of each icon, and what else moves. */
interface Frame {
  search: number
  back: number
  clear: number
  border: string
  text: string
  slot?: number
}
const sizeOf = (instance: Instance): number =>
  styleOf(instance).transform[0].scale
const frame = (): Frame => {
  // The first child is the field, and on iPhone the second is Cancel's slot:
  const [field, slot] = screen.root.children as Instance[]
  return {
    search: sizeOf(animatedAround('searchIcon')),
    back: sizeOf(animatedIn(screen.getByTestId('field.doneButton'))),
    clear: sizeOf(animatedIn(screen.getByTestId('field.clearIcon'))),
    border: styleOf(animatedIn(field)).borderColor,
    text: styleOf(input()).color,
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
  mockDisableAnimations.current = false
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
    list.map(frame => frame[part])

  it('moves the icons when a text comes or goes without the focus', () => {
    render(<Screen />)
    expect(frame()).toMatchObject({ search: 1, clear: 0 })
    screen.rerender(<Screen text="set" />)
    const coming = frames()
    expect(new Set(sizes(coming, 'search')).size).toBeGreaterThan(10)
    for (const { clear, search } of coming) {
      expect(clear).toBeCloseTo(1 - search)
    }
    expect(last(coming)).toMatchObject({
      search: 0,
      clear: 1
    })

    press('field.clearIcon')
    const going = frames()
    expect(new Set(sizes(going, 'clear')).size).toBeGreaterThan(10)
    expect(last(going)).toMatchObject({
      search: 1,
      clear: 0
    })
  })

  it('starts with the icons of the text it mounts with', () => {
    render(<Screen text="500" />)
    expect(frame()).toMatchObject({ search: 0, clear: 1 })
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
      search: 0,
      back,
      clear: 1,
      slot: os === 'ios' ? 60 : undefined
    })
    blur()
    expect(last(frames())).toMatchObject({
      search: 1,
      back: 0,
      clear: 0,
      slot: os === 'ios' ? 0 : undefined
    })
  })

  it('hides the search icon while a search is active', () => {
    render(<Screen active />)
    expect(last(frames()).search).toBe(0)
    screen.rerender(<Screen active text="abc" />)
    expect(last(frames()).search).toBe(0)
  })

  it('keeps it hidden throughout while a field with text turns active', () => {
    render(<Screen active={false} text="abc" />)
    for (const active of [true, false]) {
      screen.rerender(<Screen active={active} text="abc" />)
      expect(new Set(sizes(frames(), 'search'))).toEqual(new Set([0]))
    }
  })

  /** Everything that moves the field, each with the frames after it. */
  const film = (): Frame[][] => {
    render(<Screen />)
    const steps: Array<() => void> = [
      focus,
      blur,
      () => {
        screen.rerender(<Screen text="set" />)
      },
      focus,
      () => {
        press('field.clearIcon')
      },
      blur,
      () => {
        screen.rerender(<Screen active />)
        measureCancel()
      },
      () => {
        screen.rerender(<Screen active={false} />)
      },
      () => {
        screen.rerender(<Screen disabled />)
      }
    ]
    const all = steps.map(step => {
      step()
      return frames()
    })
    screen.unmount()
    return all
  }

  describe.each(['ios', 'android'] as const)('on %s', os => {
    beforeEach(() => {
      Platform.OS = os
    })

    it('moves the same under Reduce Motion', () => {
      setReducedMotion(true)
      const reduced = film()
      const between = (part: keyof Frame): number =>
        new Set(reduced.flat().map(frame => frame[part])).size
      for (const part of ['search', 'clear', 'border', 'text'] as const) {
        expect(between(part)).toBeGreaterThan(10)
      }
      expect(between(os === 'ios' ? 'slot' : 'back')).toBeGreaterThan(10)
      setReducedMotion(false)
      expect(reduced).toEqual(film())
    })

    it('sets everything at once with "disable animations" on', () => {
      const settled = film().map(last)
      // What `App` makes of the setting:
      setReducedMotion(true)
      mockDisableAnimations.current = true
      film().forEach((all, step) => {
        for (const now of all.slice(1)) expect(now).toEqual(settled[step])
      })
    })
  })
})
