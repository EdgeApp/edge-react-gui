/**
 * THROWAWAY, for the lost-text measurement: a copy of the app's SimpleTextInput
 * at e9192f802b, with the text kept by the hook it is given. Its motion is the
 * app's own, unchanged.
 */

import * as React from 'react'
import { useMemo } from 'react'
import { Platform, TextInput, TouchableOpacity, View } from 'react-native'
import Animated, {
  interpolate,
  interpolateColor,
  type SharedValue,
  useAnimatedRef,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withTiming
} from 'react-native-reanimated'

import { EdgeTouchableWithoutFeedback } from '../../components/common/EdgeTouchableWithoutFeedback'
import {
  ChevronLeftAnimated,
  CloseIconAnimated
} from '../../components/icons/ThemedIcons'
import {
  cacheStyles,
  type Theme,
  useTheme
} from '../../components/services/ThemeContext'
import { UnscaledText } from '../../components/text/UnscaledText'
import type {
  SimpleTextInputProps,
  SimpleTextInputRef
} from '../../components/themed/SimpleTextInput'
import { useHandler } from '../../hooks/useHandler'
import { useLayoutStyle } from '../../hooks/useLayoutStyle'
import { lstrings } from '../../locales/strings'
import type { UseTextInputSync } from './textInputSync'

const AnimatedTextInput = Animated.createAnimatedComponent(TextInput)

export const makeSimpleTextInput = (
  useTextInputSync: UseTextInputSync
): React.ForwardRefExoticComponent<
  SimpleTextInputProps & React.RefAttributes<SimpleTextInputRef>
