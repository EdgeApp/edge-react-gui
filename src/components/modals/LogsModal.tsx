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
  const account = useSelector(state => state.core.account)

  // The directions make room for the keyboard. They go and come back with it,
  // frame by frame like the sheet's foot, so what is below them moves along:
  const progress = useSharedValue(Keyboard.isVisible() ? 1 : 0)
  // An open keyboard can change height, as for emoji, and an iPhone then
  // reports its progress all over again. They stay away until it closes:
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
  const directionsHeight = useSharedValue<number | undefined>(undefined)
  const directionsStyle = useAnimatedStyle(() => {
    const shown = 1 - progress.value
    return {
      height:
        directionsHeight.value == null
          ? undefined
          : directionsHeight.value * shown,
      opacity: shown
    }
  })
  const handleDirectionsLayout = useHandler((event: LayoutChangeEvent) => {
    directionsHeight.value = event.nativeEvent.layout.height
  })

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
      ) : (
        <Animated.View
          style={[styles.directions, directionsStyle]}
          testID="logsDirections"
        >
          <View
            style={styles.directionsText}
            onLayout={handleDirectionsLayout}
            testID="logsDirections.text"
          >
            <Paragraph>
              {lstrings.settings_modal_export_logs_directions}
            </Paragraph>
          </View>
        </Animated.View>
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

const styles = StyleSheet.create({
  directions: {
    overflow: 'hidden'
  },
  directionsText: {
    // Keep the whole height while the box around it closes:
    flexShrink: 0
  }
})
