/**
 * IMPORTANT: Changes in this file MUST be synced between edge-react-gui and
 * edge-login-ui-rn!
 */

import * as React from 'react'
import { useMemo } from 'react'
import {
  ActivityIndicator,
  Platform,
  TextInput,
  type TextInputProps,
  TouchableOpacity,
  View
} from 'react-native'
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

import { useHandler } from '../../hooks/useHandler'
import {
  type LayoutStyle,
  type LayoutStyleProps,
  useLayoutStyle
} from '../../hooks/useLayoutStyle'
import {
  formatNumberInput,
  formatToNativeNumber,
  isValidInput
} from '../../locales/intl'
import { EdgeTouchableWithoutFeedback } from '../common/EdgeTouchableWithoutFeedback'
import { styled, styledWithRef } from '../hoc/styled'
import {
  type AnimatedIconComponent,
  CloseIconAnimated,
  EyeIconAnimated
} from '../icons/ThemedIcons'
import { useTheme } from '../services/ThemeContext'
import { UnscaledText } from '../text/UnscaledText'

const AnimatedTextInput = Animated.createAnimatedComponent(TextInput)
const isAndroid = Platform.OS === 'android'

/**
 * Builds the test ID for a sub-part of the input, such as `.textInput` or
 * `.clearIcon`. Returns undefined when the caller gave no `testID`, so we
 * never emit ids like `undefined.textInput`.
 */
const getSubTestId = (
  testID: string | undefined,
  part: string
): string | undefined => (testID == null ? undefined : `${testID}.${part}`)

export type FilledTextInputReturnKeyType =
  | 'done'
  | 'go'
  | 'next'
  | 'search'
  | 'send'
  | 'none' // Defaults to 'done'

export interface FilledTextInputBaseProps extends LayoutStyleProps {
  // Contents:
  value: string
  error?: string
  valid?: string
  placeholder?: string
  numeric?: boolean
  minDecimals?: number
  maxDecimals?: number

  // Appearance:
  clearIcon?: boolean
  iconComponent?: AnimatedIconComponent | null
  /** Defaults to 'false' */
  multiline?: boolean
  scale?: SharedValue<number>
  showSpinner?: boolean
  /** Text input is left-left justified with a persistent prefix */
  prefix?: string
  /** Text input is right-right justified with a persistent suffix */
  suffix?: string
  textsizeRem?: number
  expand?: boolean

  // Callbacks:
  onBlur?: () => void
  onChangeText?: (text: string) => void
  onClear?: () => void
  onFocus?: () => void
  /**
   * Transform input text before it's displayed and passed to onChangeText.
   * This function is called on every keystroke to validate and/or format the input.
   * The transformed value is applied using setNativeProps to avoid cursor jumping.
   *
   * @param input - The raw input string from the user's keystroke
   * @returns The transformed string to display and pass to onChangeText
   *
   * @example
   * // Remove all non-numeric characters
   * transformInput={(input) => input.replace(/[^0-9]/g, '')}
   *
   * @example
   * // Limit to 2 decimal places
   * transformInput={(input) => {
   *   const parts = input.split('.')
   *   if (parts.length > 2) return currentValue // Reject multiple dots
   *   if (parts[1]?.length > 2) {
   *     return parts[0] + '.' + parts[1].slice(0, 2)
   *   }
   *   return input
   * }}
   */
  transformInput?: (input: string) => string

  // Other React Native TextInput properties:
  /**  Defaults to 'sentences' */
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters'
  autoComplete?: TextInputProps['autoComplete']
  /** Defaults to 'false' */
  autoCorrect?: boolean
  /** Defaults to 'true' */
  blurOnSubmit?: boolean
  keyboardType?:
    | 'default'
    | 'number-pad'
    | 'decimal-pad'
    | 'numeric'
    | 'email-address'
    | 'phone-pad'
    | 'visible-password' // Defaults to 'default'
  /** Minimum number of input characters */
  minLength?: number
  /** Maximum number of input characters */
  maxLength?: number
  /** Hide the character count display when maxLength is set. Defaults to false */
  hideCharacterCount?: boolean
  onSubmitEditing?: () => void
  /** Defaults to 'done' */
  returnKeyType?: FilledTextInputReturnKeyType

  secureTextEntry?: boolean
  testID?: string
  /** Unless 'autoFocus' is passed explicitly in the props, Search Bars
   * 'autoFocus' and 'regular' text inputs don't. */
  autoFocus?: boolean // Defaults to 'true'

