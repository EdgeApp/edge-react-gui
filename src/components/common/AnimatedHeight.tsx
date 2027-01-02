import * as React from 'react'
import { type LayoutChangeEvent, View, type ViewStyle } from 'react-native'
import Animated, {
  Easing,
  type ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type WithTimingConfig
} from 'react-native-reanimated'

import { getDeviceSettings } from '../../actions/DeviceSettingsActions'
import { useHandler } from '../../hooks/useHandler'
import { DEFAULT_ANIMATION_DURATION_MS } from './EdgeAnim'

interface Props {
  children: React.ReactNode

  /**
   * The height to take, for content such as a list, which fills the space it
   * gets. Pass undefined until it is known. Without this prop, the view
   * measures its content.
   */
  height?: number

  /** What to do under the system's Reduce Motion, which drops it by default. */
  reduceMotion?: ReduceMotion

  style?: ViewStyle
}

/** How a height changes, for content that has to keep up with this view. */
export const getHeightTiming = (
  reduceMotion?: ReduceMotion
): WithTimingConfig => ({
  duration: DEFAULT_ANIMATION_DURATION_MS,
  easing: Easing.inOut(Easing.quad),
  reduceMotion
})

/**
 * Takes its content's height, and moves smoothly to the new height when the
 * content grows or shrinks. The height it opens with does not animate.
 */
export const AnimatedHeight: React.FC<Props> = props => {
  const { children, height: givenHeight, reduceMotion, style } = props

  // The height can be given but not known yet:
  const isMeasuring = !('height' in props)

  const lastHeight = React.useRef<number | undefined>(undefined)
  const height = useSharedValue<number | undefined>(undefined)

  const setHeight = useHandler((newHeight: number) => {
    // Layout rounds to whole pixels from the top of the screen, so the measured
    // height flickers while this moves. Following that would start over again
    // and again, and take several times as long to arrive:
    if (
      lastHeight.current != null &&
      Math.abs(newHeight - lastHeight.current) < 1
    ) {
      return
    }

    if (lastHeight.current == null || getDeviceSettings().disableAnimations) {
      height.value = newHeight
    } else {
      height.value = withTiming(newHeight, getHeightTiming(reduceMotion))
    }
    lastHeight.current = newHeight
  })

  const handleLayout = useHandler((event: LayoutChangeEvent) => {
    setHeight(event.nativeEvent.layout.height)
  })

  React.useEffect(() => {
    if (givenHeight != null) setHeight(givenHeight)
  }, [givenHeight, setHeight])

  const heightStyle = useAnimatedStyle(() => ({ height: height.value }))

  return (
    <Animated.View style={[clipStyle, style, heightStyle]}>
      {isMeasuring ? <View onLayout={handleLayout}>{children}</View> : children}
    </Animated.View>
  )
}

const clipStyle = { overflow: 'hidden' } as const
