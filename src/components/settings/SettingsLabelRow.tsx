import * as React from 'react'

import { useTheme } from '../services/ThemeContext'
import { UnscaledText } from '../text/UnscaledText'
import { SettingsRow } from './SettingsRow'

interface Props {
  children?: React.ReactNode

  // Show with a dim style when set. Defaults to false:
  disabled?: boolean

  // Insert a text label after the other children when set:
  label?: string

  // An interactive text label to render on the right:
  right: string

  // Called when the user presses the row.
  // If the callback returns a promise, the row will disable itself
  // and show a spinner until the promise resolves.
  onPress?: () => void | Promise<void>

  // Lets tests and agents target the row:
  testID?: string
}

/**
 * A settings row with a smaller text on the right side.
 */
export const SettingsLabelRowComponent: React.FC<Props> = props => {
  const { children, disabled, label, right, onPress, testID } = props
  const theme = useTheme()
  const style = {
    color: disabled === true ? theme.deactivatedText : theme.textLink,
    fontFamily: theme.fontFaceDefault,
    fontSize: theme.rem(1),
    marginHorizontal: theme.rem(0.5)
  }

  const rightText = (
    <UnscaledText
      style={style}
      testID={testID == null ? undefined : `${testID}.valueText`}
    >
      {right}
    </UnscaledText>
  )
  return (
    <SettingsRow
      disabled={disabled}
      label={label}
      right={rightText}
      onPress={onPress}
      testID={testID}
    >
      {children}
    </SettingsRow>
  )
}

export const SettingsLabelRow = React.memo(SettingsLabelRowComponent)