> => {
  const Component = React.forwardRef<SimpleTextInputRef, SimpleTextInputProps>(
    (props: SimpleTextInputProps, ref) => {
      const {
        // Contents:
        placeholder,
        value,

        // Appearance:
        iconComponent: Icon,
        scale: scaleProp,

        // Callbacks:
        onBlur,
        onChangeText,
        onClear,
        onFocus,
        onSubmitEditing,

        // TextInput:
        autoCapitalize = props.secureTextEntry === true ? 'none' : undefined,
        autoCorrect = false,
        autoFocus = false,
        blurOnClear = false,
        blurOnSubmit = false,
        disabled = false,
        keyboardType,
        maxLength,
        returnKeyType,
        secureTextEntry,
        active,
        testID,
        ...layoutProps
      } = props
      const theme = useTheme()
      const styles = getStyles(theme)
      const themeRem = theme.rem(1)

      // TODO: Remove aroundRem=0 prop once this component's design consideration
      // has changed to expecting 0.5rem default margins.
      const layoutStyle = useLayoutStyle({ aroundRem: 0, ...layoutProps })

      const hasIcon = Icon != null
      const isIos = Platform.OS === 'ios'

      const [isFocused, setIsFocused] = React.useState(false)

      const inputRef = useAnimatedRef<TextInput>()
      const { reportText, textProgress, textProps } = useTextInputSync(
        inputRef,
        value
      )
      const handleChangeText = (value: string): void => {
        reportText(value, value)
        if (onChangeText != null) onChangeText(value)
      }

      // Imperative methods:
      function blur(): void {
        if (inputRef.current != null) inputRef.current.blur()
      }
      function clear(): void {
        if (inputRef.current != null) inputRef.current.clear()
        handleChangeText('')
        if (blurOnClear) blur()
        if (onClear != null) onClear()
      }
      function focus(): void {
        if (inputRef.current != null && !disabled) inputRef.current.focus()
      }
      function checkIsFocused(): boolean {
        return inputRef.current != null ? inputRef.current.isFocused() : false
      }
      function setNativeProps(nativeProps: object): void {
        if (inputRef.current != null)
          inputRef.current.setNativeProps(nativeProps)
      }

      React.useImperativeHandle(ref, () => ({
        blur,
        clear,
        focus,
        isFocused: checkIsFocused,
        setNativeProps
      }))

      // Animates between 0 and 1 based our disabled state, starting at the
      // mounted state so the input doesn't flash its enabled look on entry:
      const disableAnimation = useSharedValue(disabled ? 1 : 0)
      React.useEffect(() => {
        disableAnimation.value = withTiming(disabled ? 1 : 0)
      }, [disableAnimation, disabled])

      // Animates between 0 and 1 based on focus:
      const baseDuration = 300
      const focusAnimation = useSharedValue(0)

      // A delayed focus animation is required for closing the top border when
      // animating everything back to their original positions.
      const animationDelay = 0.4 * baseDuration

      const handleBlur = useHandler(() => {
        if (active == null)
          focusAnimation.value = withDelay(
            animationDelay,
            withTiming(0, { duration: baseDuration })
          )

        if (onBlur != null) onBlur()
        setIsFocused(false)
      })
      const handleClearPress = useHandler(() => {
        clear()
      })
      const handleCancelPress = useHandler(() => {
        clear()
        blur()
        if (props.onCancel != null) props.onCancel()
      })
      const handleFocus = useHandler(() => {
        if (active == null)
          focusAnimation.value = withTiming(1, { duration: baseDuration })
        if (onFocus != null) onFocus()
        setIsFocused(true)
      })
      const handleSubmitEditing = useHandler(() => {
        if (onSubmitEditing != null) onSubmitEditing()
      })

      React.useEffect(() => {
        if (active == null) return
        focusAnimation.value = active
          ? withTiming(1, { duration: baseDuration })
          : withDelay(animationDelay, withTiming(0, { duration: baseDuration }))
      }, [active, focusAnimation, baseDuration, animationDelay])

      // --------------------------------------------------------------------
      // Colors
      // --------------------------------------------------------------------

      const placeholderTextColor = useMemo(() => {
        return disabled
          ? theme.textInputPlaceholderColorDisabled
          : isFocused
          ? theme.textInputPlaceholderColorFocused
          : theme.textInputPlaceholderColor
      }, [
        disabled,
        isFocused,
        theme.textInputPlaceholderColor,
        theme.textInputPlaceholderColorDisabled,
        theme.textInputPlaceholderColorFocused
      ])
      const interpolateInputBackgroundColor = useAnimatedColorInterpolateFn(
        theme.textInputBackgroundColor,
        theme.textInputBackgroundColorFocused,
        theme.textInputBackgroundColorDisabled
      )
      const interpolateOutlineColor = useAnimatedColorInterpolateFn(
        theme.textInputBorderColor,
        theme.textInputBorderColorFocused,
        theme.textInputBorderColorDisabled
      )
      const interpolateTextColor = useAnimatedColorInterpolateFn(
        theme.textInputTextColor,
        theme.textInputTextColorFocused,
        theme.textInputTextColorDisabled
      )
      const interpolateIconColor = useAnimatedColorInterpolateFn(
        theme.textInputIconColor,
        theme.textInputIconColorFocused,
        theme.textInputIconColorDisabled
      )
      const iconColor = useDerivedValue(() =>
        interpolateIconColor(focusAnimation, disableAnimation)
      )

      // --------------------------------------------------------------------
      // Styles
      // --------------------------------------------------------------------

      const backIconStyle = useAnimatedStyle(() => {
        const scale = isIos ? 0 : focusAnimation.value
        return {
          transform: [{ scale }],
          marginRight: (scale - 1) * themeRem
        }
      })

      const leftIconStyle = useAnimatedStyle(() => {
        const scale = !hasIcon
          ? 0
          : textProgress.value > 0 && active !== true
          ? 0
          : 1 - focusAnimation.value
        return {
          transform: [{ scale }],
          marginRight: (scale - 1) * themeRem
        }
      })

      const clearIconStyle = useAnimatedStyle(() => {
        const scale = textProgress.value > 0 ? 1 : focusAnimation.value
        return {
          transform: [{ scale }],
          marginLeft: (scale - 1) * themeRem
        }
      })

      const inputContainerStyle = useAnimatedStyle(() => {
        'worklet'
        const scale = scaleProp?.value ?? 1
        return {
          backgroundColor: interpolateInputBackgroundColor(
            focusAnimation,
            disableAnimation
          ),
          borderColor: interpolateOutlineColor(
            focusAnimation,
            disableAnimation
          ),
          opacity: interpolate(scale, [1, 0.5], [1, 0]),
          transform: [
            {
              scale: interpolate(scale, [1, 0], [1, 0.75])
            }
          ]
        }
      })

      const textInputStyle = useAnimatedStyle(() => ({
        color: interpolateTextColor(focusAnimation, disableAnimation)
      }))

      return (
        <View style={[styles.container, layoutStyle]}>
          <EdgeTouchableWithoutFeedback
            accessible={false}
            testID={testID}
            onPress={() => {
              focus()
            }}
          >
            <Animated.View style={[styles.inputContainer, inputContainerStyle]}>
              {Icon == null ? null : (
                <Animated.View style={[styles.iconContainer, leftIconStyle]}>
                  <Icon color={iconColor} />
                </Animated.View>
              )}
              <TouchableOpacity
                accessible
                hitSlop={theme.rem(0.75)}
                testID={`${testID}.doneButton`}
                onPress={handleCancelPress}
              >
                <Animated.View style={[styles.iconContainer, backIconStyle]}>
                  <ChevronLeftAnimated color={iconColor} />
                </Animated.View>
              </TouchableOpacity>

              <AnimatedTextInput
                allowFontScaling={false}
                accessible
                ref={inputRef}
                keyboardType={keyboardType}
                returnKeyType={returnKeyType}
                accessibilityState={{ disabled }}
                autoFocus={autoFocus}
                {...textProps}
                placeholder={placeholder}
                placeholderTextColor={placeholderTextColor}
                selectionColor={theme.textInputSelectionColor}
                style={[styles.textInput, textInputStyle]}
                testID={`${testID}.textInput`}
                textAlignVertical="top"
                // Callbacks:
                onBlur={handleBlur}
                onChangeText={handleChangeText}
                onFocus={handleFocus}
                onSubmitEditing={handleSubmitEditing}
                maxLength={maxLength}
                // Other Props:
                autoCapitalize={autoCapitalize}
                autoCorrect={autoCorrect}
                submitBehavior={blurOnSubmit ? 'blurAndSubmit' : 'submit'}
                secureTextEntry={secureTextEntry}
              />

              <TouchableOpacity
                accessible
                hitSlop={theme.rem(1)}
                testID={`${testID}.clearIcon`}
                onPress={handleClearPress}
              >
                <Animated.View style={[styles.iconContainer, clearIconStyle]}>
                  <CloseIconAnimated color={iconColor} />
                </Animated.View>
              </TouchableOpacity>
            </Animated.View>
          </EdgeTouchableWithoutFeedback>
          {isIos && (isFocused || active === true) ? (
            <TouchableOpacity
              accessible
              onPress={handleCancelPress}
              testID={`${testID}.cancelButton`}
              style={styles.cancelButton}
            >
              <UnscaledText
                ellipsizeMode="clip"
                numberOfLines={1}
                style={styles.cancelText}
              >
                {lstrings.string_cancel_cap}
              </UnscaledText>
            </TouchableOpacity>
          ) : null}
        </View>
      )
    }
  )
  Component.displayName = 'MeasureSimpleTextInput'
  return Component
}

