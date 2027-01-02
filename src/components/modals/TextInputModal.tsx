/**
 * IMPORTANT: Changes in this file MUST be synced between edge-react-gui and
 * edge-login-ui-rn! They differ on purpose in these ways:
 * - Only the app's copy has `allowDictation` and `textSizeRem`. The login UI
 *   asks for no text that needs them.
 * - In the app's copy, a multiline field keeps its focus on return, which adds
 *   a line. In the login UI, return submits.
 * - Each builds its title, message and buttons from its own repository's
 *   components.
 */

import * as React from 'react'
import { Platform, StyleSheet, View } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'

import { lstrings } from '../../locales/strings'
import { ModalButtons } from '../buttons/ModalButtons'
import { AlertCardUi4 } from '../cards/AlertCard'
import { showError } from '../services/AirshipInstance'
import { Paragraph } from '../themed/EdgeText'
import {
  type FilledTextInputReturnKeyType,
  ModalFilledTextInput
} from '../themed/FilledTextInput'
import { EdgeModal } from './EdgeModal'

interface Props {
  // Resolves to the entered string, or void if cancelled.
  bridge: AirshipBridge<string | undefined>

  // The modal will show a spinner as long as this promise is pending.
  // Returning true will dismiss the modal, but returning false or a string
  // will leave the modal up. The string will be shown as an error message.
  onSubmit?: (text: string) => Promise<boolean | string>

  // Text to show in the modal:
  title?: string
  message?: string | React.ReactNode
  initialValue?: string
  inputLabel?: string
  submitLabel?: string
  warningMessage?: string
  textSizeRem?: number

  // Adds a border:
  warning?: boolean

  // Text input options:
  allowDictation?: boolean // Defaults to 'false'
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters'
  autoFocus?: boolean
  autoCorrect?: boolean
  keyboardType?:
    | 'default'
    | 'number-pad'
    | 'decimal-pad'
    | 'numeric'
    | 'email-address'
    | 'phone-pad'
  multiline?: boolean
  maxLength?: number
  returnKeyType?: FilledTextInputReturnKeyType
  secureTextEntry?: boolean
}

export const TextInputModal: React.FC<Props> = props => {
  const {
    allowDictation,
    autoCapitalize,
    autoFocus = true,
    autoCorrect,
    bridge,
    initialValue = '',
    inputLabel,
    keyboardType,
    message,
    onSubmit,
    returnKeyType,
    secureTextEntry,
    multiline = false,
    submitLabel = lstrings.submit,
    textSizeRem,
    title,
    maxLength,
    warning,
    warningMessage
  } = props

  const [errorMessage, setErrorMessage] = React.useState<string | undefined>()
  const [text, setText] = React.useState(initialValue)

  const handleChangeText = (text: string): void => {
    setText(text)
    setErrorMessage(undefined)
  }

  const handleSubmit = (): void => {
    if (onSubmit == null) {
      bridge.resolve(text)
      return
    }
    onSubmit(text).then(
      result => {
        if (typeof result === 'string') {
          setErrorMessage(result)
        } else if (result) {
          bridge.resolve(text)
        }
      },
      (error: unknown) => {
        showError(error)
      }
    )
  }

  return (
    <EdgeModal
      warning={warning}
      bridge={bridge}
      title={title}
      onCancel={() => {
        bridge.resolve(undefined)
      }}
    >
      <View
        style={[styles.innerView, multiline ? styles.fullHeight : undefined]}
      >
        {typeof message === 'string' ? (
          <Paragraph>{message}</Paragraph>
        ) : (
          <>{message}</>
        )}
        {warningMessage != null ? (
          <AlertCardUi4
            type="warning"
            title={lstrings.string_warning}
            body={warningMessage}
            marginRem={0.5}
          />
        ) : null}
        <ModalFilledTextInput
          testID="textInputModal"
          // Text input props:
          allowDictation={allowDictation}
          autoCapitalize={autoCapitalize}
          autoFocus={autoFocus}
          autoCorrect={autoCorrect}
          keyboardType={keyboardType}
          placeholder={inputLabel}
          returnKeyType={
            multiline
              ? Platform.OS === 'ios'
                ? undefined
                : 'none'
              : returnKeyType
          }
          secureTextEntry={secureTextEntry}
          multiline={multiline}
          // Our props:
          error={errorMessage}
          onChangeText={handleChangeText}
          onSubmitEditing={multiline ? undefined : handleSubmit}
          textsizeRem={textSizeRem}
          value={text}
          maxLength={maxLength}
          blurOnSubmit={multiline ? false : undefined}
        />
        <ModalButtons primary={{ label: submitLabel, onPress: handleSubmit }} />
      </View>
    </EdgeModal>
  )
}

const styles = StyleSheet.create({
  innerView: {
    flexShrink: 1
  },
  fullHeight: {
    flexGrow: 1
  }
})
