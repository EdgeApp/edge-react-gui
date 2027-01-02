import * as React from 'react'
import { ActivityIndicator, StyleSheet, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  Easing,
  interpolateColor,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { getDeviceSettings } from '../../actions/DeviceSettingsActions'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { useSelector } from '../../types/reactRedux'
import { triggerHaptic } from '../../util/haptic'
import { EdgeButton } from '../buttons/EdgeButton'
import {
  DEFAULT_ANIMATION_DURATION_MS,
  EdgeAnim,
  fadeIn,
  fadeOut
} from '../common/EdgeAnim'
import { ChevronLeftIcon } from '../icons/ThemedIcons'
import { showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { EdgeText } from './EdgeText'

const COMPLETE_POINT: number = 3

interface Props {
  disabled: boolean

  parentStyle?: any
  width?: number
  confirmText?: string
  disabledText?: string
  /**
   * When set, the slider is frozen in its completed position and shows this
   * text instead of the spinner or the normal slide text. Use it to lock a
   * slider after its action has run (for example, after a broadcast attempt)
   * so it can never be slid again on this scene. Independent of `disabled`,
   * which means "not ready yet" and shows `disabledText`.
   */
  lockedText?: string
  testID?: string

  onSlidingComplete: (reset: () => void) => Promise<void> | void
}

export const SafeSlider: React.FC<Props> = props => {
  const {
    confirmText,
    disabledText,
    disabled = false,
    lockedText,
    onSlidingComplete,
    parentStyle,
    testID = 'confirmSliderThumb'
  } = props

  const theme = useTheme()
  const styles = getStyles(theme)
  const {
    confirmationSlider,
    confirmationSliderCompleted,
    confirmationSliderThumb,
    confirmationSliderThumbWidth,
    confirmationThumbDeactivated
  } = theme
  const [completed, setCompleted] = React.useState(false)
  const developerModeOn = useSelector(
    state => state.ui.settings.developerModeOn
  )

  const { width = theme.confirmationSliderWidth } = props
  const upperBound = width - theme.confirmationSliderThumbWidth
  const widthStyle = { width }
  const locked = lockedText != null
  const sliderDisabled = disabled || completed || locked
  const sliderText = locked
    ? lockedText
    : !sliderDisabled
    ? confirmText ?? lstrings.send_confirmation_slide_to_confirm
    : disabledText ?? lstrings.select_exchange_amount_short

  const translateX = useSharedValue(upperBound)

  // The colors fade between the enabled and disabled look:
  const disabledLevel = useSharedValue(sliderDisabled ? 1 : 0)
  React.useEffect(() => {
    disabledLevel.value = withTiming(sliderDisabled ? 1 : 0, {
      duration: getDeviceSettings().disableAnimations
        ? 0
        : DEFAULT_ANIMATION_DURATION_MS
    })
  }, [disabledLevel, sliderDisabled])

  // The label that is there from the start does not fade in:
  const isMounted = React.useRef(false)
  React.useEffect(() => {
    isMounted.current = true
  }, [])

  const resetSlider = useHandler(() => {
    translateX.value = withTiming(upperBound, {
      duration: 500,
      easing: Easing.inOut(Easing.exp)
    })
    setCompleted(false)
  })
  const handleComplete = (): void => {
    triggerHaptic('impactMedium')
    let wasReset = false
    onSlidingComplete(() => {
      wasReset = true
      resetSlider()
    })?.catch((err: unknown) => {
      // Re-arm the slider before surfacing the error. `completed` drives both
      // the spinner and `sliderDisabled`, so a rejection that never resets
      // leaves the spinner up and the control permanently dead, with no way to
      // retry the action.
      resetSlider()
      showError(err)
    })
    // Only show spinner if reset wasn't called synchronously:
    if (!wasReset) {
      setCompleted(true)
    }
  }

  const gesture = Gesture.Pan()
    .withTestId('confirmSliderGesture')
    .enabled(!sliderDisabled)
    .onChange(event => {
      translateX.value = Math.max(
        0,
        // We start at `upperBound` and translate left,
        // so `event.translationX` should be negative:
        upperBound + Math.min(0, event.translationX)
      )
    })
    .onEnd(event => {
      if (translateX.value < COMPLETE_POINT) {
        runOnJS(handleComplete)()
      } else {
        translateX.value = withTiming(upperBound, {
          duration: 500,
          easing: Easing.inOut(Easing.exp)
        })
      }
    })

  const scrollTranslationStyle = useAnimatedStyle(() => {
    return { transform: [{ translateX: translateX.value }] }
  })

  const trackColorStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      disabledLevel.value,
      [0, 1],
      [confirmationSliderCompleted, confirmationSlider]
    )
  }))

  const thumbColorStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      disabledLevel.value,
      [0, 1],
      [confirmationSliderThumb, confirmationThumbDeactivated]
    )
  }))

  const progressStyle = useAnimatedStyle(() => {
    return {
      width: translateX.value + confirmationSliderThumbWidth
    }
  })

  const handleButtonPress = useHandler(() => {
    if (sliderDisabled) return
    handleComplete()
  })

  // Developer option for automation tools that cannot perform a swipe
  // gesture (such as BrowserStack): render a plain button with the same
  // completion, reset and lock semantics as the slider. The device setting
  // only applies while the current account has developer mode on.
  if (developerModeOn && getDeviceSettings().slidersAsButtons) {
    // Callers that keep the swipe instruction on a disabled slider get the
    // button's own label instead:
    const buttonDisabledText =
      disabledText === lstrings.send_confirmation_slide_to_confirm
        ? lstrings.send_confirmation_button_confirm
        : disabledText ?? lstrings.select_exchange_amount_short
    const buttonText = locked
      ? lockedText
      : disabled
      ? buttonDisabledText
      : lstrings.send_confirmation_button_confirm
    return (
      <View style={[parentStyle, styles.sliderContainer]}>
        <View style={widthStyle}>
          <EdgeButton
            disabled={disabled || locked}
            label={buttonText}
            layout="column"
            spinner={completed && !locked}
            testID={testID}
            onPress={handleButtonPress}
          />
        </View>
      </View>
    )
  }

  const showSpinner = completed && !locked

  return (
    <View style={[parentStyle, styles.sliderContainer]}>
      <Animated.View style={[styles.slider, trackColorStyle, widthStyle]}>
        <Animated.View style={[styles.progress, progressStyle]} />

        <GestureDetector gesture={gesture}>
          <Animated.View
            testID={testID}
            style={[styles.thumb, thumbColorStyle, scrollTranslationStyle]}
          >
            <ChevronLeftIcon
              style={styles.thumbIcon}
              size={theme.rem(2.25)}
              color={theme.confirmationSliderArrow}
            />
          </Animated.View>
        </GestureDetector>
        <EdgeAnim
          // A new key makes the old label fade out as the new one fades in:
          key={
            showSpinner ? 'spinner' : `${String(sliderDisabled)} ${sliderText}`
          }
          enter={isMounted.current ? fadeIn : undefined}
          exit={fadeOut}
          noLayoutAnimation
          style={styles.labelOverlay}
        >
          {showSpinner ? (
            <ActivityIndicator color={theme.iconTappable} />
          ) : (
            <EdgeText
              disableFontScaling
              style={
                sliderDisabled
                  ? [styles.labelText, styles.labelTextDisabled]
                  : styles.labelText
              }
            >
              {sliderText}
            </EdgeText>
          )}
        </EdgeAnim>
      </Animated.View>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  sliderContainer: {
    alignItems: 'center'
  },
  slider: {
    borderRadius: theme.confirmationSliderThumbWidth / 2,
    justifyContent: 'center',
    height: theme.confirmationSliderThumbWidth,
    width: theme.confirmationSliderWidth
  },
  thumb: {
    height: theme.confirmationSliderThumbWidth,
    width: theme.confirmationSliderThumbWidth,
    borderRadius: theme.confirmationSliderThumbWidth / 2,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 5
  },
  thumbIcon: {
    color: theme.confirmationSliderArrow,
    fontSize: theme.rem(2.25)
  },
  progress: {
    ...StyleSheet.absoluteFill,
    backgroundColor: theme.confirmationSlider,
    borderRadius: theme.confirmationSliderThumbWidth / 2
  },
  labelOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1
  },
  labelText: {
    fontSize: theme.rem(0.75),
    color: theme.confirmationSliderText,
    lineHeight: theme.confirmationSliderThumbWidth
  },
  labelTextDisabled: {
    color: theme.confirmationSliderTextDeactivated
  }
}))
