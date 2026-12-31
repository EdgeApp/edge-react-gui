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
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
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
import {
  DEFAULT_ANIMATION_DURATION_MS,
  EXIT_ANIMATION_DURATION_MS
} from '../common/EdgeAnim'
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

  // The directions make room for the keyboard. Their height eases to nothing
  // and back, so what is below them moves along:
  const directionsHeight = useSharedValue<number | undefined>(undefined)
  const directionsShown = useSharedValue(1)
  const directionsStyle = useAnimatedStyle(() => ({
    height:
      directionsHeight.value == null
        ? undefined
        : directionsHeight.value * directionsShown.value,
    opacity: directionsShown.value
  }))
  const handleDirectionsLayout = useHandler((event: LayoutChangeEvent) => {
    directionsHeight.value = event.nativeEvent.layout.height
  })

  const account = useSelector(state => state.core.account)

  React.useEffect(() => {
    // An iPhone says it early, so the directions start along with the sheet.
    // Android has no such event:
    const isIos = Platform.OS === 'ios'
    const showListener = Keyboard.addListener(
      isIos ? 'keyboardWillShow' : 'keyboardDidShow',
      () => {
        directionsShown.value = withTiming(0, {
          duration: EXIT_ANIMATION_DURATION_MS
        })
      }
    )
    const hideListener = Keyboard.addListener(
      isIos ? 'keyboardWillHide' : 'keyboardDidHide',
      () => {
        directionsShown.value = withTiming(1, {
          duration: DEFAULT_ANIMATION_DURATION_MS
        })
      }
    )

    return () => {
      showListener.remove()
      hideListener.remove()
    }
  }, [directionsShown])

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
