import { describe, expect, it, jest } from '@jest/globals'
import {
  act,
  fireEvent,
  render,
  type RenderResult
} from '@testing-library/react-native'
import * as React from 'react'
import { Keyboard, Platform } from 'react-native'
import { getAnimatedStyle } from 'react-native-reanimated'

import type { MultiLogOutput } from '../../actions/LogActions'
import { LogsModal } from '../../components/modals/LogsModal'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'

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

  /** The box around the directions, and what the keyboard tells the modal. */
  const openLogs = (
    logs: MultiLogOutput
  ): {
    box: () => any
    rendered: RenderResult
    send: (name: string, ms: number) => void
    spy: { mockRestore: () => void }
  } => {
    const listeners = new Map<string, () => void>()
    const spy = jest
      .spyOn(Keyboard, 'addListener')
      .mockImplementation((name: string, listener: any) => {
        listeners.set(name, listener)
        return { remove: () => {} } as any
      })
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <LogsModal bridge={fakeAirshipBridge} logs={logs} />
      </FakeProviders>
    )
    const send = (name: string, ms: number): void => {
      act(() => {
        listeners.get(name)?.()
        jest.advanceTimersByTime(ms)
      })
    }
    const box = (): any => rendered.queryByTestId('logsDirections')
    return { box, rendered, send, spy }
  }

  const easesOn = (
    os: typeof Platform.OS,
    show: string,
    hide: string
  ): void => {
    const originalOs = Platform.OS
    Platform.OS = os
    jest.useFakeTimers()
    const { box, rendered, send, spy } = openLogs(fakeLogs)
    fireEvent(rendered.getByTestId('logsDirections.text'), 'layout', {
      nativeEvent: { layout: { height: 80 } }
    })

    act(() => {
      jest.advanceTimersByTime(50)
    })
    expect(getAnimatedStyle(box())).toMatchObject({ height: 80 })

    send(show, 100)
    const partWay = getAnimatedStyle(box())
    expect(partWay.height).toBeGreaterThan(0)
    expect(partWay.height).toBeLessThan(80)

    send(show, 1000)
    expect(getAnimatedStyle(box())).toMatchObject({
      height: 0,
      opacity: 0
    })

    send(hide, 1000)
    expect(getAnimatedStyle(box())).toMatchObject({
      height: 80,
      opacity: 1
    })
    rendered.unmount()
    spy.mockRestore()
    jest.useRealTimers()
    Platform.OS = originalOs
  }

  it('eases its directions away for the keyboard, and back, on Android', () => {
    easesOn('android', 'keyboardDidShow', 'keyboardDidHide')
  })

  it('eases its directions along with the sheet on iPhone', () => {
    easesOn('ios', 'keyboardWillShow', 'keyboardWillHide')
  })

  it('has no directions to move when the logs hold a key', () => {
    const { box, rendered, spy } = openLogs({
      ...fakeLogs,
      info: { ...fakeLogs.info, data: '"loginKey"' }
    })
    expect(box()).toBeNull()
    rendered.unmount()
    spy.mockRestore()
  })
})
