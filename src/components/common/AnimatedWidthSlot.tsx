import * as React from 'react'
import { type LayoutChangeEvent, StyleSheet } from 'react-native'
import Animated, {
  Easing,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming
} from 'react-native-reanimated'

import { getDeviceSettings } from '../../actions/DeviceSettingsActions'
import { useHandler } from '../../hooks/useHandler'
import { useMount } from '../../hooks/useMount'
import {
  type Anim,
  DEFAULT_ANIMATION_DURATION_MS,
  EdgeAnim,
  EXIT_ANIMATION_DURATION_MS
} from './EdgeAnim'

interface Props {
  /** What comes and goes. Its width should not change while it shows. */
  children: React.ReactNode

  visible: boolean

  /**
   * An opacity for a neighbour the slot moves. Under Reduce Motion the slot
   * opens and closes in one step, and takes this to 0 and back around it, so
   * the neighbour is not seen to jump. It stays 1 otherwise.
   */
  neighborOpacity?: SharedValue<number>
}

const childExit: Anim = {
  type: 'fadeOut',
  duration: EXIT_ANIMATION_DURATION_MS,
  reduceMotion: ReduceMotion.Never
}

/**
 * Makes room in a row for something that comes and goes. The slot stays
 * mounted, and moves its own width between 0 and its child's, so the row's
 * other children travel with it, while the child fades in and out.
 */
export const AnimatedWidthSlot: React.FC<Props> = props => {
  const { children, neighborOpacity, visible } = props
  const isReducedMotion = useReducedMotion()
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

    if (disableAnimations) {
      openness.value = target
    } else if (!isReducedMotion) {
      openness.value = withTiming(target, {
        duration:
          target === 1
            ? DEFAULT_ANIMATION_DURATION_MS
            : EXIT_ANIMATION_DURATION_MS,
        easing: Easing.out(Easing.quad)
      })
    } else if (neighborOpacity != null) {
      neighborOpacity.value = withTiming(
        0,
        {
          duration: EXIT_ANIMATION_DURATION_MS,
          reduceMotion: ReduceMotion.Never
        },
        finished => {
          'worklet'
          if (finished !== true) return
          openness.value = target
          neighborOpacity.value = withTiming(1, {
            duration: DEFAULT_ANIMATION_DURATION_MS,
            reduceMotion: ReduceMotion.Never
          })
        }
      )
    } else if (target === 1) {
      openness.value = 1
    } else {
      // The child fades out in its place first:
      openness.value = withDelay(
        EXIT_ANIMATION_DURATION_MS,
        withTiming(0, { duration: 0 }),
        ReduceMotion.Never
      )
    }
  }, [disableAnimations, isReducedMotion, neighborOpacity, openness, target])

  const slotStyle = useAnimatedStyle(() => {
    if (openness.value === 0) return { width: 0 }
    // Not measured yet, so already open at the start:
    if (childWidth.value == null) return {}
    return { width: openness.value * childWidth.value }
  })

  // Under Reduce Motion the child waits for the neighbour to fade out:
  const enterDelay =
    isReducedMotion && neighborOpacity != null ? EXIT_ANIMATION_DURATION_MS : 0

  return (
    <Animated.View style={[styles.slot, slotStyle]}>
      <EdgeAnim
        exit={childExit}
        noLayoutAnimation
        style={isSettled ? styles.settledChild : styles.child}
        visible={visible}
      >
        <FadeInView
          delay={enterDelay}
          disabled={isSettled || disableAnimations}
          onLayout={handleLayout}
        >
          {children}
        </FadeInView>
      </EdgeAnim>
    </Animated.View>
  )
}

interface FadeInViewProps {
  children: React.ReactNode
  delay: number
  disabled: boolean
  onLayout: (event: LayoutChangeEvent) => void
}

/**
 * Fades in as it mounts. An entering animation would mount the view opaque and
 * then hide it. When that happens while the iPhone's keyboard opens, iOS
 * animates the hiding too, and the child flashes.
 */
const FadeInView: React.FC<FadeInViewProps> = props => {
  const { children, delay, disabled, onLayout } = props
  const opacity = useSharedValue(disabled ? 1 : 0)

  useMount(() => {
    opacity.value = withDelay(
      delay,
      withTiming(1, {
        duration: DEFAULT_ANIMATION_DURATION_MS,
        reduceMotion: ReduceMotion.Never
      }),
      ReduceMotion.Never
    )
  })

  const style = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View style={style} onLayout={onLayout}>
      {children}
    </Animated.View>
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
