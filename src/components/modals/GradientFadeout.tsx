import { LinearGradient } from 'expo-linear-gradient'
import * as React from 'react'
import { View } from 'react-native'
import { cacheStyles } from 'react-native-patina'

import type { GradientColors } from '../../types/Theme'
import { type Theme, useTheme } from '../services/ThemeContext'

/** Height of the gradient, for padding the last row of a list clear of it. */
export const GRADIENT_FADE_OUT_REM = 3

const MARKS = [0, 0.2, 0.75, 1] as const
const START = { x: 0, y: 0 }
const END = { x: 0, y: 1 }

interface Props {
  /**
   * Height below the gradient to fill with the solid color, for a list that
   * scrolls under something docked at the bottom, such as a button. This part
   * takes touches, so a tap there never reaches a row it hides.
   */
  bottomInset?: number

  /** The 6-digit hex background to fade into. Defaults to the modal color. */
  color?: string
}

/*
 * Used for adding a gradient fadeout to the bottom of a list
 */
export const GradientFadeOut: React.FC<Props> = props => {
  const theme = useTheme()
  const { bottomInset = 0, color = theme.modal } = props
  const styles = getStyles(theme)
  // Written out rather than mapped so the colors stay a fixed-length tuple:
  // `LinearGradient` wants at least two stops, and as many colors as marks.
  const colors = React.useMemo((): GradientColors => {
    const fade = (mark: number): string =>
      color + `0${Math.floor(255 * mark).toString(16)}`.slice(-2)
    const [first, second, third, fourth] = MARKS
    return [fade(first), fade(second), fade(third), fade(fourth)]
  }, [color])
  return (
    <>
      <LinearGradient
        style={[styles.container, { bottom: bottomInset }]}
        start={START}
        end={END}
        colors={colors}
        locations={MARKS}
        pointerEvents="none"
      />
      {bottomInset === 0 ? null : (
        <View
          style={[
            styles.inset,
            { backgroundColor: color, height: bottomInset }
          ]}
        />
      )}
    </>
  )
}
const getStyles = cacheStyles((theme: Theme) => ({
  container: {
    position: 'absolute',
    height: theme.rem(GRADIENT_FADE_OUT_REM),
    width: '100%'
  },
  inset: {
    position: 'absolute',
    width: '100%',
    bottom: 0
  }
}))
