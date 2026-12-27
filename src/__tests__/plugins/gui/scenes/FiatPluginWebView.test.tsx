import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { render } from '@testing-library/react-native'
import * as React from 'react'
import { WebView } from 'react-native-webview'

import { showError } from '../../../../components/services/AirshipInstance'
import { FiatPluginWebViewComponent } from '../../../../plugins/gui/scenes/FiatPluginWebView'
import { FakeProviders } from '../../../../util/fake/FakeProviders'
import { fakeBuyTabSceneProps } from '../../../../util/fake/fakeSceneProps'
import { flushPromises } from '../../../../util/fake/flushPromises'

jest.mock('../../../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>(
    '../../../../components/services/AirshipInstance'
  ),
  showError: jest.fn()
}))

describe('FiatPluginWebView', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('logs a page that fails to load without its URL query', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const rendered = render(
      <FakeProviders>
        <FiatPluginWebViewComponent
          {...fakeBuyTabSceneProps('guiPluginWebView', {
            url: 'https://a.com/widget?apiKey=secret',
            onClose: () => {}
          })}
        />
      </FakeProviders>
    )

    rendered.UNSAFE_getByType(WebView).props.onError({
      nativeEvent: {
        code: -1009,
        description: 'offline',
        url: 'https://a.com/widget?apiKey=secret'
      }
    })
    expect(warn.mock.calls).toEqual([
      [
        'FiatPluginWebView failed to load https://a.com/widget?<redacted>: -1009 offline'
      ]
    ])
    rendered.unmount()
  })

  it('passes the whole URL to the plugin and shows its error', async () => {
    const onUrlChange = jest.fn(async (_url: string) => {
      throw new Error('bad order')
    })
    const url = 'https://a.com/done?orderId=1'
    const rendered = render(
      <FakeProviders>
        <FiatPluginWebViewComponent
          {...fakeBuyTabSceneProps('guiPluginWebView', {
            url: 'https://a.com/widget',
            onClose: () => {},
            onUrlChange
          })}
        />
      </FakeProviders>
    )

    rendered.UNSAFE_getByType(WebView).props.onNavigationStateChange({ url })
    await flushPromises()
    expect(onUrlChange).toHaveBeenCalledWith(url)
    expect(showError).toHaveBeenCalledWith(new Error('bad order'))
    rendered.unmount()
  })
})
