import * as React from 'react'
import {
  Keyboard,
  type LayoutChangeEvent,
  Platform,
  StyleSheet,
  View
} from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import RNFS from 'react-native-fs'
import { useKeyboardHandler } from 'react-native-keyboard-controller'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'
import Share, { type ShareOptions } from 'react-native-share'
import { sprintf } from 'sprintf-js'

import {
  LogsClockError,
  type MultiLogOutput,
  sendLogs
} from '../../actions/LogActions'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { config } from '../../theme/appConfig'
import { useSelector } from '../../types/reactRedux'
import { ModalButtons } from '../buttons/ModalButtons'
import { AlertCardUi4 } from '../cards/AlertCard'
import { WarningCard } from '../cards/WarningCard'
import { showToast } from '../services/AirshipInstance'
import { Paragraph } from '../themed/EdgeText'
import { ModalFilledTextInput } from '../themed/FilledTextInput'
import { EdgeModal } from './EdgeModal'
interface Props {
  bridge: AirshipBridge<void>
  logs: MultiLogOutput
}

const SENSITIVE_KEY_REGEX =
  /"(?:allKeys|displayPrivateSeed|displayPublicSeed|otpKey|loginKey|recoveryKey|dataKey|syncKey)\\*"/

export const LogsModal: React.FC<Props> = props => {
  const { bridge, logs } = props
  const [userMessage, setUserMessage] = React.useState('')
  const [isKeyboardVisible, setKeyboardVisible] = React.useState(false)
  const account = useSelector(state => state.core.account)

  React.useEffect(() => {
    const keyboardDidShowListener = Keyboard.addListener(
      'keyboardDidShow',
      () => {
        setKeyboardVisible(true)
      }
    )
    const keyboardDidHideListener = Keyboard.addListener(
      'keyboardDidHide',
      () => {
        setKeyboardVisible(false)
      }
    )

    return () => {
      keyboardDidShowListener.remove()
      keyboardDidHideListener.remove()
    }
  }, [])

  const isDangerous = React.useMemo(() => {
    return (
      SENSITIVE_KEY_REGEX.test(logs.activity.data) ||
      SENSITIVE_KEY_REGEX.test(logs.info.data)
    )
  }, [logs])

  const handleSave = async (): Promise<void> => {
    logs.info.userMessage = userMessage
    logs.activity.userMessage = userMessage

    const payload = JSON.stringify(logs, null, 2)
    const username = logs.info.loggedInUser?.userName ?? ''
    const dir =
      Platform.OS === 'android'
        ? RNFS.ExternalCachesDirectoryPath
        : RNFS.DocumentDirectoryPath
    const path = `${dir}/edge-log-${username}.json`.replace('-.json', '.json')

    const shareOptions: ShareOptions = {
      title: lstrings.settings_button_export_logs,
      subject: lstrings.settings_button_export_logs,
      message: lstrings.settings_button_export_logs,
      urls: [`file://${path}`],
      type: 'application/json',
      failOnCancel: false
    }

    await RNFS.writeFile(path, payload, 'utf8')
    await Share.open(shareOptions)
    bridge.resolve()
  }

  const handleSend = async (): Promise<void> => {
    logs.info.userMessage = userMessage
    logs.activity.userMessage = userMessage

    const underDuress = account.isDuressAccount

    await Promise.all([
      sendLogs(logs.activity, underDuress).catch((error: unknown) => {
        if (error instanceof LogsClockError) throw error
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(
          `${lstrings.settings_modal_send_logs_failure} activity logs code ${message}`
        )
      }),
      sendLogs(logs.info, underDuress).catch((error: unknown) => {
        if (error instanceof LogsClockError) throw error
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(
          `${lstrings.settings_modal_send_logs_failure} info logs code ${message}`
        )
      })
    ])
    showToast(lstrings.settings_modal_send_logs_success)
    bridge.resolve()
  }

  const handleCancel = (): void => {
    bridge.resolve(undefined)
  }

  return (
    <EdgeModal
      bridge={bridge}
      onCancel={handleCancel}
      title={lstrings.settings_button_export_logs}
      scroll
    >
      {isDangerous ? (
        <WarningCard
          key="warning"
          title={lstrings.string_warning}
          footer={lstrings.settings_modal_send_unsafe}
          marginRem={0.5}
        />
      ) : Platform.OS === 'android' ? (
        <KeyboardCollapse>
          <Paragraph>
            {lstrings.settings_modal_export_logs_directions}
          </Paragraph>
        </KeyboardCollapse>
      ) : isKeyboardVisible ? null : (
        <Paragraph>{lstrings.settings_modal_export_logs_directions}</Paragraph>
      )}
      <AlertCardUi4
        title={lstrings.settings_modal_export_logs_warning}
        type="warning"
      />
      <ModalFilledTextInput
        allowDictation
        autoCorrect
        autoFocus={false}
        placeholder={lstrings.settings_modal_send_logs_label}
        maxLength={1000}
        onChangeText={setUserMessage}
        returnKeyType="done"
        value={userMessage}
      />
      <ModalButtons
        primary={{
          label: sprintf(lstrings.send_to_1s, config.appName),
          onPress: handleSend,
          disabled: isDangerous
        }}
        secondary={{ label: lstrings.save, onPress: handleSave }}
      />
    </EdgeModal>
  )
}

/**
 * Makes room for the keyboard on Android. Its content goes and comes back
 * with the keyboard, frame by frame like a modal's foot, so what is below it
 * moves along.
 *
 * Not for iPhone: the Airship layer moves a modal there with a layout
 * animation, which any other layout change cuts short.
 */
const KeyboardCollapse: React.FC<{ children: React.ReactNode }> = props => {
  const { children } = props
  const [height, setHeight] = React.useState<number>()

  const progress = useSharedValue(Keyboard.isVisible() ? 1 : 0)
  // An open keyboard can change height, as for emoji, and report its progress
  // all over again. The content stays away until the keyboard closes:
  const isHeld = useSharedValue(Keyboard.isVisible())
  useKeyboardHandler(
    {
      onStart(event) {
        'worklet'
        if (event.progress === 0) isHeld.value = false
      },
      onMove(event) {
        'worklet'
        if (isHeld.value) return
        progress.value = Math.min(1, Math.max(0, event.progress))
      },
      onEnd(event) {
        'worklet'
        isHeld.value = event.progress > 0
        progress.value = isHeld.value ? 1 : 0
      }
    },
    []
  )

  const boxStyle = useAnimatedStyle(() => {
    const shown = 1 - progress.value
    return height == null
      ? { opacity: shown }
      : { height: height * shown, opacity: shown }
  }, [height])

  const handleLayout = useHandler((event: LayoutChangeEvent) => {
    setHeight(event.nativeEvent.layout.height)
  })

  return (
    <Animated.View
      style={[
        styles.collapse,
        height == null ? undefined : { height },
        boxStyle
      ]}
      testID="keyboardCollapse"
    >
      <View
        style={height == null ? undefined : styles.collapseContent}
        onLayout={handleLayout}
        testID="keyboardCollapse.content"
      >
        {children}
      </View>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  collapse: {
    overflow: 'hidden'
  },
  // Out of the flow, or a closing box would squeeze it, and it would measure
  // smaller and smaller until nothing is left to come back to:
  collapseContent: {
    left: 0,
    position: 'absolute',
    right: 0,
    top: 0
  }
})
