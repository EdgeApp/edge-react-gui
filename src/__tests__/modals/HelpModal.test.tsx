import { describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
import * as React from 'react'
import { Dimensions, Linking, Platform, StyleSheet } from 'react-native'
import type { useKeyboardHandler } from 'react-native-keyboard-controller'
import type { WebViewMessageEvent, WebViewProps } from 'react-native-webview'

import { HelpModal } from '../../components/modals/HelpModal'
import { lstrings } from '../../locales/strings'
import { config } from '../../theme/appConfig'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'

let mockWebViewProps: WebViewProps | undefined
jest.mock('react-native-webview', () => ({
  WebView: (props: WebViewProps) => {
    mockWebViewProps = props
    return null
  }
}))

type KeyboardHandler = Parameters<typeof useKeyboardHandler>[0]
type KeyboardEvent = Parameters<NonNullable<KeyboardHandler['onStart']>>[0]

// Every mounted component's latest keyboard handler:
const mockKeyboardHandlers = new Set<KeyboardHandler>()
jest.mock('react-native-keyboard-controller', () => ({
  KeyboardAwareScrollView: require('react-native').ScrollView,
  useReanimatedKeyboardAnimation: () => ({
    height: { value: 0 },
    progress: { value: 0 }
  }),
  useKeyboardHandler: (handler: KeyboardHandler) => {
    mockKeyboardHandlers.add(handler)
  }
}))

// Call keyboard handlers' JS callbacks right away:
jest.mock('react-native-worklets', () => ({
  ...jest.requireActual<object>('react-native-worklets'),
  runOnJS: (fn: unknown) => fn
}))

describe('HelpModal', () => {
  it('should render with loading props', () => {
    const rendered = renderHelpModal()

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('opens the Intercom messenger from Live Chat', async () => {
    const rendered = renderHelpModal()

    fireEvent.press(rendered.getByText(lstrings.help_live_chat))
    await waitFor(() => {
      expect(rendered.getByTestId('intercom-messenger')).toBeTruthy()
    })
    expect(rendered.queryByText(lstrings.help_faq)).toBeNull()
    expect(rendered.queryByText(lstrings.help_call_agent)).toBeNull()
    rendered.unmount()
  })

  it('returns to the help list when the messenger closes', async () => {
    const rendered = renderHelpModal()

    fireEvent.press(rendered.getByText(lstrings.help_live_chat))
    await waitFor(() => {
      expect(rendered.getByTestId('intercom-messenger')).toBeTruthy()
    })
    const event: unknown = { nativeEvent: { data: '{"type":"hide"}' } }
    act(() => {
      mockWebViewProps?.onMessage?.(event as WebViewMessageEvent)
    })
    expect(rendered.queryByTestId('intercom-messenger')).toBeNull()
    expect(rendered.getByText(lstrings.help_faq)).toBeTruthy()
    expect(rendered.getByText(lstrings.help_call_agent)).toBeTruthy()
    rendered.unmount()
  })

  it('hides the version footer while the keyboard is open in chat', async () => {
    const rendered = renderHelpModal()
    const versionText = new RegExp(lstrings.help_version)
    expect(rendered.getByText(versionText)).toBeTruthy()

    fireEvent.press(rendered.getByText(lstrings.help_live_chat))
    await waitFor(() => {
      expect(rendered.getByTestId('intercom-messenger')).toBeTruthy()
    })
    expect(rendered.getByText(versionText)).toBeTruthy()

    setKeyboardProgress(1)
    expect(rendered.queryByText(versionText)).toBeNull()
    setKeyboardProgress(0)
    expect(rendered.getByText(versionText)).toBeTruthy()
    rendered.unmount()
  })

  it('keeps the iOS chat frame tall and lets Android shrink it', async () => {
    const chatHeight = Dimensions.get('window').height * 0.75
    const { OS } = Platform
    try {
      for (const [os, height, bottom] of [
        ['ios', chatHeight, undefined],
        ['android', undefined, 0]
      ] as const) {
        Platform.OS = os
        const rendered = renderHelpModal()
        fireEvent.press(rendered.getByText(lstrings.help_live_chat))
        const frame = await rendered.findByTestId('help-chat-frame')
        const style = StyleSheet.flatten(frame.props.style)
        expect(style).toMatchObject({
          left: 0,
          position: 'absolute',
          right: 0,
          top: 0
        })
        expect(style.height).toBe(height)
        expect(style.bottom).toBe(bottom)
        rendered.unmount()
      }
    } finally {
      Platform.OS = OS
    }
  })

  it('opens the chat site in the browser without Intercom', async () => {
    const { intercom, supportChatSite } = config
    config.intercom = undefined
    config.supportChatSite = 'https://chat.example.com/'
    const canOpenSpy = jest.spyOn(Linking, 'canOpenURL').mockResolvedValue(true)
    const openSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined)
    try {
      const rendered = renderHelpModal()
      fireEvent.press(rendered.getByText(lstrings.help_live_chat))
      await waitFor(() => {
        expect(openSpy).toHaveBeenCalledWith('https://chat.example.com/')
      })
      expect(rendered.queryByTestId('intercom-messenger')).toBeNull()
      rendered.unmount()
    } finally {
      config.intercom = intercom
      config.supportChatSite = supportChatSite
      canOpenSpy.mockRestore()
      openSpy.mockRestore()
    }
  })

  it('hides Live Chat with no chat configured', () => {
    const { intercom, supportChatSite } = config
    config.intercom = undefined
    config.supportChatSite = undefined
    try {
      const rendered = renderHelpModal()
      expect(rendered.queryByText(lstrings.help_live_chat)).toBeNull()
      expect(rendered.getByText(lstrings.help_faq)).toBeTruthy()
      rendered.unmount()
    } finally {
      config.intercom = intercom
      config.supportChatSite = supportChatSite
    }
  })
})

function setKeyboardProgress(progress: number): void {
  const event: unknown = { progress }
  act(() => {
    for (const handler of mockKeyboardHandlers) {
      handler.onStart?.(event as KeyboardEvent)
    }
  })
}

function renderHelpModal(): ReturnType<typeof render> {
  return render(
    <FakeProviders>
      <HelpModal bridge={fakeAirshipBridge} navigation={fakeNavigation} />
    </FakeProviders>
  )
}
