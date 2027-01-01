import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import * as React from 'react'
import {
  Dimensions,
  Keyboard,
  Platform,
  StyleSheet,
  Text,
  View,
  type ViewStyle
} from 'react-native'
import { getAnimatedStyle, makeMutable } from 'react-native-reanimated'

import { ModalBlurBackground } from '../../components/common/BlurBackground'
import { EdgeTouchableWithoutFeedback } from '../../components/common/EdgeTouchableWithoutFeedback'
import { EdgeModal } from '../../components/modals/EdgeModal'
import { getTheme } from '../../components/services/ThemeContext'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { setReducedMotion } from '../../util/fake/fakeTextField'

const NAVIGATION_BAR = 24
const mockInsets = { top: 40, right: 0, bottom: NAVIGATION_BAR, left: 0 }
const KEYBOARD = 324
interface KeyboardHandlers {
  onStart?: (event: { progress: number }) => void
  onEnd?: (event: { progress: number }) => void
}
let mockHandlers: KeyboardHandlers = {}
let mockHeight = { value: 0 }
let mockProgress = { value: 0 }

jest.mock('react-native-keyboard-controller', () => ({
  useKeyboardHandler: (handlers: KeyboardHandlers) => {
    mockHandlers = handlers
  },
  useReanimatedKeyboardAnimation: () => ({
    height: mockHeight,
    progress: mockProgress
  })
}))
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<{ default: object }>(
    'react-native-safe-area-context/jest/mock'
  ).default,
  useSafeAreaInsets: () => mockInsets
}))

const originalOs = Platform.OS

/** Lets what was sent to the UI thread run, which takes a frame here. */
const nextFrame = async (): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 50))
  })
}

/** The styles around the sheet's content, from the inside out. */
const stylesAround = (
  os: typeof Platform.OS,
  keyboard: number,
  scroll: boolean = false,
  progress: number = keyboard / KEYBOARD
): ViewStyle[] => {
  Platform.OS = os
  // The library's height is negative, and counts the navigation bar:
  mockHeight.value = -keyboard
  mockProgress.value = progress
  const rendered = render(
    <FakeProviders>
      <EdgeModal bridge={fakeAirshipBridge} title="title" scroll={scroll}>
        <Text>content</Text>
      </EdgeModal>
    </FakeProviders>
  )
  const out: ViewStyle[] = []
  let node = rendered.getByText('content').parent
  while (node != null) {
    if (typeof node.type === 'string' && node.props.style != null) {
      out.push(StyleSheet.flatten(node.props.style))
    }
    node = node.parent
  }
  rendered.unmount()
  return out
}

/** The sheet itself, and the frame it stands in on Android. */
const layOut = (
  os: typeof Platform.OS,
  keyboard: number,
  scroll?: boolean,
  progress?: number
): { frame?: ViewStyle; sheet: ViewStyle } => {
  const styles = stylesAround(os, keyboard, scroll, progress)
  const index = styles.findIndex(style => style.alignSelf === 'flex-end')
  expect(index).toBeGreaterThanOrEqual(0)
  const frame = styles
    .slice(index + 1)
    .find(style => style.position === 'absolute')
  return { frame, sheet: styles[index] }
}

/** How far the sheet's content stands above the bottom of the screen. */
const contentFoot = (
  keyboard: number,
  scroll?: boolean,
  progress?: number
): number => {
  const { sheet } = layOut('android', keyboard, scroll, progress)
  return Number(sheet.marginBottom) + Number(sheet.paddingBottom)
}