  /**
   * autoSelect: If true, the text input will be selected when focused.
   */
  autoSelect?: boolean

  /** Unless 'blurOnClear' is passed explicitly in the props, Search Bars calls
   * 'blur' when cleared and text inputs don't call 'blur' when cleared.
   * Defaults to 'false' */
  blurOnClear?: boolean

  /** Whether the text input is disabled. If 'true', the component will be
   * grayed out.
   * Defaults to 'false' */
  disabled?: boolean

  /** Number of lines in multiline configuration. Useful for scrolling
   * containers that won't cause this component to shrink.
   * Defaults to 20.
   */
  numberOfLines?: number
}

export type ModalFilledTextInputProps = Omit<
  FilledTextInputBaseProps,
  keyof LayoutStyle
>

/**
 * FilledTextInput with standard `around=0.5` UI4 margins, for use in modals
 */
export const ModalFilledTextInput = React.forwardRef<
  FilledTextInputRef,
  ModalFilledTextInputProps
>((props, ref) => <FilledTextInput ref={ref} {...props} aroundRem={0.5} />)

/**
 * Type definitions for our static methods.
 * Create a ref object using `useRef<FilledTextInputRef>(null)` or
 * `const ref = createRef<FilledTextInputRef>()`
 */
export interface FilledTextInputRef {
  focus: () => void
  blur: () => void
  isFocused: () => boolean
  clear: () => void
  setNativeProps: (nativeProps: object) => void
}

/**
 * Raw FilledTextInput that includes no built-in margins. Not meant to be used
 * by top-level parents, but rather as a raw building block to build a child
 * component with some fixed margins according to the child use case.
 */
export const FilledTextInput = React.forwardRef<
  FilledTextInputRef,
  FilledTextInputBaseProps