const getStyles = cacheStyles((theme: Theme) => ({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center'
  },
  inputContainer: {
    alignItems: 'center',
    borderWidth: theme.textInputBorderWidth,
    borderRadius: theme.rem(theme.textInputBorderRadius),
    flexDirection: 'row',
    flexGrow: 1,
    flexShrink: 1,
    paddingHorizontal: theme.rem(1),
    paddingVertical: theme.rem(0.75)
  },
  iconContainer: {
    width: theme.rem(1),
    height: theme.rem(1)
  },
  textInput: {
    flex: 1,
    fontFamily: theme.fontFaceDefault,
    paddingHorizontal: theme.rem(0.5),
    paddingVertical: 0,
    margin: 0,
    fontSize: theme.rem(1)
  },

  cancelButton: {
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: theme.rem(0.5)
  },
  cancelText: {
    color: theme.textInputIconColorFocused,
    fontFamily: theme.fontFaceDefault,
    fontSize: theme.rem(1),
    includeFontPadding: false,
    textAlign: 'center',
    whiteSpace: 'nowrap',
    marginHorizontal: theme.rem(0.5),
    flexShrink: 0
  }
}))

type ColorInterpolateFn = (
  focusValue: SharedValue<number>,
  disabledValue: SharedValue<number>
) => string

function useAnimatedColorInterpolateFn(
  fromColor: string,
  toColor: string,
  disabledColor: string
): ColorInterpolateFn {
  const interpolateFn = useMemo(() => {
    return (
      focusValue: SharedValue<number>,
      disabledValue: SharedValue<number>
    ) => {
      'worklet'
      const interFocusColor = interpolateColor(
        focusValue.value,
        [0, 1],
        [fromColor, toColor]
      )
      return interpolateColor(
        disabledValue.value,
        [0, 1],
        [interFocusColor, disabledColor]
      )
    }
  }, [fromColor, toColor, disabledColor])

  return interpolateFn
}
