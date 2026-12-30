import * as React from 'react'
import { View } from 'react-native'

import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { EdgeText } from '../themed/EdgeText'

interface Props {
  icon?: React.ReactNode

  // Insert a text node after the other children when set:
  label?: string

  // Lets tests and agents target the row:
  testID?: string
}

/**
 * A blue header row in a settings scene.
 * TODO: SettingsScene needs UI4 design.
 */
export const SettingsHeaderRow: React.FC<Props> = (props: Props) => {
  const { icon, label, testID } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  return (
    <View style={styles.row} testID={testID}>
      {icon != null ? <View style={styles.padding}>{icon}</View> : undefined}
      <EdgeText style={styles.text}>{label}</EdgeText>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  row: {
    alignItems: 'center',
    flexDirection: 'row',
    margin: theme.rem(0.5)
  },

  text: {
    flexShrink: 1,
    flexGrow: 1,
    fontFamily: theme.settingsRowHeaderFont,
    fontSize: theme.rem(theme.settingsRowHeaderFontSizeRem),
    textAlign: 'left',
    color: theme.primaryText
  },

  padding: {
    paddingRight: theme.rem(0.75)
  }
}))
