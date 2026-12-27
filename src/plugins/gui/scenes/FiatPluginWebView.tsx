import { useNavigation } from '@react-navigation/native'
import * as React from 'react'
import { WebView, type WebViewNavigation } from 'react-native-webview'
import type { WebViewErrorEvent } from 'react-native-webview/lib/WebViewTypes'

import { SceneWrapper } from '../../../components/common/SceneWrapper'
import { showError } from '../../../components/services/AirshipInstance'
import { useHandler } from '../../../hooks/useHandler'
import type { BuySellTabSceneProps } from '../../../types/routerTypes'
import { logUrl, stripUrlQuery } from '../../../util/stripUrlQuery'

export interface FiatPluginOpenWebViewParams {
  url: string
  injectedJs?: string
  onClose: (() => boolean) | (() => void)
  onMessage?: (message: string, injectJs: (js: string) => void) => void
  onUrlChange?: (url: string) => void | Promise<void>
}

interface Props extends BuySellTabSceneProps<'guiPluginWebView'> {}

export const FiatPluginWebViewComponent: React.FC<Props> = props => {
  const { route } = props
  const { injectedJs, onClose, onMessage, onUrlChange, url } = route.params
  const navigation = useNavigation()

  const webViewRef = React.useRef<WebView>(null)

  const handleNavigationStateChange = useHandler((event: WebViewNavigation) => {
    logUrl('FiatPluginWebView navigation', event.url)
    if (onUrlChange != null) {
      const p = onUrlChange(event.url)
      p?.catch((error: unknown) => {
        showError(error)
      })
    }
  })

  // Without a handler, the WebView logs the whole event, URL query included.
  const handleError = useHandler((event: WebViewErrorEvent) => {
    const { code, description, url: failedUrl } = event.nativeEvent
    console.warn(
      `FiatPluginWebView failed to load ${stripUrlQuery(failedUrl)}: ` +
        `${code} ${description}`
    )
  })

  const injectJs = (js: string): void => {
    if (webViewRef.current != null) webViewRef.current.injectJavaScript(js)
  }

  const handleMessage = useHandler(event => {
    const { data } = event.nativeEvent
    if (onMessage != null) onMessage(data, injectJs)
  })

  React.useEffect(
    () =>
      navigation.addListener('beforeRemove', event => {
        if (onClose != null) {
          if (onClose() === false) event.preventDefault()
        }
      }),
    [navigation, onClose]
  )

  return (
    <SceneWrapper hasTabs avoidKeyboard>
      <WebView
        allowUniversalAccessFromFileURLs
        geolocationEnabled
        javaScriptEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        ref={webViewRef}
        scalesPageToFit
        source={{ uri: url }}
        onError={handleError}
        onMessage={handleMessage}
        onNavigationStateChange={handleNavigationStateChange}
        injectedJavaScriptBeforeContentLoaded={injectedJs}
      />
    </SceneWrapper>
  )
}