>((props: FilledTextInputBaseProps, ref) => {
  const {
    // Contents:
    error,
    placeholder,
    valid,
    value,
    numeric,
    minDecimals,
    maxDecimals,

    // Appearance:
    clearIcon = true,
    iconComponent,
    multiline = false,
    scale: scaleProp,
    showSpinner = false,
    prefix,
    suffix,
    numberOfLines = 20,

    // Callbacks:
    onBlur,
    onChangeText,
    onClear,
    onFocus,
    transformInput,
    onSubmitEditing,

    // TextInput:
    autoCapitalize = props.secureTextEntry === true ? 'none' : undefined,
    autoComplete,
    autoCorrect = false,
    autoFocus = false,
    autoSelect = false,
    blurOnClear = false,
    blurOnSubmit,
    disabled = false,
    keyboardType,
    minLength,
    maxLength,
    hideCharacterCount = false,
    secureTextEntry = false,
    testID,
    textsizeRem,
    expand = false,
    ...marginRemProps
  } = props
  const returnKeyType =
    Platform.OS === 'ios' && props.returnKeyType === 'none'
      ? undefined
      : props.returnKeyType
  const theme = useTheme()
  const themeRem = theme.rem(1)

  const LeftIcon = iconComponent
  const hasIcon = LeftIcon != null

  const displayValue = React.useMemo(() => {
    if (numeric === true && value !== '') {
      return formatNumberInput(value, { minDecimals, maxDecimals })
    }
    return value
  }, [maxDecimals, minDecimals, numeric, value])
  const sharedDisplayValue = useSharedValue(displayValue)

  // TODO: Remove aroundRem=0 prop once this component's design consideration
  // has changed to expecting 0.5rem default margins.
  const marginRemStyle = useLayoutStyle({ aroundRem: 0, ...marginRemProps })

  // Show/Hide password input:
  const [hidePassword, setHidePassword] = React.useState(secureTextEntry)
  const handleHidePassword = (): void => {
    setHidePassword(!hidePassword)
  }

  // Imperative methods:
  const inputRef = useAnimatedRef<TextInput>()
  function blur(): void {
    if (inputRef.current != null) inputRef.current.blur()
  }
  function clear(): void {
    if (blurOnClear || sharedDisplayValue.value === '') blur()
    if (inputRef.current != null) inputRef.current.clear()
    handleChangeText('')
    if (onClear != null) onClear()
  }
  function focus(): void {
    if (inputRef.current != null && !disabled) inputRef.current.focus()
  }
  function isFocused(): boolean {
    return inputRef.current != null ? inputRef.current.isFocused() : false
  }
  function setNativeProps(nativeProps: object): void {
    if (inputRef.current != null) inputRef.current.setNativeProps(nativeProps)
  }
  function selectAll(): void {
    if (inputRef.current != null)
      inputRef.current.setSelection(0, sharedDisplayValue.value.length)
  }
  React.useImperativeHandle(ref, () => ({
    blur,
    clear,
    focus,
    isFocused,
    setNativeProps
  }))

  // This fixes RN bugs with controlled TextInput components.
  // By avoiding the `value` prop for the TextInput, we can avoid the bugs.
  // So an alternative to using the `value` prop, is to imperatively set the,
  // TextInput's text value using `setNativeProps({ text: value })`.
  // We do this only if the `value` prop from this component has changed.
  React.useEffect(() => {
    if (inputRef.current != null && displayValue !== sharedDisplayValue.value) {
      sharedDisplayValue.value = displayValue
      inputRef.current.setNativeProps({ text: displayValue })
    }
  }, [displayValue, inputRef, sharedDisplayValue])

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
    focusAnimation.value = withDelay(
      animationDelay,
      withTiming(0, { duration: baseDuration })
    )
    if (onBlur != null) onBlur()
  })

  const handleChangeText = useHandler((value: string) => {
    let transformedValue =
      transformInput != null ? transformInput(value) : value

    if (numeric === true && transformedValue !== '') {
      if (isValidInput(transformedValue)) {
        transformedValue = formatToNativeNumber(transformedValue)
        sharedDisplayValue.value = formatNumberInput(transformedValue, {
          minDecimals,
          maxDecimals
        })
      } else {
        transformedValue = formatToNativeNumber(sharedDisplayValue.value)
      }
    } else {
      sharedDisplayValue.value = transformedValue
    }

    if (inputRef.current != null) {
      if (autoSelect) {
        setNativeProps({ selection: {}, text: sharedDisplayValue.value })
      } else {
        setNativeProps({ text: sharedDisplayValue.value })
      }
    }

    if (props.onChangeText != null) props.onChangeText(transformedValue)
  })
  const handleClearPress = useHandler(() => {
    clear()
  })
  const handleFocus = useHandler(() => {
    focusAnimation.value = withTiming(1, { duration: baseDuration })
    if (autoSelect) {
      setNativeProps({
        selectTextOnFocus: true
      })
      selectAll()
    }
    if (onFocus != null) onFocus()
  })
  const handleSubmitEditing = useHandler(() => {
    if (onSubmitEditing != null) onSubmitEditing()
  })

  const leftIconSize = useDerivedValue(() => {
    const hasValue = sharedDisplayValue.value !== ''
    return hasIcon
      ? hasValue
        ? 0
        : interpolate(focusAnimation.value, [0, 1], [themeRem, 0])
      : 0
  })
  const rightIconSize = useDerivedValue(() => {
    const hasValue = sharedDisplayValue.value !== ''
    return clearIcon
      ? hasValue
        ? themeRem
        : focusAnimation.value * themeRem
      : 0
  })

  const scale = useDerivedValue(() => scaleProp?.value ?? 1)

  const interpolateIconColor = useAnimatedColorInterpolateFn(
    theme.textInputIconColor,
    theme.textInputIconColorFocused,
    theme.textInputIconColorDisabled
  )
  const iconColor = useDerivedValue(() =>
    interpolateIconColor(focusAnimation, disableAnimation)
  )

  const focusValue = useDerivedValue(() => {
    const hasValue = sharedDisplayValue.value !== ''
    return hasValue ? 1 : focusAnimation.value
  })

  // Character Limit:
  const charactersLeft =
    maxLength === undefined || hideCharacterCount
      ? ''
      : `${maxLength - sharedDisplayValue.value.length}`

  // Check if below minimum length
  const isBelowMinLength =
    minLength !== undefined && sharedDisplayValue.value.length < minLength

  // HACK: Some Android devices/versions, mostly Samsung, have a bug where the
  // text input always blurs immediately after focusing.
  const hackKeyboardType =
    isAndroid &&
    !secureTextEntry && // Don't apply this hack if we are intentionally doing a secure text entry
    !hidePassword &&
    (keyboardType == null || keyboardType === 'default')
      ? 'visible-password'
      : keyboardType

  return (
    <OuterContainer
      multiline={multiline}
      marginRemStyle={marginRemStyle}
      flexGrow={expand ? 1 : undefined}
    >
      <EdgeTouchableWithoutFeedback
        accessible={false}
        testID={testID}
        onPress={() => {
          focus()
        }}
      >
        <Container
          disableAnimation={disableAnimation}
          focusAnimation={focusAnimation}
          multiline={multiline}
          scale={scale}
        >
          <SideContainer scale={leftIconSize}>
            {LeftIcon == null ? null : (
              <LeftIcon color={iconColor} size={leftIconSize} />
            )}
          </SideContainer>

          <InnerContainer
            focusValue={focusValue}
            hasPlaceholder={placeholder != null}
          >
            {placeholder == null ? null : (
              <Placeholder shift={focusValue}>
                <PlaceholderText
                  allowFontScaling={false}
                  disableAnimation={disableAnimation}
                  ellipsizeMode="tail"
                  focusAnimation={focusAnimation}
                  numberOfLines={1}
                  scale={scale}
                  shift={focusValue}
                  textsizeRem={textsizeRem}
                >
                  {placeholder}
                </PlaceholderText>
              </Placeholder>
            )}

            {prefix == null ? null : (
              <PrefixAnimatedText
                allowFontScaling={false}
                visibility={focusValue}
              >
                {prefix}
              </PrefixAnimatedText>
            )}
            <StyledAnimatedTextInput
              allowFontScaling={false}
              accessible
              editable={!disabled}
              ref={inputRef}
              keyboardType={hackKeyboardType}
              returnKeyType={returnKeyType}
              accessibilityState={{ disabled }}
              autoFocus={autoFocus}
              defaultValue={displayValue}
              disableAnimation={disableAnimation}
              focusAnimation={focusAnimation}
              multiline={multiline}
              selectionColor={theme.textInputSelectionColor}
              testID={getSubTestId(testID, 'textInput')}
              textAlignVertical="top"
              textsizeRem={textsizeRem}
              scale={scale}
              // Callbacks:
              onBlur={handleBlur}
              onChangeText={handleChangeText}
              onFocus={handleFocus}
              onSubmitEditing={handleSubmitEditing}
              maxLength={maxLength}
              // Other Props:
              autoCapitalize={autoCapitalize}
              autoCorrect={autoCorrect}
              autoComplete={autoComplete}
              blurOnSubmit={multiline ? false : blurOnSubmit}
              secureTextEntry={secureTextEntry ? hidePassword : undefined}
              numberOfLines={multiline ? numberOfLines : undefined}
            />
            {suffix == null ? null : <SuffixText>{suffix}</SuffixText>}
          </InnerContainer>

          {showSpinner ? <ActivityIndicator /> : null}
          {secureTextEntry ? (
            <TouchContainer
              extendTappable="leftOnly"
              testID={getSubTestId(testID, 'eyeIcon')}
              onPress={handleHidePassword}
            >
              <IconContainer>
                <EyeIconAnimated
                  accessible
                  color={iconColor}
                  off={!hidePassword}
                />
              </IconContainer>
            </TouchContainer>
          ) : null}

          <TouchContainer
            extendTappable={secureTextEntry ? 'rightOnly' : 'full'}
            accessible
            onPress={handleClearPress}
            testID={getSubTestId(testID, 'clearIcon')}
          >
            <SideContainer scale={rightIconSize}>
              <CloseIconAnimated color={iconColor} size={rightIconSize} />
            </SideContainer>
          </TouchContainer>
        </Container>
      </EdgeTouchableWithoutFeedback>
      {valid != null || error != null || charactersLeft !== '' ? (
        <MessagesContainer noLayoutFlow={charactersLeft === ''}>
          <Message mode={error != null ? 'danger' : undefined}>
            {valid ?? error ?? null}
          </Message>
          <Message mode={isBelowMinLength ? 'warn' : undefined}>
            {charactersLeft}
          </Message>
        </MessagesContainer>
      ) : null}
    </OuterContainer>
  )
})

