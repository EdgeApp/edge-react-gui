import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import * as React from 'react'
import { Platform, StyleSheet, Text, View, type ViewStyle } from 'react-native'
import { getAnimatedStyle, makeMutable } from 'react-native-reanimated'

import { EdgeTouchableWithoutFeedback } from '../../components/common/EdgeTouchableWithoutFeedback'
import { EdgeModal } from '../../components/modals/EdgeModal'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'

const NAVIGATION_BAR = 24
const mockInsets = { top: 40, right: 0, bottom: NAVIGATION_BAR, left: 0 }
const KEYBOARD = 324
let mockHeight = { value: 0 }
let mockProgress = { value: 0 }

jest.mock('react-native-keyboard-controller', () => ({
  KeyboardProvider: async (props: { children: React.ReactNode }) =>
    await props.children,
  useKeyboardHandler: () => {},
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

  it('rests on the navigation bar, and one bar into the open keyboard, on Android', () => {
    expect(contentFoot(0, true)).toBe(NAVIGATION_BAR)
    expect(contentFoot(KEYBOARD, true)).toBe(KEYBOARD - NAVIGATION_BAR)
  })

  it('moves evenly with the keyboard from its first frame, on Android', () => {
    const feet = [0, 0.25, 0.5, 0.75, 1].map(part =>
      contentFoot(part * KEYBOARD, true)
    )
    expect(feet).toEqual([24, 93, 162, 231, 300])
  })

  it('stays above the navigation bar over a floating keyboard, on Android', () => {
    expect(contentFoot(0, true, 1)).toBe(NAVIGATION_BAR)
    expect(contentFoot(30, true, 1)).toBe(NAVIGATION_BAR)
  })

  it('follows the keyboard at once, but eases a new height of an open one, on Android', () => {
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
        // A phone sees both change at once. Here each change counts alone, so
        // the progress, which tells a new height from a move, goes last:
        mockHeight.value = -height
        mockProgress.value = progress
      })
      for (let at = 0; at < ms; at += 16) {
        act(() => {
          jest.advanceTimersByTime(16)
        })
      }
    }

    move(KEYBOARD / 2, 0.5, 16)
    expect(foot()).toBe(KEYBOARD / 2)
    move(KEYBOARD, 1, 16)
    expect(foot()).toBe(KEYBOARD - NAVIGATION_BAR)

    // Its emoji are higher than its letters:
    for (const [from, to] of [
      [KEYBOARD, KEYBOARD + 120],
      [KEYBOARD + 120, KEYBOARD]
    ]) {
      const feet = [from, to].map(height => height - NAVIGATION_BAR)
      move(to, 1, 100)
      expect(foot()).toBeGreaterThan(Math.min(...feet))
      expect(foot()).toBeLessThan(Math.max(...feet))
      move(to, 1, 300)
      expect(foot()).toBe(feet[1])
    }

    move(KEYBOARD / 2, 0.5, 16)
    expect(foot()).toBe(KEYBOARD / 2)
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

  it('has no frame on iPhone, where the layer moves the sheet', () => {
    expect(layOut('ios', KEYBOARD).frame).toBeUndefined()
  })
})
