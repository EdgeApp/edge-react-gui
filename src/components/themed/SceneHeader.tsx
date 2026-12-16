import * as React from 'react'
import { View, type ViewStyle } from 'react-native'

import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { DividerLine } from './DividerLine'
import { EdgeText } from './EdgeText'

interface Props {
  children?: React.ReactNode
  style?: ViewStyle

  tertiary?: React.ReactNode
  title?: string
  underline?: boolean
  withTopMargin?: boolean
}

const SceneHeaderComponent: React.FC<Props> = props => {
  const {
    children,
    style,
    tertiary = null,
    title,
    underline = false,
    withTopMargin = false
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  return (
    <>
      <View
        style={[
          styles.container,
          withTopMargin ? styles.topMargin : null,
          style
        ]}
      >
        <View style={styles.titleContainer}>
          {title == null ? null : (
            <EdgeText style={styles.title}>{title}</EdgeText>
          )}
          {tertiary}
        </View>
        {children}
      </View>
      {underline ? <DividerLine marginRem={dividerMargin} /> : null}
    </>
  )
}

const dividerMargin = [0, 1]

const getStyles = cacheStyles((theme: Theme) => ({
  container: {
    justifyContent: 'center',
    marginHorizontal: theme.rem(1),
    paddingBottom: theme.rem(1)
  },
  titleContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center'
  },

  topMargin: {
    marginTop: theme.rem(1)
  },
  title: {
    // Shrinks (with EdgeText's adjustsFontSizeToFit) instead of pushing the
    // tertiary action past the right edge on narrow screens or long titles:
    flexShrink: 1,
    fontSize: theme.rem(1.2),
    fontFamily: theme.fontFaceMedium
  }
}))

/** @deprecated - Use SceneHeaderUi4 instead */
export const SceneHeader = React.memo(SceneHeaderComponent)
