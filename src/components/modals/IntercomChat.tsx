import { asJSON, asMaybe } from 'cleaners'
import * as React from 'react'
import {
  ActivityIndicator,
  Linking,
  Platform,
  useWindowDimensions,
  View
} from 'react-native'
import { WebView } from 'react-native-webview'
import type {
  ShouldStartLoadRequest,
  WebViewMessageEvent,
  WebViewOpenWindowEvent
} from 'react-native-webview/lib/WebViewTypes'

import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import {
  asIntercomEvent,
  getIntercomNavigationAction,
  makeIntercomHtml
} from '../../util/intercomHtml'
import { ModalButtons } from '../buttons/ModalButtons'
import { showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { EdgeText } from '../themed/EdgeText'

interface Props {
  /** The Intercom workspace to chat with. */
  appId: string

  /** The page origin the Messenger runs on, trusted by the workspace. */
  baseUrl: string

  /** The user left the chat, from the Messenger's own close button. */
  onHide: () => void
}

type ChatStatus = 'loading' | 'shown' | 'error'

const asIntercomMessage = asMaybe(asJSON(asIntercomEvent))

/**
 * Hosts the Intercom Messenger in a WebView, opened straight to the chat.
 */
export const IntercomChat: React.FC<Props> = props => {
  const { appId, baseUrl, onHide } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const { height } = useWindowDimensions()

  const [status, setStatus] = React.useState<ChatStatus>('loading')
  const [attempt, setAttempt] = React.useState(0)

  const source = React.useMemo(
    () => ({ html: makeIntercomHtml(appId), baseUrl }),
    [appId, baseUrl]
  )
  const containerStyle = React.useMemo(
    () => [styles.container, { height: height * 0.7 }],
    [height, styles.container]
  )

  const handleMessage = useHandler((event: WebViewMessageEvent) => {
    const message = asIntercomMessage(event.nativeEvent.data)
    if (message == null) return
    if (message.type === 'show') setStatus('shown')
    if (message.type === 'error') setStatus('error')
    // Ignore a stray `hide` while the Messenger boots:
    if (message.type === 'hide' && status === 'shown') onHide()
  })

  const handleShouldStartLoad = useHandler(
    (event: ShouldStartLoadRequest): boolean => {
      const action = getIntercomNavigationAction({
        url: event.url,
        baseUrl,
        isTopFrame: event.isTopFrame,
        navigationType: event.navigationType,
        platform: Platform.OS
      })
      if (action === 'external') openExternal(event.url)
      return action === 'allow'
    }
  )

  // WebKit opens no second window, so new windows always go to the browser:
  const handleOpenWindow = useHandler((event: WebViewOpenWindowEvent) => {
    const { targetUrl } = event.nativeEvent
    if (targetUrl !== 'about:blank') openExternal(targetUrl)
  })

  // The web content process can die under memory pressure, leaving a blank
  // view behind:
  const handleProcessGone = useHandler(() => {
    setStatus('error')
  })

  const handleRetry = useHandler(() => {
    setStatus('loading')
    setAttempt(attempt + 1)
  })

  if (status === 'error') {
    return (
      <View style={styles.errorContainer} testID="intercomChatError">
        <EdgeText style={styles.errorText} numberOfLines={0}>
          {lstrings.help_live_chat_error}
        </EdgeText>
        <ModalButtons
          primary={{
            label: lstrings.help_live_chat_retry,
            onPress: handleRetry
          }}
          secondary={{ label: lstrings.help_live_chat_back, onPress: onHide }}
        />
      </View>
    )
  }

  return (
    <View style={containerStyle} testID="intercomChat">
      <WebView
        key={attempt}
        allowsInlineMediaPlayback
        domStorageEnabled
        originWhitelist={['*']}
        source={source}
        style={styles.webView}
        onContentProcessDidTerminate={handleProcessGone}
        onMessage={handleMessage}
        onOpenWindow={handleOpenWindow}
        onRenderProcessGone={handleProcessGone}
        onShouldStartLoadWithRequest={handleShouldStartLoad}
      />
      {status !== 'loading' ? null : (
        <View style={styles.spinner} pointerEvents="none">
          <ActivityIndicator color={theme.iconTappable} size="large" />
        </View>
      )}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  container: {
    flexShrink: 1,
    marginHorizontal: theme.rem(0.5),
    borderRadius: theme.rem(0.5),
    overflow: 'hidden'
  },
  webView: {
    flex: 1,
    backgroundColor: 'transparent'
  },
  spinner: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center'
  },
  errorContainer: {
    paddingVertical: theme.rem(1)
  },
  errorText: {
    marginHorizontal: theme.rem(1),
    marginBottom: theme.rem(1),
    textAlign: 'center'
  }
}))

function openExternal(url: string): void {
  Linking.openURL(url).catch((error: unknown) => {
    showError(error)
  })
}
