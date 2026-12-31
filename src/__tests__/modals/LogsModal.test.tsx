import { describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'
import { getAnimatedStyle } from 'react-native-reanimated'

import type { MultiLogOutput } from '../../actions/LogActions'
import { LogsModal } from '../../components/modals/LogsModal'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'

const mockProgress = { value: 0 }
jest.mock('react-native-keyboard-controller', () => ({
  KeyboardProvider: async (props: { children: React.ReactNode }) =>
    await props.children,
  useKeyboardHandler: () => {},
  useReanimatedKeyboardAnimation: () => ({
    height: { value: 0 },
    progress: mockProgress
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

  /** The style of the box around the directions, if there is one. */
  const directionsStyle = (
    logs: MultiLogOutput,
    keyboardProgress: number,
    height?: number
  ): unknown => {
    mockProgress.value = keyboardProgress
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <LogsModal bridge={fakeAirshipBridge} logs={logs} />
      </FakeProviders>
    )
    if (height != null) {
      fireEvent(rendered.getByTestId('logsDirections.text'), 'layout', {
        nativeEvent: { layout: { height } }
      })
      act(() => {
        jest.advanceTimersByTime(50)
      })
    }
    const box = rendered.queryByTestId('logsDirections')
    const out = box == null ? undefined : getAnimatedStyle(box as any)
    rendered.unmount()
    return out
  }

  it('gives its directions their own height until it is measured', () => {
    expect(directionsStyle(fakeLogs, 0)).toMatchObject({ height: undefined })
  })

  it('takes its directions away with the keyboard, in step', () => {
    jest.useFakeTimers()
    expect(directionsStyle(fakeLogs, 0, 80)).toMatchObject({
      height: 80,
      opacity: 1
    })
    expect(directionsStyle(fakeLogs, 0.5, 80)).toMatchObject({
      height: 40,
      opacity: 0.5
    })
    expect(directionsStyle(fakeLogs, 1, 80)).toMatchObject({
      height: 0,
      opacity: 0
    })
    jest.useRealTimers()
  })

  it('has no directions to move when the logs hold a key', () => {
    const logs = {
      ...fakeLogs,
      info: { ...fakeLogs.info, data: '"loginKey"' }
    }
    expect(directionsStyle(logs, 0)).toBeUndefined()
  })
})
