/**
 * IMPORTANT: Changes in this file MUST be synced between edge-react-gui and
 * edge-login-ui-rn!
 */

import DateTimePicker, {
  type DateTimePickerEvent
} from '@react-native-community/datetimepicker'
import * as React from 'react'
import { Appearance, Platform, type TextStyle } from 'react-native'
import { type AirshipBridge, AirshipModal } from 'react-native-airship'

import { lstrings } from '../../locales/strings'
import { EdgeTouchableOpacity } from '../common/EdgeTouchableOpacity'
import { type ThemeProps, withTheme } from '../services/ThemeContext'
import { UnscaledText } from '../text/UnscaledText'

export interface Props {
  /** Resolves to `undefined` when the user closes the modal without choosing. */
  bridge: AirshipBridge<Date | undefined>
  initialValue: Date
}

interface State {
  darkMode: boolean
  date: Date
}

/**
 * Shows the native iOS date picker inside a modal.
 */
export class DateModalIos extends React.Component<Props & ThemeProps, State> {
  subscription: { remove: () => void } | undefined

  constructor(props: Props & ThemeProps) {
    super(props)
    this.state = {
      darkMode: Appearance.getColorScheme() === 'dark',
      date: props.initialValue
    }
  }

  componentDidMount(): void {
    this.subscription = Appearance.addChangeListener(({ colorScheme }) => {
      this.setState({ darkMode: colorScheme === 'dark' })
    })
  }

  componentWillUnmount(): void {
    if (this.subscription != null) this.subscription.remove()
  }

  /**
   * Wrap the data picker component in an Airship modal.
   * This modal doesn't use the normal theme colors,
   * since the native component inside uses its own phone-based colors.
   */
  render(): React.ReactElement {
    const { bridge, theme } = this.props
    const { darkMode, date } = this.state

    const textStyle: TextStyle = {
      color: darkMode ? theme.dateModalTextDark : theme.dateModalTextLight,
      fontSize: theme.rem(1),
      textAlign: 'right',
      paddingHorizontal: theme.rem(1),
      paddingVertical: theme.rem(0.5)
    }

    return (
      <AirshipModal
        bridge={bridge}
        onCancel={this.handleCancel}
        borderRadius={0}
        backgroundColor={
          darkMode
            ? theme.dateModalBackgroundDark
            : theme.dateModalBackgroundLight
        }
      >
        <EdgeTouchableOpacity onPress={this.handleDone}>
          <UnscaledText style={textStyle}>
            {lstrings.string_done_cap}
          </UnscaledText>
        </EdgeTouchableOpacity>
        <DateTimePicker
          display="spinner"
          mode="date"
          onChange={this.handleChange}
          value={date}
        />
      </AirshipModal>
    )
  }

  handleCancel = (): void => {
    this.props.bridge.resolve(undefined)
  }

  handleChange = (_event: unknown, date?: Date): void => {
    if (date == null) return
    this.setState({ date })
  }

  handleDone = (): void => {
    this.props.bridge.resolve(this.state.date)
  }
}

/**
 * Displays the native Android date picker modal,
 * using the Airship system to manage its lifetime.
 */
export const DateModalAndroid: React.FC<Props> = props => {
  const { bridge, initialValue } = props

  return (
    <DateTimePicker
      mode="date"
      onChange={(event: DateTimePickerEvent, date?: Date) => {
        // A dismissed picker still sends the date it opened with:
        bridge.resolve(event.type === 'set' ? date : undefined)
        bridge.remove()
      }}
      value={initialValue}
    />
  )
}

export const DateModal =
  Platform.OS === 'android' ? DateModalAndroid : withTheme(DateModalIos)
