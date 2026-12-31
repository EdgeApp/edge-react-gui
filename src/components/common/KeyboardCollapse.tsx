import * as React from 'react'
import {
  Keyboard,
  type LayoutChangeEvent,
  StyleSheet,
  View
} from 'react-native'
import { useKeyboardHandler } from 'react-native-keyboard-controller'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { useHandler } from '../../hooks/useHandler'

interface Props {
  children: React.ReactNode
}

/**
 * Makes room for the keyboard on Android. Its content goes and comes back
 * with the keyboard, frame by frame like a modal's foot, so what is below it
 * moves along.
 *
 * Not for iPhone: the Airship layer moves a modal there with a layout
 * animation, which any other layout change cuts short.
 */
export const KeyboardCollapse: React.FC<Props> = props => {
  const { children } = props
  const [height, setHeight] = React.useState<number>()

  const progress = useSharedValue(Keyboard.isVisible() ? 1 : 0)
  // An open keyboard can change height, as for emoji, and report its progress
  // all over again. The content stays away until the keyboard closes:
  const isHeld = useSharedValue(Keyboard.isVisible())
  useKeyboardHandler(
    {
      onStart(event) {
        'worklet'
        if (event.progress === 0) isHeld.value = false
      },
      onMove(event) {
        'worklet'
        if (isHeld.value) return
        progress.value = Math.min(1, Math.max(0, event.progress))
      },
      onEnd(event) {
        'worklet'
        isHeld.value = event.progress > 0
        progress.value = isHeld.value ? 1 : 0
      }
    },
    []
  )

  const boxStyle = useAnimatedStyle(() => {
    const shown = 1 - progress.value
    return height == null
      ? { opacity: shown }
      : { height: height * shown, opacity: shown }
  }, [height])

  const handleLayout = useHandler((event: LayoutChangeEvent) => {
    setHeight(event.nativeEvent.layout.height)
  })

  return (
    <Animated.View
      style={[
        styles.collapse,
        height == null ? undefined : { height },
        boxStyle
      ]}
      testID="keyboardCollapse"
    >
      <View
        style={height == null ? undefined : styles.collapseContent}
        onLayout={handleLayout}
        testID="keyboardCollapse.content"
      >
        {children}
      </View>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  collapse: {
    overflow: 'hidden'
  },
  // Out of the flow, or a closing box would squeeze it, and it would measure
  // smaller and smaller until nothing is left to come back to:
  collapseContent: {
    left: 0,
    position: 'absolute',
    right: 0,
    top: 0
  }
})
