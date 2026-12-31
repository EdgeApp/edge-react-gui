import * as React from 'react'
import { type LayoutChangeEvent, View } from 'react-native'
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { getDeviceSettings } from '../../actions/DeviceSettingsActions'
import { useHandler } from '../../hooks/useHandler'
import { DEFAULT_ANIMATION_DURATION_MS } from './EdgeAnim'

interface Props {
  children: React.ReactNode
}

/**
 * Takes its content's height, and moves smoothly to the new height when the
 * content grows or shrinks. The height it opens with does not animate.
 */
export const AnimatedHeight: React.FC<Props> = props => {
  const { children } = props

  const isMeasured = React.useRef(false)
  const height = useSharedValue<number | undefined>(undefined)

  const handleLayout = useHandler((event: LayoutChangeEvent) => {
    const newHeight = event.nativeEvent.layout.height
    if (!isMeasured.current || getDeviceSettings().disableAnimations) {
      height.value = newHeight
    } else {
      height.value = withTiming(newHeight, {
        duration: DEFAULT_ANIMATION_DURATION_MS,
        easing: Easing.inOut(Easing.quad)
      })
    }
    isMeasured.current = true
  })

  const heightStyle = useAnimatedStyle(() => ({ height: height.value }))

  return (
    <Animated.View style={[clipStyle, heightStyle]}>
      <View onLayout={handleLayout}>{children}</View>
    </Animated.View>
  )
}

const clipStyle = { overflow: 'hidden' } as const
