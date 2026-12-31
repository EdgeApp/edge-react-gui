import * as React from 'react'
import { type LayoutChangeEvent, View, type ViewStyle } from 'react-native'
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

  /**
   * The height to take, for content such as a list, which fills the space it
   * gets. Pass undefined until it is known. Without this prop, the view
   * measures its content.
   */
  height?: number

  style?: ViewStyle
}

/**
 * Takes its content's height, and moves smoothly to the new height when the
 * content grows or shrinks. The height it opens with does not animate.
 */
export const AnimatedHeight: React.FC<Props> = props => {
  const { children, height: givenHeight, style } = props

  // The height can be given but not known yet:
  const isMeasuring = !('height' in props)

  const isMeasured = React.useRef(false)
  const height = useSharedValue<number | undefined>(undefined)

  const setHeight = useHandler((newHeight: number) => {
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
