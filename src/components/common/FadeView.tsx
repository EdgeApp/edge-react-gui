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
  withTiming
} from 'react-native-reanimated'

import { getDeviceSettings } from '../../actions/DeviceSettingsActions'
import { useMount } from '../../hooks/useMount'
import {
  type Anim,
  DEFAULT_ANIMATION_DURATION_MS,
  EdgeAnim,
  EXIT_ANIMATION_DURATION_MS
} from './EdgeAnim'

interface FadeInViewProps {
  children: React.ReactNode

  /** Shows the children at once. They still fade out. */
  noFadeIn?: boolean

  onLayout?: (event: LayoutChangeEvent) => void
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
 * Safe for what can appear while the keyboard opens. The fade out also plays
 * when something around this is removed. Where it should not, put Reanimated's
 * `LayoutAnimationConfig` with `skipExiting` inside what is removed, around a
 * parent that stays when this leaves by itself.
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
  const { children, noFadeIn = false, onLayout } = props
  const { disableAnimations } = getDeviceSettings()
  const opacity = useSharedValue(noFadeIn || disableAnimations ? 1 : 0)

  useMount(() => {
    opacity.value = withTiming(1, {
      duration: DEFAULT_ANIMATION_DURATION_MS,
      reduceMotion: ReduceMotion.Never
    })
  })

  const style = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View style={style} onLayout={onLayout}>
      {children}
    </Animated.View>
  )
}
