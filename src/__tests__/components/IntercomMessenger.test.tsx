import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
import * as React from 'react'
import { ActivityIndicator, Linking } from 'react-native'
import type { WebViewMessageEvent, WebViewProps } from 'react-native-webview'
import type {
  ShouldStartLoadRequest,
  WebViewOpenWindowEvent
} from 'react-native-webview/lib/WebViewTypes'

import { IntercomMessenger } from '../../components/common/IntercomMessenger'
import { showError } from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { config } from '../../theme/appConfig'
import { FakeProviders } from '../../util/fake/FakeProviders'

let mockWebViewProps: WebViewProps | undefined
jest.mock('react-native-webview', () => ({
  WebView: (props: WebViewProps) => {
    mockWebViewProps = props
    return null
  }
}))

jest.mock('../../components/services/AirshipInstance', () => ({
  showError: jest.fn()
}))

const baseUrl = 'https://support.edge.app/'

describe('IntercomMessenger', () => {
  let openUrlSpy: jest.SpiedFunction<typeof Linking.openURL>

  beforeEach(() => {
    mockWebViewProps = undefined
    openUrlSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined)
  })

  afterEach(() => {
    jest.mocked(showError).mockClear()
    openUrlSpy.mockRestore()
    jest.useRealTimers()
  })

  it('loads the messenger page under the base URL', () => {
    const rendered = renderMessenger()
    const props = getWebViewProps()
    expect(props.source).toEqual({
      html: expect.stringContaining('widget.intercom.io/widget/test-app'),
      baseUrl
    })
    expect(props.originWhitelist).toEqual(['*'])
    expect(rendered.getByTestId('intercom-messenger')).toBeTruthy()
    rendered.unmount()
  })

  it('shows a spinner until the messenger opens', () => {
    const rendered = renderMessenger()
    expect(rendered.UNSAFE_queryByType(ActivityIndicator)).not.toBeNull()
    expect(rendered.getByTestId('intercom-messenger-loading')).toBeTruthy()

    postMessage('{"type":"show"}')
    expect(rendered.UNSAFE_queryByType(ActivityIndicator)).toBeNull()
    expect(rendered.queryByTestId('intercom-messenger-loading')).toBeNull()
    expect(rendered.queryByText(lstrings.help_live_chat_error)).toBeNull()
    rendered.unmount()
  })

  it('calls onClose when the messenger hides', () => {
    const onClose = jest.fn()
    const rendered = renderMessenger(onClose)
    postMessage('{"type":"show"}')
    postMessage('{"type":"hide"}')
    expect(onClose).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('ignores unknown messages', () => {
    const onClose = jest.fn()
    const rendered = renderMessenger(onClose)
    postMessage('{"type":"boot"}')
    postMessage('garbage')
    expect(onClose).not.toHaveBeenCalled()
    expect(rendered.UNSAFE_queryByType(ActivityIndicator)).not.toBeNull()
    rendered.unmount()
  })

  it('shows an error with a browser fallback when the widget fails', () => {
    const rendered = renderMessenger()
    postMessage('{"type":"error"}')
    expect(rendered.getByText(lstrings.help_live_chat_error)).toBeTruthy()
    expect(
      rendered.getByText(lstrings.help_live_chat_open_browser)
    ).toBeTruthy()
    expect(rendered.UNSAFE_queryByType(ActivityIndicator)).toBeNull()

    // A late open still recovers:
    postMessage('{"type":"show"}')
    expect(rendered.queryByText(lstrings.help_live_chat_error)).toBeNull()
    rendered.unmount()
  })

  it('shows an error when the messenger never opens', () => {
    jest.useFakeTimers()
    const rendered = renderMessenger()
    act(() => {
      jest.advanceTimersByTime(14999)
    })
    expect(rendered.queryByText(lstrings.help_live_chat_error)).toBeNull()
    act(() => {
      jest.advanceTimersByTime(1)
    })
    expect(rendered.getByText(lstrings.help_live_chat_error)).toBeTruthy()
    rendered.unmount()
  })

  it('stops the timeout once the messenger opens or unmounts', () => {
    jest.useFakeTimers()
    const rendered = renderMessenger()
    postMessage('{"type":"show"}')
    act(() => {
      jest.advanceTimersByTime(20000)
    })
    expect(rendered.queryByText(lstrings.help_live_chat_error)).toBeNull()
    rendered.unmount()

    const second = renderMessenger()
    const timersBefore = jest.getTimerCount()
    second.unmount()
    expect(jest.getTimerCount()).toBeLessThan(timersBefore)
  })

  it('opens the chat site in the browser from the error', async () => {
    const { supportChatSite } = config
    config.supportChatSite = 'https://chat.example.com/'
    const canOpenSpy = jest.spyOn(Linking, 'canOpenURL').mockResolvedValue(true)
    try {
      const rendered = renderMessenger()
      postMessage('{"type":"error"}')
      fireEvent.press(rendered.getByText(lstrings.help_live_chat_open_browser))
      await waitFor(() => {
        expect(openUrlSpy).toHaveBeenCalledWith('https://chat.example.com/')
      })
      rendered.unmount()
    } finally {
      canOpenSpy.mockRestore()
      config.supportChatSite = supportChatSite
    }
  })

  it('leaves out the browser fallback without a chat site', () => {
    const { supportChatSite } = config
    config.supportChatSite = undefined
    try {
      const rendered = renderMessenger()
      postMessage('{"type":"error"}')
      expect(rendered.getByText(lstrings.help_live_chat_error)).toBeTruthy()
      expect(
        rendered.queryByText(lstrings.help_live_chat_open_browser)
      ).toBeNull()
      rendered.unmount()
    } finally {
      config.supportChatSite = supportChatSite
    }
  })

  it('opens links that leave the messenger on the device', () => {
    const rendered = renderMessenger()
    const { onShouldStartLoadWithRequest } = getWebViewProps()
    if (onShouldStartLoadWithRequest == null) throw new Error('No handler')

    expect(
      onShouldStartLoadWithRequest(loadRequest(baseUrl, true, 'other'))
    ).toBe(true)
    expect(openUrlSpy).not.toHaveBeenCalled()

    const article = 'https://support.edge.app/en/articles/1-help'
    expect(
      onShouldStartLoadWithRequest(loadRequest(article, true, 'click'))
    ).toBe(false)
    expect(openUrlSpy).toHaveBeenCalledWith(article)

    expect(
      onShouldStartLoadWithRequest(
        loadRequest('javascript:alert(1)', true, 'other')
      )
    ).toBe(false)
    expect(openUrlSpy).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('shows an error when the device cannot open a link', async () => {
    const error = new Error('No handler')
    openUrlSpy.mockRejectedValue(error)
    const rendered = renderMessenger()
    const { onShouldStartLoadWithRequest } = getWebViewProps()
    if (onShouldStartLoadWithRequest == null) throw new Error('No handler')

    onShouldStartLoadWithRequest(
      loadRequest('mailto:support@edge.app', true, 'click')
    )
    await waitFor(() => {
      expect(showError).toHaveBeenCalledWith(error)
    })
    rendered.unmount()
  })

  it('opens new windows on the device', () => {
    const rendered = renderMessenger()
    const { onOpenWindow } = getWebViewProps()
    if (onOpenWindow == null) throw new Error('No handler')

    const download = 'https://downloads.intercomcdn.com/i/o/1/file.pdf'
    onOpenWindow(openWindowEvent(download))
    expect(openUrlSpy).toHaveBeenCalledWith(download)

    onOpenWindow(openWindowEvent('about:blank'))
    expect(openUrlSpy).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })
})

function renderMessenger(
  onClose: () => void = () => {}
): ReturnType<typeof render> {
  return render(
    <FakeProviders>
      <IntercomMessenger appId="test-app" baseUrl={baseUrl} onClose={onClose} />
    </FakeProviders>
  )
}

function getWebViewProps(): WebViewProps {
  if (mockWebViewProps == null) throw new Error('WebView not rendered')
  return mockWebViewProps
}

function postMessage(data: string): void {
  const event: unknown = { nativeEvent: { data } }
  act(() => {
    getWebViewProps().onMessage?.(event as WebViewMessageEvent)
  })
}

function loadRequest(
  url: string,
  isTopFrame: boolean,
  navigationType: ShouldStartLoadRequest['navigationType']
): ShouldStartLoadRequest {
  const request: unknown = { url, isTopFrame, navigationType }
  return request as ShouldStartLoadRequest
}

function openWindowEvent(targetUrl: string): WebViewOpenWindowEvent {
  const event: unknown = { nativeEvent: { targetUrl } }
  return event as WebViewOpenWindowEvent
}
