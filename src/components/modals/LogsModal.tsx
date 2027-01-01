import * as React from 'react'
import { Keyboard, Platform } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import RNFS from 'react-native-fs'
import Share, { type ShareOptions } from 'react-native-share'
import { sprintf } from 'sprintf-js'

import {
  LogsClockError,
  type MultiLogOutput,
  sendLogs
} from '../../actions/LogActions'
import { lstrings } from '../../locales/strings'
import { config } from '../../theme/appConfig'
import { useSelector } from '../../types/reactRedux'
import { ModalButtons } from '../buttons/ModalButtons'
import { AlertCardUi4 } from '../cards/AlertCard'
import { WarningCard } from '../cards/WarningCard'
import { KeyboardCollapse } from '../common/KeyboardCollapse'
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
    // `KeyboardCollapse` follows the keyboard by itself there:
    if (Platform.OS === 'android') return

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

  const renderNotice = (): React.ReactElement | null => {
    if (isDangerous) {
      return (
        <WarningCard
          key="warning"
          title={lstrings.string_warning}
          footer={lstrings.settings_modal_send_unsafe}
          marginRem={0.5}
        />
      )
    }
    const directions = (
      <Paragraph>{lstrings.settings_modal_export_logs_directions}</Paragraph>
    )
    if (Platform.OS === 'android') {
      return <KeyboardCollapse>{directions}</KeyboardCollapse>
    }
    return isKeyboardVisible ? null : directions
  }

  return (
    <EdgeModal
      bridge={bridge}
      onCancel={handleCancel}
      title={lstrings.settings_button_export_logs}
      scroll
    >
      {renderNotice()}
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
