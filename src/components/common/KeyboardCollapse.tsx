import * as React from 'react'
import {
  Keyboard,
  type LayoutChangeEvent,
  StyleSheet,
  View
} from 'react-native'
import {
  useKeyboardHandler,
  useReanimatedKeyboardAnimation
} from 'react-native-keyboard-controller'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'
import { scheduleOnUI } from 'react-native-worklets'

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

  // What React Native knows of the keyboard can be out of date as this mounts,
  // and then no event comes to put it right. So start over from the value the
  // modal's foot follows, now that the handlers above listen:
  const { progress: keyboard } = useReanimatedKeyboardAnimation()
  React.useEffect(() => {
    scheduleOnUI(() => {
      'worklet'
      isHeld.value = keyboard.value === 1
      progress.value = Math.min(1, Math.max(0, keyboard.value))
    })
  }, [isHeld, keyboard, progress])

  const boxStyle = useAnimatedStyle(() => {
    const shown = 1 - progress.value
    return height == null
      ? { opacity: shown }
      : { height: height * shown, opacity: shown }
  }, [height])

  const handleLayout = useHandler((event: LayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout
    // The box rounds its content to whole pixels where it stands, so the same
    // content measures a little differently on each frame of the way:
    setHeight(old =>
      old != null && Math.abs(height - old) <= 1 ? old : height
    )
  })

  return (
    <Animated.View
      style={[
        styles.collapse,
        // Holds the box open as its content leaves the flow, until the animated
        // style has the height too:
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