const OuterContainer = styled(View)<{
  multiline: boolean
  marginRemStyle: LayoutStyle
  flexGrow?: number
}>(theme => ({ multiline, marginRemStyle, flexGrow }) => ({
  ...marginRemStyle,
  flexGrow: multiline ? 1 : flexGrow,
  flexShrink: multiline ? 1 : undefined
}))

const Container = styled(Animated.View)<{
  disableAnimation: SharedValue<number>
  focusAnimation: SharedValue<number>
  multiline: boolean
  scale: SharedValue<number>
}>(theme => ({ disableAnimation, focusAnimation, multiline, scale }) => {
  const rem = theme.rem(1)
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

  return [
    {
      flexGrow: multiline ? 1 : undefined,
      flexShrink: multiline ? 1 : undefined,
      alignItems: multiline ? 'stretch' : 'center',
      borderWidth: theme.textInputBorderWidth,
      borderRadius: theme.rem(0.5),
      flexDirection: 'row',
      paddingHorizontal: theme.rem(0.75)
    },
    useAnimatedStyle(() => ({
      backgroundColor: interpolateInputBackgroundColor(
        focusAnimation,
        disableAnimation
      ),
      borderColor: interpolateOutlineColor(focusAnimation, disableAnimation),
      opacity: interpolate(scale.value, [1, 0.5], [1, 0]),
      marginHorizontal: interpolate(scale.value, [1, 0], [0, 2 * rem]),
      paddingVertical: scale.value * rem
    }))
  ]
})

