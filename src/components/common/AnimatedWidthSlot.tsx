/**
 * IMPORTANT: Changes in this file MUST be synced between edge-react-gui and
 * edge-login-ui-rn! The two differ only in the "disable animations" setting,
 * which the login UI does not have.
 */

import * as React from 'react'
import { type LayoutChangeEvent, StyleSheet } from 'react-native'
import Animated, {
  Easing,
  LayoutAnimationConfig,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { getDeviceSettings } from '../../actions/DeviceSettingsActions'
import { useHandler } from '../../hooks/useHandler'
import {
  DEFAULT_ANIMATION_DURATION_MS,
  EXIT_ANIMATION_DURATION_MS
} from './EdgeAnim'
import { FadeView } from './FadeView'

interface Props {
  /** What comes and goes. Its width should not change while it shows. */
  children: React.ReactNode

  visible: boolean
}

/**
 * Makes room in a row for something that comes and goes. The slot stays
 * mounted, and moves its own width between 0 and its child's, so the row's
 * other children travel with it, while the child fades in and out. When the
 * slot itself is removed, the child goes with it at once: a fade would keep
 * it, and all that holds it, on screen over whatever comes next.
 *
 * The motion is small, so it plays under the system's Reduce Motion too. The
 * app's own "disable animations" setting still ends it at once.
 */
export const AnimatedWidthSlot: React.FC<Props> = props => {
  const { children, visible } = props
  const { disableAnimations } = getDeviceSettings()

  /** How far the slot is open, from 0 to 1. */
  const openness = useSharedValue(visible ? 1 : 0)
  const childWidth = useSharedValue<number | undefined>(undefined)
  const [isMeasured, setIsMeasured] = React.useState(false)

  // A child that was there from the start takes its room by itself, so the
  // first frame is already right:
  const [isSettled, setIsSettled] = React.useState(visible)
  if (isSettled && !visible) setIsSettled(false)

  const handleLayout = useHandler((event: LayoutChangeEvent) => {
    childWidth.value = event.nativeEvent.layout.width
    setIsMeasured(true)
  })

  // The way out needs no measuring, and neither does what is already open:
  const target = !visible ? 0 : isMeasured || isSettled ? 1 : undefined
  const lastTarget = React.useRef(target)
  React.useEffect(() => {
    if (target == null || target === lastTarget.current) return
    lastTarget.current = target

    openness.value = disableAnimations
      ? target
      : withTiming(target, {
          duration:
            target === 1
              ? DEFAULT_ANIMATION_DURATION_MS
              : EXIT_ANIMATION_DURATION_MS,
          easing: Easing.out(Easing.quad),
          reduceMotion: ReduceMotion.Never
        })
  }, [disableAnimations, openness, target])

  const slotStyle = useAnimatedStyle(() => {
    if (openness.value === 0) return { width: 0 }
    // Not measured yet, so already open at the start:
    if (childWidth.value == null) return {}
    return { width: openness.value * childWidth.value }
  })

  return (
    <LayoutAnimationConfig skipExiting>
      <Animated.View style={[styles.slot, slotStyle]}>
        <FadeView
          noFadeIn={isSettled}
          style={isSettled ? styles.settledChild : styles.child}
          visible={visible}
          onLayout={handleLayout}
        >
          {children}
        </FadeView>
      </Animated.View>
    </LayoutAnimationConfig>
  )
}

const styles = StyleSheet.create({
  // Out of the slot's flow, in a row, a child gets its natural width however
  // narrow the slot is:
  child: {
    bottom: 0,
    justifyContent: 'center',
    left: 0,
    position: 'absolute',
    top: 0
  },
  settledChild: {
    justifyContent: 'center'
  },
  slot: {
    alignSelf: 'stretch',
    flexDirection: 'row',
    flexShrink: 0,
    overflow: 'hidden'
  }
})
