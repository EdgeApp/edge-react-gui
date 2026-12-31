import { describe, expect, it, jest } from '@jest/globals'
import {
  act,
  fireEvent,
  render,
  type RenderResult
} from '@testing-library/react-native'
import * as React from 'react'
import { getAnimatedStyle } from 'react-native-reanimated'

import type { MultiLogOutput } from '../../actions/LogActions'
import { LogsModal } from '../../components/modals/LogsModal'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'

type KeyboardListener = Partial<
  Record<string, (event: { progress: number }) => void>
>
// The modal around this one listens too:
const mockListeners = new Set<KeyboardListener>()
jest.mock('react-native-keyboard-controller', () => ({
  KeyboardProvider: async (props: { children: React.ReactNode }) =>
    await props.children,
  useKeyboardHandler: (listener: KeyboardListener) => {
    mockListeners.add(listener)
  },
  useReanimatedKeyboardAnimation: () => ({
    height: { value: 0 },
    progress: { value: 0 }
  })
}))

describe('LogsModal', () => {
  const fakeAccount: any = { disklet: { getText: async () => '' } }
  const fakeState: FakeState = {
    core: {
      account: fakeAccount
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
    getAnimatedStyle(rendered.getByTestId('logsDirections') as any)

  it('gives its directions their own height until it is measured', () => {
    const rendered = open(fakeLogs)
    expect(directionsOf(rendered)).toMatchObject({ height: undefined })
    rendered.unmount()
  })

  it('takes its directions away with the keyboard and back, in step', () => {
    jest.useFakeTimers()
    mockListeners.clear()
    const rendered = open(fakeLogs)
    const settle = (): void => {
      act(() => {
        jest.advanceTimersByTime(50)
      })
    }
    fireEvent(rendered.getByTestId('logsDirections.text'), 'layout', {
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
    jest.useRealTimers()
  })

  it('has no directions to move when the logs hold a key', () => {
    const rendered = open({
      ...fakeLogs,
      info: { ...fakeLogs.info, data: '"loginKey"' }
    })
    expect(rendered.queryByTestId('logsDirections')).toBeNull()
    rendered.unmount()
  })
})
