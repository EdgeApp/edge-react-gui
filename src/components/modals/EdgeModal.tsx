/**
 * IMPORTANT: Changes in this file MUST be synced between edge-react-gui and
 * edge-login-ui-rn! They differ on purpose in how they learn of the keyboard.
 * This copy follows it frame by frame through react-native-keyboard-controller.
 * The login UI's gets React Native's events, and eases the Android sheet to the
 * height they give.
 */

import * as React from 'react'
import {
  BackHandler,
  Dimensions,
  Keyboard,
  Platform,
  useWindowDimensions,
  View
} from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import {
  Gesture,
  GestureDetector,
  ScrollView
} from 'react-native-gesture-handler'
import {
  useKeyboardHandler,
  useReanimatedKeyboardAnimation
} from 'react-native-keyboard-controller'
import { cacheStyles } from 'react-native-patina'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { runOnJS, scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { useHandler } from '../../hooks/useHandler'
import { isBlurDisabled, ModalBlurBackground } from '../common/BlurBackground'
import { EdgeTouchableOpacity } from '../common/EdgeTouchableOpacity'
import { EdgeTouchableWithoutFeedback } from '../common/EdgeTouchableWithoutFeedback'
import { CloseIcon } from '../icons/ThemedIcons'
import { type Theme, useTheme } from '../services/ThemeContext'
import { EdgeText } from '../themed/EdgeText'

const BACKGROUND_ALPHA = 0.7

export interface EdgeModalProps<T = unknown> {
  bridge: AirshipBridge<T>

  /**
   * If a non-string title is provided, it's up to the caller to ensure no close
   * button overlap.
   */
  title?: React.ReactNode

  children?: React.ReactNode

  /**
   * Include a scroll area:
   */
  scroll?: boolean

  /**
   * Gives the box a border:
   */
  warning?: boolean

  /**
   * Called when the user taps outside the modal or clicks the back button.
   * If this is missing, the modal will not be closable.
   */
  onCancel?: () => void
}

const safeAreaGap = 64 // Overkill to avoid bottom of screen
const duration = 300

/**
 * A modal that slides a modal up from the bottom of the screen
 * and dims the rest of the app.
 */
export function EdgeModal<T>(props: EdgeModalProps<T>): React.ReactElement {
  const {
    bridge,
    title,
    children,
    scroll = false,
    warning = false,
    onCancel
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  const halfRem = theme.rem(0.5)
  const closeThreshold = theme.rem(6)
  const dragSlop = theme.rem(1)

  //
  // Shared state
  //

  const opacity = useSharedValue(0)
  const offset = useSharedValue(Dimensions.get('window').height)

  const handleCancel = useHandler(() => {
    if (onCancel != null) onCancel()
  })

  //
  // Effects
  //

  React.useEffect(
    () => bridge.on('clear', handleCancel),
    [bridge, handleCancel]
  )

  React.useEffect(() => {
    // Animate in:
    opacity.value = withTiming(BACKGROUND_ALPHA, { duration })
    offset.value = withTiming(0, { duration })

    // Animate out:
    bridge.on('result', () => {
      opacity.value = withTiming(0, { duration })
      offset.value = withTiming(
        Dimensions.get('window').height,
        { duration },
        () => {
          runOnJS(bridge.remove)()
        }
      )
    })
  }, [bridge, opacity, offset])

  React.useEffect(() => {
    const backHandler = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        handleCancel()
        return true
      }
    )
    return () => {
      backHandler.remove()
    }
  }, [handleCancel])

  const isAndroid = Platform.OS === 'android'

  const { height, progress } = useReanimatedKeyboardAnimation()

  // Only an iPhone's gap below the sheet needs this, and it lives in the plain
  // layout, so track it on the JS thread. Seed from the live state, since a
  // modal can mount while the keyboard is already open:
  const [isKeyboardOpen, setIsKeyboardOpen] = React.useState(() =>
    Keyboard.isVisible()
  )
  const trackKeyboard = (event: { progress: number }): void => {
    'worklet'
    if (!isAndroid) scheduleOnRN(setIsKeyboardOpen, event.progress === 1)
  }
  // A sheet can mount after the keyboard has started to move, so the end counts
  // too:
  useKeyboardHandler({ onStart: trackKeyboard, onEnd: trackKeyboard }, [
    isAndroid
  ])

  // The keyboard can also finish a move while the sheet mounts, and then no
  // event comes. So look once more, now that the handlers above listen:
  React.useEffect(() => {
    if (isAndroid) return
    scheduleOnUI(() => {
      'worklet'
      scheduleOnRN(setIsKeyboardOpen, progress.value === 1)
    })
  }, [isAndroid, progress])

  // The Airship layer measures the safe area only on iOS, and edge-to-edge
  // Android draws the window under both system bars, so keep the sheet clear
  // of them here. iOS already gets this from the layer, so adding it there
  // would double the gap:
  const insets = useSafeAreaInsets()
  const insetTop = isAndroid ? insets.top : 0

  const gesture = Gesture.Pan()
    .onUpdate(e => {
      offset.value = e.translationY
    })
    .onEnd(() => {
      if (offset.value > closeThreshold) {
        runOnJS(handleCancel)()
      }
      offset.value = withTiming(0, { duration })
    })
    .simultaneousWithExternalGesture(Gesture.Tap())

  //
  // Dynamic styles
  //

  // On Android, the Airship layer learns of the keyboard from an event with no
  // duration, so its padding jumps. The sheet stands in a frame of its own
  // there, outside that padding, and always reaches the bottom of the screen.
  // Its own padding holds its content above the keyboard, on the UI thread, so
  // the scene behind never shows between the two. An iPhone's layer animates
  // by itself.
  const footPadding = scroll ? 0 : halfRem // Ignore padding on bottom for scrollable content so we don't have a cutoff gap when scrolling content
  const insetBottom = insets.bottom
  // The gap lets the sheet bleed past the bottom of the screen. On an iPhone it
  // is rendered behind the keyboard, so drop it there while the keyboard is open
  // or it pushes the modal's own content underneath. On Android the foot below
  // holds the content up, so the gap always stays:
  const bottomGap = (!isAndroid && isKeyboardOpen ? 0 : safeAreaGap) + dragSlop

  // The height is negative here, and follows the keyboard as it comes and goes.
  // An open keyboard changes its height in one step, such as for emoji. `lift`
  // is what the sheet still has to go then, and runs out over time, so a
  // keyboard that closes meanwhile takes the sheet along from where it is. It
  // is a small movement, which Reduce Motion leaves alone:
  const wasOpen = useSharedValue(false)
  const lastHeight = useSharedValue(0)
  const lift = useSharedValue(0)
  const keyboardHeight = useDerivedValue(() => {
    const now = -height.value
    const isOpen = progress.value === 1
    if (isAndroid && wasOpen.value && isOpen && now !== lastHeight.value) {
      lift.value += lastHeight.value - now
      lift.value = withTiming(0, {
        duration,
        reduceMotion: ReduceMotion.Never
      })
    }
    wasOpen.value = isOpen
    lastHeight.value = now
    return now + lift.value
  }, [isAndroid])
  const androidFootStyle = useAnimatedStyle(() => {
    // The content rests on the navigation bar, and then on the keyboard's top
    // edge. This height counts the bar, so the bar's share goes as the keyboard
    // comes. A floating keyboard has next to no height, so never go below the
    // bar:
    const foot = Math.max(
      insetBottom,
      keyboardHeight.value + insetBottom * (1 - progress.value)
    )
    return { paddingBottom: bottomGap + foot + footPadding }
  }, [bottomGap, footPadding, insetBottom])

  const underlayStyle = useAnimatedStyle(() => ({
    opacity: opacity.value
  }))

  const modalStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: Math.max(-dragSlop, offset.value) }]
  }))

  const isHeaderless = title == null && onCancel == null
  const isCustomTitle = title != null && typeof title !== 'string'

  const modalLayout = {
    borderColor: warning ? theme.warningText : theme.modalBorderColor,
    borderWidth: warning ? 4 : theme.modalBorderWidth,
    marginTop: insetTop,
    marginBottom: -bottomGap,
    paddingTop: isHeaderless ? halfRem : 0, // If there's a header; either close button or a title, the custom paddingTop will be added to the bottom of the title container.
    paddingBottom: bottomGap + footPadding
  }

  // Android's blur draws the whole window again whenever its view changes size,
  // which the sheet does on each frame of the keyboard's way. So its view there
  // has one size, higher than any sheet, and the sheet cuts it off:
  const { height: windowHeight } = useWindowDimensions()
  const blur = isAndroid ? (
    <View style={[styles.blurFrame, { height: windowHeight + bottomGap }]}>
      <ModalBlurBackground />
    </View>
  ) : (
    <ModalBlurBackground />
  )

  const sheet = (
    <GestureDetector gesture={gesture}>
      <Animated.View
        style={
          isAndroid
            ? [styles.modal, modalStyle, modalLayout, androidFootStyle]
            : [styles.modal, modalStyle, modalLayout]
        }
      >
        {blur}

        <View style={styles.dragBarContainer}>
          <View style={styles.dragBar} />
        </View>

        {isHeaderless ? null : (
          <View style={styles.titleContainer}>
            {typeof title === 'string' ? (
              <EdgeText style={styles.titleText} numberOfLines={2}>
                {title}
              </EdgeText>
            ) : (
              title ?? undefined
            )}
            {onCancel == null ? null : (
              <EdgeTouchableOpacity
                style={
                  isCustomTitle
                    ? styles.closeIconContainerAbsolute
                    : styles.closeIconContainer
                }
                onPress={onCancel}
                testID="modal-close-button"
              >
                <CloseIcon
                  color={theme.deactivatedText}
                  size={theme.rem(1.25)}
                />
              </EdgeTouchableOpacity>
            )}
          </View>
        )}

        {scroll ? (
          <ScrollView
            style={styles.scroll}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
          >
            {children}
          </ScrollView>
        ) : (
          children
        )}
      </Animated.View>
    </GestureDetector>
  )

  return (
    <>
      <EdgeTouchableWithoutFeedback onPress={handleCancel}>
        <Animated.View style={[styles.underlay, underlayStyle]} />
      </EdgeTouchableWithoutFeedback>
      {isAndroid ? (
        <View pointerEvents="box-none" style={styles.frame}>
          {sheet}
        </View>
      ) : (
        sheet
      )}
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  blurFrame: {
    left: 0,
    position: 'absolute',
    right: 0,
    top: 0
  },
  frame: {
    bottom: 0,
    flexDirection: 'row',
    justifyContent: 'center',
    left: 0,
    position: 'absolute',
    right: 0,
    top: 0
  },
  underlay: {
    bottom: 0,
    left: 0,
    position: 'absolute',
    right: 0,
    top: 0,
    backgroundColor: theme.modalSceneOverlayColor
  },
  modal: {
    alignSelf: 'flex-end',
    // Devices that cannot render the blur background (Android below 12) get
    // a solid color approximating the blurred glass look:
    backgroundColor: isBlurDisabled
      ? theme.modalBackgroundNoBlur
      : theme.modalBackground,
    borderTopLeftRadius: theme.rem(1),
    borderTopRightRadius: theme.rem(1),
    flexShrink: 1,
    overflow: 'hidden',
    width: theme.rem(30), // This works as a maxWidth because flexShrink is set
    paddingLeft: theme.rem(0.5),
    paddingRight: theme.rem(0.5)
  },
  scroll: {
    // Only take up as much space as needed to display the contents
    flexGrow: 0,
    flexShrink: 1
  },
  dragBarContainer: {
    alignItems: 'center',
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0
  },
  dragBar: {
    backgroundColor: theme.modalDragbarColor,
    borderRadius: theme.rem(0.125),
    height: theme.rem(0.25),
    marginTop: theme.rem(0.25),
    width: theme.rem(3)
  },
  closeIconContainer: {
    // Used when this component is managing the title
    flexGrow: 1, // Push the title to the left
    alignSelf: 'flex-start',
    alignItems: 'flex-end',
    justifyContent: 'flex-start',
    // Increase tappable area with padding, while net X with negative margin to visually appear as if X padding
    paddingTop: theme.rem(1.15), // Bake in margins to align with 1 line of text, no matter the number of lines
    paddingRight: theme.rem(1.25), // Less margins because the icon itself comes with whitespace
    paddingBottom: theme.rem(0.75),
    marginTop: -theme.rem(1),
    marginRight: -theme.rem(1),
    marginBottom: -theme.rem(0.75)
  },
  closeIconContainerAbsolute: {
    // Used when the caller passes a special title that may span the entire
    // width. It's up to the caller to ensure there's no overlap with the close button.
    position: 'absolute',
    top: 0,
    right: 0,
    paddingTop: theme.rem(1), // Bake in margins to align with 1 line of text, no matter the number of lines
    paddingRight: theme.rem(1.25), // Less margins because the icon itself comes with whitespace
    paddingBottom: theme.rem(0.75),
    paddingLeft: theme.rem(1),
    marginTop: -theme.rem(1),
    marginRight: -theme.rem(1),
    marginBottom: -theme.rem(0.75)
  },
  titleContainer: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginTop: theme.rem(1.25), // Ensure the top drag bar is not overlapped
    marginBottom: theme.rem(0.5)
  },
  titleText: {
    fontFamily: theme.fontFaceMedium,
    fontSize: theme.rem(1.2),
    marginHorizontal: theme.rem(0.5),
    flexShrink: 1
  }
}))
