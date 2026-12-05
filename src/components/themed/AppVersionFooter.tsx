import * as React from 'react'
import { Platform, View } from 'react-native'
import { getBuildNumber, getVersion } from 'react-native-device-info'

import { lstrings } from '../../locales/strings'
import { isMaestro } from '../../util/maestro'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { EdgeText } from './EdgeText'

const buildNumber = getBuildNumber()
const versionNumber = getVersion()

// Proper nouns, so these stay unlocalized:
const platformName = Platform.OS === 'ios' ? 'iOS' : 'Android'

/**
 * The app version, build number and platform, for support conversations.
 */
export const AppVersionFooter: React.FC = () => {
  const theme = useTheme()
  const styles = getStyles(theme)

  const versionText = `${lstrings.help_version} ${versionNumber}${
    isMaestro() ? '-m' : ''
  }`
  const buildText = `${lstrings.help_build} ${buildNumber}`

  return (
    <View style={styles.footer}>
      <EdgeText style={styles.text}>{versionText}</EdgeText>
      <EdgeText style={styles.text}>{buildText}</EdgeText>
      <EdgeText style={styles.text}>{platformName}</EdgeText>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  footer: {
    paddingVertical: theme.rem(0.5),
    flexDirection: 'column',
    justifyContent: 'center',
    alignItems: 'center'
  },
  text: {
    color: theme.secondaryText
  }
}))
