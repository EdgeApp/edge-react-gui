import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'
import { ActivityIndicator, Linking } from 'react-native'
import type { WebViewProps } from 'react-native-webview'
import type {
  ShouldStartLoadRequest,
  WebViewMessageEvent,
  WebViewOpenWindowEvent,
  WebViewTerminatedEvent
} from 'react-native-webview/lib/WebViewTypes'

import { IntercomChat } from '../../components/modals/IntercomChat'
import { lstrings } from '../../locales/strings'
import { FakeProviders } from '../../util/fake/FakeProviders'

let mockWebViewProps: WebViewProps | undefined

jest.mock('react-native-webview', () => ({
  WebView: (props: WebViewProps) => {
    mockWebViewProps = props
    return null
  }
}))

const baseUrl = 'https://support.edge.app/'

describe('IntercomChat', () => {
  let openUrl: jest.SpiedFunction<typeof Linking.openURL>

  beforeEach(() => {
    mockWebViewProps = undefined
    openUrl = jest.spyOn(Linking, 'openURL').mockResolvedValue(true)
  })

  function renderChat(onHide = jest.fn<() => void>()): {
    onHide: jest.Mock<() => void>
    rendered: ReturnType<typeof render>
  } {
    const rendered = render(
      <FakeProviders>
        <IntercomChat appId="abc123" baseUrl={baseUrl} onHide={onHide} />
      </FakeProviders>
    )
    return { onHide, rendered }
  }

  function post(data: string): void {
    act(() => {
      webView().onMessage?.(messageEvent(data))
    })
  }

  it('loads the Messenger page from the workspace origin', () => {
    const { rendered } = renderChat()
    expect(webView().source).toEqual({
      html: expect.stringContaining('"app_id":"abc123"'),
      baseUrl
    })
    expect(rendered.UNSAFE_queryByType(ActivityIndicator)).not.toBeNull()
    rendered.unmount()
  })

  it('hides the spinner once the Messenger opens', () => {
    const { rendered } = renderChat()
    post('{"type":"show"}')
    expect(rendered.UNSAFE_queryByType(ActivityIndicator)).toBeNull()
    rendered.unmount()
  })

  it('leaves the chat when the Messenger closes', () => {
    const { onHide, rendered } = renderChat()
    post('{"type":"hide"}')
    expect(onHide).not.toHaveBeenCalled()
    post('{"type":"show"}')
    post('{"type":"hide"}')
    expect(onHide).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('ignores messages it does not know', () => {
    const { onHide, rendered } = renderChat()
    post('not json')
    post('{"type":"boot"}')
    post('{"type":"hide"}')
    expect(onHide).not.toHaveBeenCalled()
    expect(rendered.UNSAFE_queryByType(ActivityIndicator)).not.toBeNull()
    rendered.unmount()
  })

  it('offers a retry when the Messenger fails to load', () => {
    const { onHide, rendered } = renderChat()
    post('{"type":"error"}')
    expect(rendered.getByText(lstrings.help_live_chat_error)).toBeTruthy()
    expect(rendered.getByTestId('intercomChatError')).toBeTruthy()
    expect(rendered.queryByTestId('intercomChat')).toBeNull()

    fireEvent.press(rendered.getByText(lstrings.help_live_chat_back))
    expect(onHide).toHaveBeenCalledTimes(1)

    fireEvent.press(rendered.getByText(lstrings.help_live_chat_retry))
    expect(rendered.queryByText(lstrings.help_live_chat_error)).toBeNull()
    expect(rendered.UNSAFE_queryByType(ActivityIndicator)).not.toBeNull()
    rendered.unmount()
  })

  it('shows the error when the web process dies', () => {
    const { rendered } = renderChat()
    post('{"type":"show"}')
    act(() => {
      webView().onContentProcessDidTerminate?.(terminatedEvent())
    })
    expect(rendered.getByText(lstrings.help_live_chat_error)).toBeTruthy()
    rendered.unmount()
  })

  it('opens tapped links in the browser', () => {
    const { rendered } = renderChat()
    const handleLoad = webView().onShouldStartLoadWithRequest

    const external = handleLoad?.(
      loadRequest('https://edge.app/', 'click', true)
    )
    expect(external).toBe(false)
    expect(openUrl).toHaveBeenCalledWith('https://edge.app/')

    openUrl.mockClear()
    const page = handleLoad?.(loadRequest(baseUrl, 'other', true))
    expect(page).toBe(true)
    expect(openUrl).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('opens new windows in the browser', () => {
    const { rendered } = renderChat()
    webView().onOpenWindow?.(openWindowEvent('about:blank'))
    expect(openUrl).not.toHaveBeenCalled()
    webView().onOpenWindow?.(openWindowEvent('https://edge.app/'))
    expect(openUrl).toHaveBeenCalledWith('https://edge.app/')
    rendered.unmount()
  })
})

function webView(): WebViewProps {
  if (mockWebViewProps == null) throw new Error('WebView not rendered')
  return mockWebViewProps
}

// These fakes carry only the fields the component reads:

function messageEvent(data: string): WebViewMessageEvent {
  const event: unknown = { nativeEvent: { data } }
  return event as WebViewMessageEvent
}

function openWindowEvent(targetUrl: string): WebViewOpenWindowEvent {
  const event: unknown = { nativeEvent: { targetUrl } }
  return event as WebViewOpenWindowEvent
}

function terminatedEvent(): WebViewTerminatedEvent {
  const event: unknown = { nativeEvent: {} }
  return event as WebViewTerminatedEvent
}

function loadRequest(
  url: string,
  navigationType: string,
  isTopFrame: boolean
): ShouldStartLoadRequest {
  const request: unknown = { url, navigationType, isTopFrame }
  return request as ShouldStartLoadRequest
}