/**
 * extendTappable: Which horizontal side of the icon do we want to increase
 * tappable area? 'full' means both left and right sides.
 */
const TouchContainer = styled(TouchableOpacity)<{
  extendTappable: 'leftOnly' | 'rightOnly' | 'full'
}>(theme => ({ extendTappable }) => {
  // Increase tappable area with padding, while net 0 with negative margin to
  // visually appear as if 0 margins/padding
  const tapArea =
    extendTappable === 'leftOnly'
      ? {
          paddingLeft: theme.rem(1),
          marginLeft: -theme.rem(1)
        }
      : extendTappable === 'rightOnly'
      ? {
          paddingRight: theme.rem(1),
          marginRight: -theme.rem(1)
        }
      : // extendTappable === 'full'
        {
          marginHorizontal: -theme.rem(1),
          paddingHorizontal: theme.rem(1)
        }

  return {
    paddingVertical: theme.rem(1.25),
    marginVertical: -theme.rem(1.25),
    ...tapArea
  }
})

const IconContainer = styled(View)(theme => ({
  paddingHorizontal: theme.rem(0.25)
}))

const SideContainer = styled(Animated.View)<{ scale: SharedValue<number> }>(
  theme =>
    ({ scale }) => {
      return [
        {
          alignItems: 'stretch',
          aspectRatio: 1
        },
        useAnimatedStyle(() => ({
          width: scale.value,
          opacity: scale.value
        }))
      ]
    }
)

const InnerContainer = styled(Animated.View)<{
  focusValue: SharedValue<number>
  hasPlaceholder: boolean
}>(theme => ({ hasPlaceholder, focusValue }) => {
  const rem = theme.rem(1)

  // Need 2 pixels of shift given a 16 point rem settings
  const androidHShift = isAndroid ? rem / 8 : 0

  return [
    {
      left: androidHShift,
      flex: 1,
      flexDirection: 'row',
      alignItems: 'flex-start',
      alignSelf: 'flex-start'
    },
    useAnimatedStyle(() => {
      const shiftValue = interpolate(focusValue.value, [0, 1], [0, rem * 0.5])
      return {
        marginTop: hasPlaceholder ? shiftValue : undefined,
        marginBottom: hasPlaceholder ? -shiftValue : undefined
      }
    })
  ]
})

const PrefixAnimatedText = styled(Animated.Text)<{
  visibility: SharedValue<number>
}>(theme => ({ visibility }) => {
  const rem = theme.rem(1)

  return [
    {
      color: theme.secondaryText,
      fontFamily: theme.fontFaceDefault,
      fontSize: theme.rem(1),
      includeFontPadding: false
    },
    useAnimatedStyle(() => {
      return {
        opacity: visibility.value,
        transform: [
          { translateY: (1 - visibility.value) * rem },
          { scale: visibility.value }
        ]
      }
    })
  ]
})

const SuffixText = styled(UnscaledText)(theme => {
  return {
    color: theme.secondaryText,
    fontFamily: theme.fontFaceDefault,
    fontSize: theme.rem(1),
    includeFontPadding: false,
    marginRight: theme.rem(0.5)
  }
})

