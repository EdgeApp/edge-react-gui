import * as React from 'react'
import {
  ActivityIndicator,
  Linking,
  useWindowDimensions,
  View
} from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import type {
  ShouldStartLoadRequest,
  WebViewOpenWindowEvent
} from 'react-native-webview/lib/WebViewTypes'

import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { config } from '../../theme/appConfig'
import {
  asLiveChatMessage,
  getLiveChatNavAction,
  getLiveChatOpenWindowAction,
  initialLiveChatState,
  INTERCOM_CHAT_BASE_URL,
  type LiveChatMessage,
  liveChatReducer,
  makeIntercomChatHtml
} from '../../util/intercomChat'
import { openBrowserUri } from '../../util/WebUtils'
import { EdgeButton } from '../buttons/EdgeButton'
import { Airship, showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { AppVersionFooter } from '../themed/AppVersionFooter'
import { EdgeText } from '../themed/EdgeText'
import { EdgeModal } from './EdgeModal'

/** Opens the Intercom Messenger in a modal. */
export async function showLiveChatModal(appId: string): Promise<void> {
  await Airship.show(bridge => <LiveChatModal bridge={bridge} appId={appId} />)
}

interface Props {
  bridge: AirshipBridge<void>
  appId: string
}

export const LiveChatModal: React.FC<Props> = props => {
  const { bridge, appId } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const { height } = useWindowDimensions()

  const [state, dispatch] = React.useReducer(
    liveChatReducer,
    initialLiveChatState
  )

  const source = React.useMemo(
    () => ({
      html: makeIntercomChatHtml({
        appId,
        isDark: theme.isDark,
        backgroundColor: theme.modal
      }),
      baseUrl: INTERCOM_CHAT_BASE_URL
    }),
    [appId, theme.isDark, theme.modal]
  )

  // Fill the screen; the modal's own flexShrink trims it to fit:
  const containerStyle = React.useMemo(
    () => [styles.container, { height }],
    [styles.container, height]
  )

  const handleClose = useHandler(() => {
    bridge.resolve()
  })

  const openExternal = (url: string): void => {
    Linking.openURL(url).catch((error: unknown) => {
      showError(error)
    })
  }

  const handleShouldStartLoad = useHandler(
    (request: ShouldStartLoadRequest): boolean => {
      const action = getLiveChatNavAction(request)
      if (action === 'external') openExternal(request.url)
      return action === 'allow'
    }
  )

  const handleOpenWindow = useHandler((event: WebViewOpenWindowEvent) => {
    const { targetUrl } = event.nativeEvent
    if (getLiveChatOpenWindowAction(targetUrl) === 'external') {
      openExternal(targetUrl)
    }
  })

  const handleMessage = useHandler((event: WebViewMessageEvent) => {
    let message: LiveChatMessage
    try {
      message = asLiveChatMessage(event.nativeEvent.data)
    } catch {
      return
    }

    // The Messenger's own close button hides it. Ignore a hide before the
    // first show, so the modal cannot close itself while opening:
    if (message.type === 'hide') {
      if (state.hasShown) bridge.resolve()
      return
    }
    dispatch(message)
  })

  const handleOpenInBrowser = useHandler(async () => {
    if (config.supportChatSite == null) return
    bridge.resolve()
    await openBrowserUri(config.supportChatSite).catch((error: unknown) => {
      showError(error)
    })
  })

  return (
    <EdgeModal
      bridge={bridge}
      title={lstrings.help_live_chat}
      onCancel={handleClose}
      headerDragOnly
    >
      <View style={containerStyle}>
        <WebView
          style={styles.webView}
          source={source}
          originWhitelist={['*']}
          javaScriptEnabled
          domStorageEnabled
          allowsInlineMediaPlayback
          bounces={false}
          onShouldStartLoadWithRequest={handleShouldStartLoad}
          onOpenWindow={handleOpenWindow}
          onMessage={handleMessage}
        />
        {state.status === 'loading' ? (
          <View style={styles.overlay}>
            <ActivityIndicator color={theme.iconTappable} size="large" />
          </View>
        ) : null}
        {state.status === 'error' ? (
          <View style={styles.overlay}>
            <EdgeText style={styles.errorText} numberOfLines={0}>
              {lstrings.live_chat_load_error}
            </EdgeText>
            {config.supportChatSite == null ? null : (
              <EdgeButton
                label={lstrings.live_chat_open_in_browser}
                onPress={handleOpenInBrowser}
                type="secondary"
              />
            )}
          </View>
        ) : null}
      </View>
      <AppVersionFooter />
    </EdgeModal>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  container: {
    flexShrink: 1,
    marginTop: theme.rem(0.5)
  },
  webView: {
    flex: 1,
    backgroundColor: 'transparent'
  },
  overlay: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
    padding: theme.rem(1)
  },
  errorText: {
    textAlign: 'center',
    marginBottom: theme.rem(1)
  }
}))