describe('EdgeModal', () => {
  afterEach(() => {
    Platform.OS = originalOs
    jest.useRealTimers()
    setReducedMotion(false)
    mockHeight = { value: 0 }
    mockProgress = { value: 0 }
  })

  it('stands in a frame like the layer it leaves, on Android', () => {
    const { frame } = layOut('android', 0)
    expect(frame).toEqual({
      bottom: 0,
      flexDirection: 'row',
      justifyContent: 'center',
      left: 0,
      position: 'absolute',
      right: 0,
      top: 0
    })
  })

  it('closes on a tap outside it, which the frame lets through, on Android', () => {
    Platform.OS = 'android'
    const handleCancel = jest.fn()
    const rendered = render(
      <FakeProviders>
        <EdgeModal bridge={fakeAirshipBridge} onCancel={handleCancel}>
          <Text>content</Text>
        </EdgeModal>
      </FakeProviders>
    )
    const frame = rendered.UNSAFE_root.findAll(
      node =>
        node.type === View &&
        StyleSheet.flatten<ViewStyle>(node.props.style)?.flexDirection ===
          'row' &&
        node.props.pointerEvents === 'box-none'
    )
    expect(frame).toHaveLength(1)

    const underlay = rendered.UNSAFE_getByType(EdgeTouchableWithoutFeedback)
    underlay.props.onPress()
    expect(handleCancel).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('counts the status bar once, on Android', () => {
    const { frame, sheet } = layOut('android', 0)
    expect(frame?.top).toBe(0)
    expect(sheet.marginTop).toBe(mockInsets.top)
  })

  it('rests on the navigation bar, and on the open keyboard, on Android', () => {
    expect(contentFoot(0, true)).toBe(NAVIGATION_BAR)
    expect(contentFoot(KEYBOARD, true)).toBe(KEYBOARD)
  })

  it('moves evenly with the keyboard from its first frame, on Android', () => {
    const feet = [0, 0.25, 0.5, 0.75, 1].map(part =>
      contentFoot(part * KEYBOARD, true)
    )
    expect(feet).toEqual([24, 99, 174, 249, 324])
  })

  it('stays above the navigation bar over a floating keyboard, on Android', () => {
    expect(contentFoot(0, true, 1)).toBe(NAVIGATION_BAR)
    expect(contentFoot(10, true, 1)).toBe(NAVIGATION_BAR)
  })

  /** A sheet whose keyboard can move, on Android. */
  const openMoving = (): {
    foot: () => number
    move: (height: number, progress: number, ms: number) => void
    unmount: () => void
  } => {
    jest.useFakeTimers()
    Platform.OS = 'android'
    mockHeight = makeMutable(0)
    mockProgress = makeMutable(0)
    const rendered = render(
      <FakeProviders>
        <EdgeModal bridge={fakeAirshipBridge} title="title" scroll>
          <Text>content</Text>
        </EdgeModal>
      </FakeProviders>
    )
    const foot = (): number => {
      const view: any = rendered.UNSAFE_root.findAll(
        node =>
          typeof node.type === 'string' &&
          StyleSheet.flatten<ViewStyle>(node.props.style)?.alignSelf ===
            'flex-end'
      )[0]
      const { marginBottom, paddingBottom } = getAnimatedStyle(view) as any
      return Number(marginBottom) + Number(paddingBottom)
    }
    /** Moves the keyboard, and then lets time pass, a frame at a time. */
    const move = (height: number, progress: number, ms: number): void => {
      act(() => {
        // A phone sees both change at once. Here each change counts alone, and
        // a new height while the progress is 1 is a keyboard that changes size:
        if (progress < 1) mockProgress.value = progress
        mockHeight.value = -height
        mockProgress.value = progress
      })
      for (let at = 0; at < ms; at += 16) {
        act(() => {
          jest.advanceTimersByTime(16)
        })
      }
    }

    return {
      foot,
      move,
      unmount: () => {
        rendered.unmount()
      }
    }
  }

  // It is a small movement, so Reduce Motion leaves it alone:
  it.each([false, true])(
    'follows the keyboard at once, but eases a new height of an open one, on Android, with Reduce Motion %s',
    reduced => {
      setReducedMotion(reduced)
      const { foot, move, unmount } = openMoving()
      const half = (KEYBOARD + NAVIGATION_BAR) / 2
      move(KEYBOARD / 2, 0.5, 16)
      expect(foot()).toBe(half)
      move(KEYBOARD, 1, 16)
      expect(foot()).toBe(KEYBOARD)

      // Its emoji are higher than its letters:
      for (const [from, to] of [
        [KEYBOARD, KEYBOARD + 120],
        [KEYBOARD + 120, KEYBOARD]
      ]) {
        move(to, 1, 100)
        expect(foot()).toBeGreaterThan(Math.min(from, to))
        expect(foot()).toBeLessThan(Math.max(from, to))
        move(to, 1, 300)
        expect(foot()).toBe(to)
      }

      move(KEYBOARD / 2, 0.5, 16)
      expect(foot()).toBe(half)
      unmount()
    }
  )

  it('goes down from where it is when the keyboard closes on its way to a new height, on Android', () => {
    const { foot, move, unmount } = openMoving()
    move(KEYBOARD, 1, 16)
    const panel = KEYBOARD + 241
    move(panel, 1, 96)
    let last = foot()
    expect(last).toBeLessThan(panel - 20)
    for (let part = 0.95; part > 0; part -= 0.05) {
      move(panel * part, part, 16)
      // It neither jumps up to the panel's height nor drops:
      expect(foot()).toBeLessThan(last + 20)
      expect(foot()).toBeGreaterThan(last - 60)
      last = foot()
    }
    move(0, 0, 300)
    expect(foot()).toBe(NAVIGATION_BAR)
    unmount()
  })

  it('turns back from where it is when the keyboard takes its old height again, on Android', () => {
    const { foot, move, unmount } = openMoving()
    move(KEYBOARD, 1, 16)
    move(KEYBOARD + 120, 1, 96)
    const last = foot()
    move(KEYBOARD, 1, 16)
    expect(Math.abs(foot() - last)).toBeLessThan(20)
    move(KEYBOARD, 1, 400)
    expect(foot()).toBe(KEYBOARD)
    unmount()
  })

  it('keeps one size of blur while the keyboard moves, on Android', () => {
    Platform.OS = 'android'
    const rendered = render(
      <FakeProviders>
        <EdgeModal bridge={fakeAirshipBridge} title="title">
          <Text>content</Text>
        </EdgeModal>
      </FakeProviders>
    )
    const blur = rendered.UNSAFE_getByType(ModalBlurBackground)
    const { height, top, bottom } = StyleSheet.flatten<ViewStyle>(
      blur.parent?.props.style
    )
    expect(height).toBeGreaterThan(Dimensions.get('window').height)
    expect([top, bottom]).toEqual([0, undefined])
    rendered.unmount()
  })

  it('keeps its padding under content that does not scroll, on Android', () => {
    const extra = contentFoot(0) - contentFoot(0, true)
    expect(extra).toBeGreaterThan(0)
    expect(contentFoot(KEYBOARD) - contentFoot(324, true)).toBe(extra)
  })

  it('reaches past the bottom of the screen at every height, on Android', () => {
    for (const height of [0, 100, KEYBOARD]) {
      expect(layOut('android', height).sheet.marginBottom).toBeLessThan(-64)
    }
  })

  it('only drops its gap for the keyboard on iPhone', async () => {
    Platform.OS = 'ios'
    const rem = getTheme().rem(1)
    for (const scroll of [true, false]) {
      const padding = scroll ? 0 : rem / 2
      const closed = {
        marginTop: 0,
        marginBottom: -64 - rem,
        paddingBottom: 64 + rem + padding
      }
      const open = {
        marginTop: 0,
        marginBottom: -rem,
        paddingBottom: rem + padding
      }
      for (const startsOpen of [false, true]) {
        const isVisible = jest
          .spyOn(Keyboard, 'isVisible')
          .mockReturnValue(startsOpen)
        mockProgress = { value: startsOpen ? 1 : 0 }
        const rendered = render(
          <FakeProviders>
            <EdgeModal bridge={fakeAirshipBridge} title="title" scroll={scroll}>
              <Text>content</Text>
            </EdgeModal>
          </FakeProviders>
        )
        const sheet = (): ViewStyle | undefined =>
          rendered.UNSAFE_root.findAll(node => typeof node.type === 'string')
            .map(node => StyleSheet.flatten<ViewStyle>(node.props.style))
            .find(style => style?.alignSelf === 'flex-end')
        expect(sheet()).toMatchObject(startsOpen ? open : closed)
        await nextFrame()
        expect(sheet()).toMatchObject(startsOpen ? open : closed)
        // The end alone must do, for a sheet that mounts after the start:
        for (const name of ['onStart', 'onEnd'] as const) {
          for (const progress of [1, 0]) {
            await act(async () => {
              mockHandlers[name]?.({ progress })
            })
            expect(sheet()).toMatchObject(progress === 1 ? open : closed)
          }
        }
        rendered.unmount()
        isVisible.mockRestore()
      }
    }
  })

  it.each([0, 1])(
    'takes the keyboard from the provider when React Native is behind, on iPhone, with progress %s',
    async progress => {
      Platform.OS = 'ios'
      mockProgress = { value: progress }
      const isVisible = jest
        .spyOn(Keyboard, 'isVisible')
        .mockReturnValue(progress === 0)
      const rendered = render(
        <FakeProviders>
          <EdgeModal bridge={fakeAirshipBridge} title="title">
            <Text>content</Text>
          </EdgeModal>
        </FakeProviders>
      )
      await nextFrame()
      const sheet = rendered.UNSAFE_root.findAll(
        node => typeof node.type === 'string'
      )
        .map(node => StyleSheet.flatten<ViewStyle>(node.props.style))
        .find(style => style?.alignSelf === 'flex-end')
      const rem = getTheme().rem(1)
      expect(sheet?.marginBottom).toBe(progress === 1 ? -rem : -64 - rem)
      rendered.unmount()
      isVisible.mockRestore()
    }
  )

  it('has no frame on iPhone, where the layer moves the sheet', () => {
    expect(layOut('ios', KEYBOARD).frame).toBeUndefined()
  })
})
