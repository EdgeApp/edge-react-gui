/**
 * IMPORTANT: Changes in this file MUST be synced between edge-react-gui and
 * edge-login-ui-rn! The two differ only in the "disable animations" setting,
 * which the login UI does not have.
 */

import * as React from 'react'
import type { LayoutChangeEvent, ViewProps } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming
} from 'react-native-reanimated'

import { getDeviceSettings } from '../../actions/DeviceSettingsActions'
import {
  type Anim,
  DEFAULT_ANIMATION_DURATION_MS,
  EdgeAnim,
  EXIT_ANIMATION_DURATION_MS
} from './EdgeAnim'

interface FadeInViewProps {
  children: React.ReactNode

  /** How long to wait before the fade in, in milliseconds. */
  delay?: number

  /** Shows the children at once. They still fade out. */
  noFadeIn?: boolean

  onLayout?: (event: LayoutChangeEvent) => void

  /** Holds the fade in back, its delay included, while set. */
  waiting?: boolean
}

interface Props extends FadeInViewProps {
  style?: ViewProps['style']
  visible?: boolean
}

const exit: Anim = {
  type: 'fadeOut',
  duration: EXIT_ANIMATION_DURATION_MS,
  reduceMotion: ReduceMotion.Never
}

/**
 * Fades its children in and out in their place, under Reduce Motion too.
 * Safe for what can appear while the keyboard opens.
 */
export const FadeView: React.FC<Props> = props => {
  const { style, visible, ...rest } = props
  return (
    <EdgeAnim exit={exit} noLayoutAnimation style={style} visible={visible}>
      <FadeInView {...rest} />
    </EdgeAnim>
  )
}

/**
 * Fades in once it has mounted. An entering animation would mount the view
 * opaque and then hide it. When that happens while the iPhone's keyboard
 * opens, iOS animates the hiding too, and the child flashes.
 */
const FadeInView: React.FC<FadeInViewProps> = props => {
  const {
    children,
    delay = 0,
    noFadeIn = false,
    onLayout,
    waiting = false
  } = props
  const { disableAnimations } = getDeviceSettings()
  const opacity = useSharedValue(noFadeIn || disableAnimations ? 1 : 0)

  React.useEffect(() => {
    if (waiting) return
    opacity.value = withDelay(
      delay,
      withTiming(1, {
        duration: DEFAULT_ANIMATION_DURATION_MS,
        reduceMotion: ReduceMotion.Never
      }),
      ReduceMotion.Never
    )
  }, [delay, opacity, waiting])

  const style = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View style={style} onLayout={onLayout}>
      {children}
    </Animated.View>
  )
}
