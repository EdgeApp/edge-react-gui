import { afterEach, describe, expect, it, jest } from '@jest/globals'
import {
  act,
  fireEvent,
  render,
  type RenderResult
} from '@testing-library/react-native'
import * as React from 'react'
import { Keyboard, Platform, StyleSheet } from 'react-native'
import { getAnimatedStyle } from 'react-native-reanimated'

import type { MultiLogOutput } from '../../actions/LogActions'
import { LogsModal } from '../../components/modals/LogsModal'
import { lstrings } from '../../locales/strings'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { makeFakeDiskletAccount } from '../../util/fake/fakeDisklet'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'

type KeyboardListener = Partial<
  Record<string, (event: { progress: number }) => void>
>
// The modal around this one listens too:
const mockListeners = new Set<KeyboardListener>()
let mockProgress = { value: 0 }
jest.mock('react-native-keyboard-controller', () => ({
  useKeyboardHandler: (listener: KeyboardListener) => {
    mockListeners.add(listener)
  },
  useReanimatedKeyboardAnimation: () => ({
    height: { value: 0 },
    progress: mockProgress
  })
}))

const originalOs = Platform.OS

describe('LogsModal', () => {
  afterEach(() => {
    Platform.OS = originalOs
    mockProgress = { value: 0 }
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  const fakeState: FakeState = {
    core: {
      account: makeFakeDiskletAccount({ synced: '' })
    }
  }

  const fakeLogs: MultiLogOutput = {
    activity: {
      isoDate: 'isoDate',
      uniqueId: 'uniqueId',
      userMessage: 'userMessage',
      deviceInfo: 'deviceInfo',
      appVersion: 'appVersion',
      OS: 'OS',
      accounts: [
        {
          username: 'userName',
          userId: 'userId'
        }
      ],
      data: 'data'
    },
    info: {
      isoDate: 'isoDate',
      uniqueId: 'uniqueId',
      userMessage: 'userMessage',
      deviceInfo: 'deviceInfo',
      appVersion: 'appVersion',
      OS: 'OS',
      accounts: [
        {
          username: 'userName',
          userId: 'userId'
        }
      ],
      data: 'data'
    }
  }

  it('should render with a logs modal', () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <LogsModal bridge={fakeAirshipBridge} logs={fakeLogs} />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  const open = (logs: MultiLogOutput): RenderResult =>
    render(
      <FakeProviders initialState={fakeState}>
        <LogsModal bridge={fakeAirshipBridge} logs={logs} />
      </FakeProviders>
    )
  const directionsOf = (rendered: RenderResult): unknown =>
    getAnimatedStyle(rendered.getByTestId('keyboardCollapse') as any)

  it('gives its directions their own height until it is measured, on Android', () => {
    Platform.OS = 'android'
    const rendered = open(fakeLogs)
    expect(directionsOf(rendered)).not.toHaveProperty('height')

    // From then on the closing box around them must not squeeze them, or they
    // would measure as nothing and never come back:
    const content = rendered.getByTestId('keyboardCollapse.content')
    expect(StyleSheet.flatten(content.props.style)?.position).toBe(undefined)
    fireEvent(content, 'layout', { nativeEvent: { layout: { height: 80 } } })
    expect(
      StyleSheet.flatten(
        rendered.getByTestId('keyboardCollapse.content').props.style
      )
    ).toMatchObject({ position: 'absolute', top: 0 })
    rendered.unmount()
  })

  it('takes a new height only when the directions really change, on Android', () => {
    Platform.OS = 'android'
    const rendered = open(fakeLogs)
    for (const [height, kept] of [
      [80, 80],
      [80.00003, 80],
      [81, 80],
      [79, 80],
      [100, 100]
    ]) {
      fireEvent(rendered.getByTestId('keyboardCollapse.content'), 'layout', {
        nativeEvent: { layout: { height } }
      })
      const box = rendered.getByTestId('keyboardCollapse')
      expect(StyleSheet.flatten(box.props.style)).toMatchObject({
        height: kept
      })
    }
    rendered.unmount()
  })

  it('leaves the directions out of the layer’s own animation on iPhone', () => {
    const rendered = open(fakeLogs)
    expect(rendered.queryByTestId('keyboardCollapse')).toBeNull()
    expect(
      rendered.getByText(lstrings.settings_modal_export_logs_directions)
    ).toBeTruthy()
    rendered.unmount()
  })

  it('takes its directions away with the keyboard and back, on iPhone', () => {
    const listeners = new Map<string, () => void>()
    jest
      .spyOn(Keyboard, 'addListener')
      .mockImplementation((name: string, listener: any) => {
        listeners.set(name, listener)
        return { remove: () => listeners.delete(name) } as any
      })
    const rendered = open(fakeLogs)
    const directions = lstrings.settings_modal_export_logs_directions
    for (const [name, count] of [
      ['keyboardDidShow', 0],
      ['keyboardDidHide', 1]
    ] as const) {
      act(() => {
        listeners.get(name)?.()
      })
      expect(rendered.queryAllByText(directions)).toHaveLength(count)
    }
    rendered.unmount()
  })

  it('takes its directions away with the keyboard and back, in step, on Android', () => {
    Platform.OS = 'android'
    jest.useFakeTimers()
    mockListeners.clear()
    const rendered = open(fakeLogs)
    const settle = (): void => {
      act(() => {
        jest.advanceTimersByTime(50)
      })
    }
    fireEvent(rendered.getByTestId('keyboardCollapse.content'), 'layout', {
      nativeEvent: { layout: { height: 80 } }
    })
    settle()
    expect(directionsOf(rendered)).toMatchObject({ height: 80, opacity: 1 })

    for (const [name, progress, shown] of [
      ['onStart', 1, 1],
      ['onMove', 0.5, 0.5],
      ['onMove', 1.15, 0],
      ['onEnd', 1, 0],
      // The open keyboard changes height:
      ['onStart', 1, 0],
      ['onMove', 0.87, 0],
      ['onMove', 1.15, 0],
      ['onEnd', 1, 0],
      // It closes:
      ['onStart', 0, 0],
      ['onMove', 0.25, 0.75],
      ['onEnd', 0, 1]
    ] as const) {
      act(() => {
        for (const listener of mockListeners) listener[name]?.({ progress })
      })
      settle()
      expect(directionsOf(rendered)).toMatchObject({
        height: 80 * shown,
        opacity: shown
      })
    }
    rendered.unmount()
  })

  it('renders nothing again as the keyboard comes and goes, on Android', () => {
    Platform.OS = 'android'
    jest.useFakeTimers()
    const addListener = jest.spyOn(Keyboard, 'addListener')
    mockListeners.clear()
    const onRender = jest.fn()
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <React.Profiler id="modal" onRender={onRender}>
          <LogsModal bridge={fakeAirshipBridge} logs={fakeLogs} />
        </React.Profiler>
      </FakeProviders>
    )
    expect(addListener).not.toHaveBeenCalled()
    onRender.mockClear()
    for (const progress of [1, 0]) {
      act(() => {
        for (const listener of mockListeners) {
          listener.onStart?.({ progress })
          listener.onEnd?.({ progress })
        }
      })
      act(() => {
        jest.advanceTimersByTime(50)
      })
    }
    expect(onRender).not.toHaveBeenCalled()
    rendered.unmount()
  })

  // React Native can be wrong about the keyboard as the modal mounts:
  it.each([
    [true, 1],
    [false, 1],
    [true, 0]
  ])(
    'starts from the keyboard there is, on Android, with isVisible %s and progress %s',
    (isVisible, progress) => {
      Platform.OS = 'android'
      jest.useFakeTimers()
      jest.spyOn(Keyboard, 'isVisible').mockReturnValue(isVisible)
      mockProgress = { value: progress }
      mockListeners.clear()
      const rendered = open(fakeLogs)
      const opacity = (): number =>
        (directionsOf(rendered) as { opacity: number }).opacity
      // Before any time passes, this is all there is to go by:
      expect(opacity()).toBe(isVisible ? 0 : 1)

      const shown = (): number => {
        act(() => {
          jest.advanceTimersByTime(50)
        })
        return opacity()
      }
      const send = (name: string, progress: number): void => {
        act(() => {
          for (const listener of mockListeners) listener[name]?.({ progress })
        })
      }
      expect(shown()).toBe(1 - progress)
      if (progress === 1) {
        // The open keyboard changes height:
        send('onStart', 1)
        send('onMove', 0.87)
        expect(shown()).toBe(0)
        send('onEnd', 1)
        send('onStart', 0)
        send('onMove', 0.25)
        expect(shown()).toBe(0.75)
        send('onEnd', 0)
        expect(shown()).toBe(1)
      }
      rendered.unmount()
    }
  )

  it('has no directions to move when the logs hold a key', () => {
    Platform.OS = 'android'
    const rendered = open({
      ...fakeLogs,
      info: { ...fakeLogs.info, data: '"loginKey"' }
    })
    expect(rendered.queryByTestId('keyboardCollapse')).toBeNull()
    rendered.unmount()
  })
})
