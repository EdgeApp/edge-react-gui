import * as React from 'react'
import {
  Image,
  Keyboard,
  Linking,
  Platform,
  useWindowDimensions,
  View
} from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import { getBuildNumber, getVersion } from 'react-native-device-info'
import { useKeyboardHandler } from 'react-native-keyboard-controller'
import { runOnJS } from 'react-native-worklets'
import { sprintf } from 'sprintf-js'

import { Fontello } from '../../assets/vector'
import { useHandler } from '../../hooks/useHandler'
import { useWatch } from '../../hooks/useWatch'
import { lstrings } from '../../locales/strings'
import { config } from '../../theme/appConfig'
import { useSelector } from '../../types/reactRedux'
import type { NavigationBase } from '../../types/routerTypes'
import { isMaestro } from '../../util/maestro'
import { openBrowserUri } from '../../util/WebUtils'
import { IntercomMessenger } from '../common/IntercomMessenger'
import { ChatBubblesIcon } from '../icons/ThemedIcons'
import { Airship } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { EdgeText } from '../themed/EdgeText'
import { ModalTitle } from '../themed/ModalParts'
import { SelectableRow } from '../themed/SelectableRow'
import { EdgeModal } from './EdgeModal'

const buildNumber = getBuildNumber()
const versionNumber = getVersion()

/** Share of the window height the chat takes, before the keyboard opens. */
const CHAT_HEIGHT_RATIO = 0.75

export async function showHelpModal(navigation: NavigationBase): Promise<void> {
  await Airship.show(bridge => (
    <HelpModal bridge={bridge} navigation={navigation} />
  ))
}

interface Props {
  bridge: AirshipBridge<void>
  navigation: NavigationBase
}

export const HelpModal: React.FC<Props> = (props: Props) => {
  const { bridge, navigation } = props
  const theme = useTheme()
  const { height: windowHeight } = useWindowDimensions()

  const [isChatOpen, setIsChatOpen] = React.useState(false)
  const [isKeyboardOpen, setIsKeyboardOpen] = React.useState(false)

  const account = useSelector(state => state.core.account)
  const loggedIn = useWatch(account, 'loggedIn')

  const { intercom, supportChatSite } = config
  const chatHeightStyle = React.useMemo(
    () => ({ height: windowHeight * CHAT_HEIGHT_RATIO }),
    [windowHeight]
  )

  const handleClose = useHandler(() => {
    bridge.resolve()
  })

  const handleLiveChatPress = useHandler(async () => {
    if (intercom != null) {
      setIsChatOpen(true)
      return
    }
    if (supportChatSite == null) return
    await openBrowserUri(supportChatSite)
  })

  const handleCloseChat = useHandler(() => {
    setIsChatOpen(false)
  })

  const handleSitePress = useHandler(async (title: string, uri: string) => {
    if (loggedIn) {
      navigation.navigate('webView', { title, uri })
      Airship.clear()
    } else {
      // Just open in a browser since we don't all the features of a full
      // logged-in scene:
      await openBrowserUri(uri)
    }
  })

  React.useEffect(() => {
    Keyboard.dismiss()
  }, [])

  // The chat's message box needs the room the footer takes:
  useKeyboardHandler(
    {
      onStart(event) {
        'worklet'
        runOnJS(setIsKeyboardOpen)(event.progress === 1)
      }
    },
    []
  )

  const styles = getStyles(theme)
  const versionText = `${lstrings.help_version} ${versionNumber}${
    isMaestro() ? '-m' : ''
  }`
  const buildText = `${lstrings.help_build} ${buildNumber}`
  const helpModalTitle = sprintf(
    lstrings.help_modal_title_thanks,
    config.appName
  )
  const helpOfficialSiteText = sprintf(
    lstrings.help_official_site_text,
    config.appName
  )

  const footer = (
    <View style={styles.footer}>
      <EdgeText style={styles.version}>{versionText}</EdgeText>
      <EdgeText style={styles.version}>{buildText}</EdgeText>
    </View>
  )

  if (isChatOpen && intercom != null) {
    return (
      <EdgeModal
        bridge={bridge}
        title={lstrings.help_live_chat}
        onCancel={handleClose}
      >
        <View style={[styles.chat, chatHeightStyle]}>
          <View
            style={
              Platform.OS === 'ios'
                ? [styles.chatFrame, chatHeightStyle]
                : styles.chatFill
            }
            testID="help-chat-frame"
          >
            <IntercomMessenger
              appId={intercom.appId}
              baseUrl={intercom.baseUrl}
              onClose={handleCloseChat}
            />
          </View>
        </View>
        {isKeyboardOpen ? null : footer}
      </EdgeModal>
    )
  }

  return (
    <EdgeModal
      bridge={bridge}
      title={
        <View style={styles.titleContainer}>
          <Image
            source={theme.primaryLogo}
            style={styles.logo}
            resizeMode="contain"
          />
          <ModalTitle center>{helpModalTitle}</ModalTitle>
        </View>
      }
      onCancel={handleClose}
      scroll
    >
      <SelectableRow
        icon={
          <Fontello
            name="help_idea"
            color={theme.iconTappable}
            size={theme.rem(1.5)}
          />
        }
        title={lstrings.help_faq}
        subTitle={lstrings.help_faq_text}
        onPress={async () => {
          await handleSitePress(lstrings.help_faq, config.knowledgeBase)
        }}
      />

      {intercom == null && supportChatSite == null ? null : (
        <SelectableRow
          icon={
            <ChatBubblesIcon color={theme.iconTappable} size={theme.rem(1.5)} />
          }
          title={lstrings.help_live_chat}
          subTitle={lstrings.help_live_chat_text}
          onPress={handleLiveChatPress}
        />
      )}

      <SelectableRow
        icon={
          <Fontello
            name="help_call"
            color={theme.iconTappable}
            size={theme.rem(1.5)}
          />
        }
        title={lstrings.help_call_agent}
        subTitle={lstrings.help_call_agent_text}
        onPress={async () => await Linking.openURL(`tel:${config.phoneNumber}`)}
      />

      <SelectableRow
        icon={
          <Fontello
            name="globe"
            color={theme.iconTappable}
            size={theme.rem(1.5)}
          />
        }
        title={lstrings.help_official_site}
        subTitle={helpOfficialSiteText}
        onPress={async () => {
          await handleSitePress(helpOfficialSiteText, config.website)
        }}
      />
      {footer}
    </EdgeModal>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  titleContainer: {
    flexGrow: 1,
    flexDirection: 'column',
    justifyContent: 'center',
    alignItems: 'center',
    marginVertical: theme.rem(0.25)
  },
  logo: {
    height: theme.rem(2.25),
    marginVertical: theme.rem(0.5)
  },
  chat: {
    flexShrink: 1
  },
  // The WebView keeps its full height while the keyboard shrinks the modal,
  // since WebKit measures the keyboard overlap once against the frame it has
  // when the keyboard opens. A frame that resized afterwards would leave the
  // messenger sized for a stale overlap, with a gap above the keyboard:
  chatFrame: {
    left: 0,
    position: 'absolute',
    right: 0,
    top: 0
  },
  // Android WebViews leave the keyboard to the app, so the messenger
  // shrinks with the modal to keep its message box above the keyboard:
  chatFill: {
    bottom: 0,
    left: 0,
    position: 'absolute',
    right: 0,
    top: 0
  },
  footer: {
    flexShrink: 0,
    marginTop: theme.rem(0),
    paddingVertical: theme.rem(0.5),
    flexDirection: 'column',
    justifyContent: 'center',
    alignItems: 'center'
  },
  version: {
    color: theme.secondaryText
  }
}))
