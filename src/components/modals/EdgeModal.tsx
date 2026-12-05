/**
 * IMPORTANT: Changes in this file MUST be synced between edge-react-gui and
 * edge-login-ui-rn!
 */

import * as React from 'react'
import {
  BackHandler,
  Dimensions,
  Keyboard,
  View,
  type ViewStyle
} from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import {
  Gesture,
  GestureDetector,
  ScrollView
} from 'react-native-gesture-handler'
import { useKeyboardHandler } from 'react-native-keyboard-controller'
import { cacheStyles } from 'react-native-patina'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { runOnJS } from 'react-native-worklets'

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

  /**
   * Only the drag bar and title respond to the swipe-to-dismiss gesture,
   * so content with its own touch handling (such as a WebView) keeps every
   * drag. Has no effect on a modal without a title or close button.
   */
  headerDragOnly?: boolean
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
    onCancel,
    headerDragOnly = false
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

  // Insets are not shared values, so track this on the JS thread. Seed from
  // the live state, since a modal can mount while the keyboard is already
  // open:
  const [isKeyboardOpen, setIsKeyboardOpen] = React.useState(() =>
    Keyboard.isVisible()
  )
  useKeyboardHandler(
    {
      onStart(event) {
        'worklet'
        runOnJS(setIsKeyboardOpen)(event.progress === 1)
      }
    },
    []
  )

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

  const underlayStyle = useAnimatedStyle(() => ({
    opacity: opacity.value
  }))

  const modalStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: Math.max(-dragSlop, offset.value) }]
  }))

  // The gap that lets the modal bleed past the bottom of the screen is
  // rendered behind the keyboard, so drop it while the keyboard is open or
  // it pushes the modal's own content underneath:
  const bottomGap = (isKeyboardOpen ? 0 : safeAreaGap) + dragSlop
  const isHeaderless = title == null && onCancel == null
  const isCustomTitle = title != null && typeof title !== 'string'
  const isHeaderDrag = headerDragOnly && !isHeaderless

  const modalLayout = {
    borderColor: warning ? theme.warningText : theme.modalBorderColor,
    borderWidth: warning ? 4 : theme.modalBorderWidth,
    marginBottom: -bottomGap,
    paddingTop: isHeaderless ? halfRem : 0, // If there's a header; either close button or a title, the custom paddingTop will be added to the bottom of the title container.
    paddingBottom: bottomGap + (scroll ? 0 : halfRem) // Ignore padding on bottom for scrollable content so we don't have a cutoff gap when scrolling content
  }

  const dragBar = (
    <View style={styles.dragBarContainer}>
      <View style={styles.dragBar} />
    </View>
  )

  const renderTitle = (style: ViewStyle): React.ReactElement => (
    <View style={style}>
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
          <CloseIcon color={theme.deactivatedText} size={theme.rem(1.25)} />
        </EdgeTouchableOpacity>
      )}
    </View>
  )

  const body = scroll ? (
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
  )

  return (
    <>
      <EdgeTouchableWithoutFeedback onPress={handleCancel}>
        <Animated.View style={[styles.underlay, underlayStyle]} />
      </EdgeTouchableWithoutFeedback>
      {isHeaderDrag ? (
        <Animated.View style={[styles.modal, modalStyle, modalLayout]}>
          <ModalBlurBackground />
          <GestureDetector gesture={gesture}>
            <View style={styles.dragHeader}>
              {dragBar}
              {renderTitle(styles.titleContainerDragHeader)}
            </View>
          </GestureDetector>
          {body}
        </Animated.View>
      ) : (
        <GestureDetector gesture={gesture}>
          <Animated.View style={[styles.modal, modalStyle, modalLayout]}>
            <ModalBlurBackground />
            {dragBar}
            {isHeaderless ? null : renderTitle(styles.titleContainer)}
            {body}
          </Animated.View>
        </GestureDetector>
      )}
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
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
  dragHeader: {
    // Padding rather than the title's margin, so drags that start above the
    // title still land inside the gesture area:
    paddingTop: theme.rem(1.25)
  },
  titleContainerDragHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: theme.rem(0.5)
  },
  titleText: {
    fontFamily: theme.fontFaceMedium,
    fontSize: theme.rem(1.2),
    marginHorizontal: theme.rem(0.5),
    flexShrink: 1
  }
}))