const Placeholder = styled(Animated.View)<{ shift: SharedValue<number> }>(
  theme =>
    ({ shift }) => {
      const rem = theme.rem(1)
      const androidVShift = isAndroid ? rem / 16 : 0
      return [
        {
          position: 'absolute',
          top: androidVShift,
          left: rem * 0.4,
          right: 0,
          alignItems: 'flex-start',
          justifyContent: 'center',
          paddingHorizontal: theme.rem(0),
          paddingVertical: 0,
          margin: 0
        },
        useAnimatedStyle(() => ({
          transform: [
            {
              translateY: interpolate(shift.value, [0, 1], [0, -1 * rem])
            },
            {
              translateX: interpolate(shift.value, [0, 1], [0, -0.4 * rem])
            }
          ]
        }))
      ]
    }
)

const PlaceholderText = styled(Animated.Text)<{
  disableAnimation: SharedValue<number>
  focusAnimation: SharedValue<number>
  scale: SharedValue<number>
  shift: SharedValue<number>
  textsizeRem?: number
}>(
  theme =>
    ({ disableAnimation, focusAnimation, scale, shift, textsizeRem }) => {
      const themeRem = theme.rem(1)
      const interpolatePlaceholderTextColor = useAnimatedColorInterpolateFn(
        theme.textInputPlaceholderColor,
        theme.textInputPlaceholderColorFocused,
        theme.textInputPlaceholderColorDisabled
      )

      return [
        {
          fontFamily: theme.fontFaceDefault,
          fontSize: theme.rem(1),
          includeFontPadding: false
        },
        useAnimatedStyle(() => {
          const fontSizeBase = themeRem * (textsizeRem ?? scale.value)
          const fontSizeScaled = themeRem * scale.value * 0.75
          return {
            color: interpolatePlaceholderTextColor(
              focusAnimation,
              disableAnimation
            ),
            // Clamp in case an animated scale passes through 0:
            fontSize: Math.max(
              interpolate(shift.value, [0, 1], [fontSizeBase, fontSizeScaled]),
              1
            )
          }
        })
      ]
    }
)

const StyledAnimatedTextInput = styledWithRef(AnimatedTextInput)<{
  disableAnimation: SharedValue<number>
  focusAnimation: SharedValue<number>
  scale: SharedValue<number>
  textsizeRem?: number
}>(theme => ({ disableAnimation, focusAnimation, scale, textsizeRem }) => {
  const rem = theme.rem(textsizeRem ?? 1)
  const interpolateTextColor = useAnimatedColorInterpolateFn(
    theme.textInputTextColor,
    theme.textInputTextColorFocused,
    theme.textInputTextColorDisabled
  )
  // Need 2 pixels of shift given a 16 point rem settings
  // This is due to Android rendering a text input vertically lower
  // than a Text field by ~2 pixels
  const androidVShift = isAndroid ? rem / 8 : 0

  return [
    {
      color: theme.textInputBackgroundColor,
      flexGrow: 1,
      flexShrink: 1,
      fontFamily: theme.fontFaceDefault,
      paddingHorizontal: 0,
      paddingVertical: 0,
      transform: [{ translateY: -androidVShift }],
      margin: 0
    },
    useAnimatedStyle(() => ({
      color: interpolateTextColor(focusAnimation, disableAnimation),
      // Fabric on Android throws on non-positive font sizes; clamp in case
      // an animated scale passes through 0:
      fontSize: Math.max(scale.value * rem, 1)
    }))
  ]
})

const MessagesContainer = styled(Animated.View)<{ noLayoutFlow?: boolean }>(
  theme => props =>
    [
      {
        flexDirection: 'row',
        justifyContent: 'space-between',
        paddingHorizontal: theme.rem(0.5),
        height: theme.rem(1)
      },
      props.noLayoutFlow === true
        ? {
            // HACK: If this field has a potential error message, counter-act the
            // layout flow to avoid the effect of the error message's appearance
            // pushing components below the this text field down.
            // If there's a counter, this field is already taking up the maximum
            // amount of vertical space, so the above is not an issue.
            marginBottom: -theme.rem(1)
          }
        : {}
    ]
)

const Message = styled(UnscaledText)<{ mode?: 'danger' | 'warn' }>(
  theme => props => ({
    color:
      props.mode === 'danger'
        ? theme.dangerText
        : props.mode === 'warn'
        ? theme.warningText
        : theme.secondaryText,
    fontFamily: theme.fontFaceDefault,
    fontSize: theme.rem(0.75),
    includeFontPadding: false
  })
)

function useAnimatedColorInterpolateFn(
  fromColor: string,
  toColor: string,
  disabledColor: string
): (
  focusValue: SharedValue<number>,
  disabledValue: SharedValue<number>
) => string {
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
