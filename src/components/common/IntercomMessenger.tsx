import * as React from 'react'
import { ActivityIndicator, Linking, View } from 'react-native'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import type {
  ShouldStartLoadRequest,
  WebViewOpenWindowEvent
} from 'react-native-webview/lib/WebViewTypes'

import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { config } from '../../theme/appConfig'
import {
  makeIntercomHtml,
  parseMessengerMessage,
  shouldLoadInMessenger,
  shouldOpenWindowOnDevice
} from '../../util/intercom'
import { openBrowserUri } from '../../util/WebUtils'
import { EdgeButton } from '../buttons/EdgeButton'
import { showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { EdgeText } from '../themed/EdgeText'

interface Props {
  appId: string
  /** The page the messenger loads under, on Intercom's trusted domains. */
  baseUrl: string
  /** Called when the user closes the messenger from inside it. */
  onClose: () => void
}

type MessengerStatus = 'loading' | 'ready' | 'error'

/** How long to wait for the messenger to open before showing an error. */
const LOAD_TIMEOUT_MS = 15000

/**
 * Shows the Intercom Messenger inside a WebView. Links that leave the
 * messenger open on the device.
 */
export const IntercomMessenger: React.FC<Props> = props => {
  const { appId, baseUrl, onClose } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  const [status, setStatus] = React.useState<MessengerStatus>('loading')

  const source = React.useMemo(
    () => ({ html: makeIntercomHtml(appId), baseUrl }),
    [appId, baseUrl]
  )

  const handleShouldStartLoad = useHandler(
    (request: ShouldStartLoadRequest): boolean => {
      const action = shouldLoadInMessenger(request, baseUrl)
      if (action === 'device') openOnDevice(request.url)
      return action === 'load'
    }
  )

  const handleOpenWindow = useHandler((event: WebViewOpenWindowEvent) => {
    const { targetUrl } = event.nativeEvent
    if (shouldOpenWindowOnDevice(targetUrl)) openOnDevice(targetUrl)
  })

  const handleMessage = useHandler((event: WebViewMessageEvent) => {
    const message = parseMessengerMessage(event.nativeEvent.data)
    if (message == null) return
    if (message.type === 'show') setStatus('ready')
    else if (message.type === 'hide') onClose()
    else setStatus('error')
  })

  const handleOpenBrowser = useHandler(async () => {
    if (config.supportChatSite == null) return
    await openBrowserUri(config.supportChatSite)
  })

  React.useEffect(() => {
    if (status !== 'loading') return
    const timeout = setTimeout(() => {
      setStatus('error')
    }, LOAD_TIMEOUT_MS)
    return () => {
      clearTimeout(timeout)
    }
  }, [status])

  return (
    <View style={styles.container} testID="intercom-messenger">
      <WebView
        allowsInlineMediaPlayback
        domStorageEnabled
        javaScriptEnabled
        originWhitelist={ORIGIN_WHITELIST}
        setSupportMultipleWindows
        sharedCookiesEnabled
        source={source}
        style={styles.webView}
        onMessage={handleMessage}
        onOpenWindow={handleOpenWindow}
        onShouldStartLoadWithRequest={handleShouldStartLoad}
      />
      {status === 'loading' ? (
        <View style={styles.overlay} testID="intercom-messenger-loading">
          <ActivityIndicator color={theme.iconTappable} size="large" />
        </View>
      ) : null}
      {status === 'error' ? (
        <View style={[styles.overlay, styles.errorOverlay]}>
          <EdgeText numberOfLines={0} style={styles.errorText}>
            {lstrings.help_live_chat_error}
          </EdgeText>
          {config.supportChatSite == null ? null : (
            <EdgeButton
              label={lstrings.help_live_chat_open_browser}
              type="secondary"
              onPress={handleOpenBrowser}
            />
          )}
        </View>
      ) : null}
    </View>
  )
}

/**
 * Every navigation goes through `onShouldStartLoadWithRequest`, so let
 * all schemes reach it instead of the default http(s)-only list.
 */
const ORIGIN_WHITELIST = ['*']

const getStyles = cacheStyles((theme: Theme) => ({
  container: {
    flex: 1
  },
  webView: {
    backgroundColor: 'transparent'
  },
  overlay: {
    alignItems: 'center',
    bottom: 0,
    justifyContent: 'center',
    left: 0,
    padding: theme.rem(1),
    position: 'absolute',
    right: 0,
    top: 0
  },
  errorOverlay: {
    backgroundColor: theme.modalBackgroundNoBlur
  },
  errorText: {
    marginBottom: theme.rem(1),
    textAlign: 'center'
  }
}))

function openOnDevice(url: string): void {
  Linking.openURL(url).catch((error: unknown) => {
    showError(error)
  })
}
