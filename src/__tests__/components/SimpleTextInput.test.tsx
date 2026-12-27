import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import * as React from 'react'
import { Platform, Text, TextInput, View } from 'react-native'
import { getAnimatedStyle } from 'react-native-reanimated'

import { AnimatedWidthSlot } from '../../components/common/AnimatedWidthSlot'
import type { AnimatedIconComponent } from '../../components/icons/ThemedIcons'
import {
  SimpleTextInput,
  type SimpleTextInputProps,
  type SimpleTextInputRef
} from '../../components/themed/SimpleTextInput'
import type * as FakeTextField from '../../util/fake/fakeTextField'
import {
  fakeDeviceSettings,
  sentCommand as mockCommand,
  setReducedMotion
} from '../../util/fake/fakeTextField'

jest.mock('react-native/Libraries/Utilities/codegenNativeCommands', () =>
  jest
    .requireActual<typeof FakeTextField>('../../util/fake/fakeTextField')
    .makeFakeNativeCommands()
)
jest.mock('../../actions/DeviceSettingsActions', () =>
  jest
    .requireActual<typeof FakeTextField>('../../util/fake/fakeTextField')
    .makeFakeDeviceSettingsActions()
)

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
  fakeDeviceSettings.disableAnimations = false
  mockCommand.mockClear()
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

  /** A field whose screen is as late as each `rerender` makes it. */
  const lateField = (value: string): React.ReactElement => (
    <SimpleTextInput testID="field" value={value} />
  )

  it('ignores an older text that commits after newer typing', () => {
    render(lateField(''))
    for (const text of ['P', 'Pi', 'Pir']) fireEvent.changeText(input(), text)
    for (const text of ['P', 'Pi', 'Pir']) {
      screen.rerender(lateField(text))
      expect(shown()).toBe('Pir')
    }
  })

  it('takes a missing text as an empty one', () => {
    // As untyped data can hand over:
    const missing = undefined as unknown as string
    render(<SimpleTextInput testID="field" value={missing} />)
    expect(shown()).toBe('')
    const clear = animatedIn(screen.getByTestId('field.clearIcon'))
    expect(sizeOf(clear)).toBe(0)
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

  // React Native's own clear has the count of the last commit, which the native
  // field refuses here, so the hook sends one with the latest count:
  it('sends a clear that comes with keys still waiting to render', () => {
    render(<Screen />)
    const { onChange, onChangeText } = input().props
    act(() => {
      for (const [i, text] of ['a', 'ab'].entries()) {
        const selection = { start: i + 1, end: i + 1 }
        onChange({ nativeEvent: { eventCount: i + 1, selection, text } })
        onChangeText(text)
      }
      ref.current!.clear()
    })
    expect([held, shown()]).toEqual(['', ''])
    expect(mockCommand.mock.calls).toEqual([[2, '', 0, 0]])
  })

  it('stays empty when the screen clears it as it hears a text', () => {
    render(
      <Screen
        onChangeText={text => {
          if (text !== '') ref.current!.clear()
        }}
      />
    )
    fireEvent.changeText(input(), 'abc')
    expect([held, shown()]).toEqual(['', ''])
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

  it('looks filled with a typed text that the screen does not have yet', () => {
    render(<Screen text="abc" />)
    const filled = frame()
    screen.unmount()
    render(
      <SimpleTextInput iconComponent={SearchIcon} testID="field" value="" />
    )
    focus()
    fireEvent.changeText(input(), 'abc')
    blur()
    expect(last(frames())).toEqual(filled)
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

  // The keyboard's Search key takes the focus from the wallet list's search:
  it('keeps Cancel, and no search icon, when an active search blurs', () => {
    render(<Screen active />)
    measureCancel()
    frames()
    focus()
    const all = frames()
    blur()
    all.push(...frames())
    for (const { search, slot } of all) {
      expect([search, slot]).toEqual([0, 60])
    }
    const slot = screen.UNSAFE_getByType(AnimatedWidthSlot)
    expect(
      slot.findAllByProps({ testID: 'field.cancelButton' }).length
    ).toBeGreaterThan(0)
  })

  it('keeps it hidden throughout while a field with text turns active', () => {
    render(<Screen active={false} text="abc" />)
    for (const active of [true, false]) {
      screen.rerender(<Screen active={active} text="abc" />)
      expect(new Set(sizes(frames(), 'search'))).toEqual(new Set([0]))
    }
  })

  it('mounts disabled in its disabled look', () => {
    render(<Screen />)
    const enabled = frame()
    screen.unmount()
    render(<Screen disabled />)
    const all = frames(400)
    for (const now of all) expect(now).toEqual(all[0])
    expect(all[0].border).not.toBe(enabled.border)
    expect(all[0].text).not.toBe(enabled.text)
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

    it('moves no icon with the focus while `active` is false', () => {
      render(<Screen active={false} />)
      const { back, clear, search } = frame()
      expect([back, clear, search]).toEqual([0, 0, 1])
      for (const step of [focus, blur]) {
        step()
        for (const now of frames()) {
          expect(now).toMatchObject({ back, clear, search })
        }
      }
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
      fakeDeviceSettings.disableAnimations = true
      film().forEach((all, step) => {
        for (const now of all.slice(1)) expect(now).toEqual(settled[step])
      })
    })
  })
})
