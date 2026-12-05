import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'
import { Linking } from 'react-native'
import { WebView } from 'react-native-webview'

import { LiveChatModal } from '../../components/modals/LiveChatModal'
import { lstrings } from '../../locales/strings'
import { config } from '../../theme/appConfig'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'

const renderModal = (): {
  rendered: ReturnType<typeof render>
  resolve: jest.Mock
} => {
  const resolve = jest.fn()
  const bridge = { ...fakeAirshipBridge, resolve }
  const rendered = render(
    <FakeProviders>
      <LiveChatModal bridge={bridge} appId="ourx4xix" />
    </FakeProviders>
  )
  return { rendered, resolve }
}

/** The handlers LiveChatModal passes to the (mocked) WebView. */
interface WebViewHandlers {
  onMessage: (event: { nativeEvent: { data: string } }) => void
  onOpenWindow: (event: { nativeEvent: { targetUrl: string } }) => void
  onShouldStartLoadWithRequest: (request: {
    url: string
    isTopFrame: boolean
    navigationType: string
  }) => boolean
}

const webViewProps = (rendered: ReturnType<typeof render>): WebViewHandlers =>
  rendered.UNSAFE_getByType(WebView).props as WebViewHandlers

const sendMessage = (
  rendered: ReturnType<typeof render>,
  type: string
): void => {
  act(() => {
    webViewProps(rendered).onMessage({
      nativeEvent: { data: JSON.stringify({ type }) }
    })
  })
}

describe('LiveChatModal', () => {
  let openURL: jest.SpiedFunction<typeof Linking.openURL>

  beforeEach(() => {
    // Linking is already a mock in the test setup, so clear earlier calls:
    openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true)
    openURL.mockClear()
    jest.spyOn(Linking, 'canOpenURL').mockResolvedValue(true)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('should render while loading', () => {
    const { rendered } = renderModal()
    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('closes when the Messenger hides after opening', () => {
    const { rendered, resolve } = renderModal()
    sendMessage(rendered, 'show')
    sendMessage(rendered, 'hide')
    expect(resolve).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('ignores a hide before the Messenger opens', () => {
    const { rendered, resolve } = renderModal()
    sendMessage(rendered, 'hide')
    sendMessage(rendered, 'junk')
    expect(resolve).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('opens outbound links on the device and keeps the chat', () => {
    const { rendered } = renderModal()
    const { onShouldStartLoadWithRequest } = webViewProps(rendered)

    expect(
      onShouldStartLoadWithRequest({
        url: 'https://edge.app/',
        isTopFrame: true,
        navigationType: 'click'
      })
    ).toBe(false)
    expect(openURL).toHaveBeenCalledWith('https://edge.app/')

    expect(
      onShouldStartLoadWithRequest({
        url: 'edge://pay',
        isTopFrame: true,
        navigationType: 'click'
      })
    ).toBe(false)
    expect(
      onShouldStartLoadWithRequest({
        url: 'https://support.edge.app/edge-live-chat',
        isTopFrame: true,
        navigationType: 'other'
      })
    ).toBe(true)
    expect(openURL).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('filters new-window requests by scheme', () => {
    const { rendered } = renderModal()
    const { onOpenWindow } = webViewProps(rendered)

    onOpenWindow({ nativeEvent: { targetUrl: 'edge://pay' } })
    expect(openURL).not.toHaveBeenCalled()

    onOpenWindow({ nativeEvent: { targetUrl: 'https://edge.app/' } })
    expect(openURL).toHaveBeenCalledWith('https://edge.app/')
    rendered.unmount()
  })

  it('shows an error with a browser fallback, and recovers on show', () => {
    const { rendered } = renderModal()
    sendMessage(rendered, 'error')
    expect(rendered.getByText(lstrings.live_chat_load_error)).toBeTruthy()
    expect(rendered.getByText(lstrings.live_chat_open_in_browser)).toBeTruthy()

    sendMessage(rendered, 'show')
    expect(rendered.queryByText(lstrings.live_chat_load_error)).toBeNull()
    expect(rendered.queryByText(lstrings.live_chat_open_in_browser)).toBeNull()
    rendered.unmount()
  })

  it('opens the chat site in the browser from the error state', async () => {
    const { rendered, resolve } = renderModal()
    sendMessage(rendered, 'error')
    await act(async () => {
      fireEvent.press(rendered.getByText(lstrings.live_chat_open_in_browser))
    })
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(openURL).toHaveBeenCalledWith(config.supportChatSite)
    rendered.unmount()
  })

  it('hides the browser fallback without a chat site', () => {
    const { supportChatSite } = config
    config.supportChatSite = undefined
    try {
      const { rendered } = renderModal()
      sendMessage(rendered, 'error')
      expect(rendered.getByText(lstrings.live_chat_load_error)).toBeTruthy()
      expect(
        rendered.queryByText(lstrings.live_chat_open_in_browser)
      ).toBeNull()
      rendered.unmount()
    } finally {
      config.supportChatSite = supportChatSite
    }
  })
})
