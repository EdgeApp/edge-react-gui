/**
 * IMPORTANT: Changes in this file MUST be synced between edge-react-gui and
 * edge-login-ui-rn! The two differ only in the "disable animations" setting,
 * which the login UI does not have, and in the props that only one of them
 * has.
 */

import * as React from 'react'
import { useMemo } from 'react'
import {
  ActivityIndicator,
  Platform,
  StyleSheet,
  TextInput,
  type TextInputProps,
  TouchableOpacity,
  View
} from 'react-native'
import Animated, {
  interpolate,
  interpolateColor,
  ReduceMotion,
  type SharedValue,
  useAnimatedRef,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming
} from 'react-native-reanimated'
import { runOnJS } from 'react-native-worklets'

import { getDeviceSettings } from '../../actions/DeviceSettingsActions'
import { useHandler } from '../../hooks/useHandler'
import {
  type LayoutStyle,
  type LayoutStyleProps,
  useLayoutStyle
} from '../../hooks/useLayoutStyle'
import { useMount } from '../../hooks/useMount'
import { useTextInputSync } from '../../hooks/useTextInputSync'
import {
  formatNumberInput,
  formatToNativeNumber,
  isValidInput
} from '../../locales/intl'
import { AnimatedWidthSlot } from '../common/AnimatedWidthSlot'
import { DEFAULT_ANIMATION_DURATION_MS } from '../common/EdgeAnim'
import { EdgeTouchableWithoutFeedback } from '../common/EdgeTouchableWithoutFeedback'
import { FadeView } from '../common/FadeView'
import { styled, styledWithRef } from '../hoc/styled'
import {
  type AnimatedIconComponent,
  CloseIconAnimated,
  EyeIconAnimated
} from '../icons/ThemedIcons'
import { useTheme } from '../services/ThemeContext'
import { UnscaledText } from '../text/UnscaledText'
import { opacityAt, sizeAt, textInputTiming } from './textInputMotion'

const AnimatedTextInput = Animated.createAnimatedComponent(TextInput)
const isAndroid = Platform.OS === 'android'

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
   * The cursor keeps its distance from the end of the text.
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
  const { getText, reportText, textProgress, textProps } = useTextInputSync(
    inputRef,
    displayValue
  )
  function blur(): void {
    if (inputRef.current != null) inputRef.current.blur()
  }
  function clear(): void {
    if (blurOnClear || getText() === '') blur()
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
      inputRef.current.setSelection(0, getText().length)
  }
  React.useImperativeHandle(ref, () => ({
    blur,
    clear,
    focus,
    isFocused,
    setNativeProps
  }))

  // Animates between 0 and 1 based our disabled state, starting at the
  // mounted state so the input doesn't flash its enabled look on entry:
  const disableAnimation = useSharedValue(disabled ? 1 : 0)
  React.useEffect(() => {
    disableAnimation.value = withTiming(disabled ? 1 : 0, textInputTiming)
  }, [disableAnimation, disabled])

  // Animates between 0 and 1 based on focus:
  const focusAnimation = useSharedValue(0)

  // A delayed focus animation is required for closing the top border when
  // animating everything back to their original positions.
  const animationDelay = 0.4 * DEFAULT_ANIMATION_DURATION_MS

  // Whether the focus alone holds the label at its raised place:
  const isFocusedRef = React.useRef(false)
  const [isRaisedByFocus, setIsRaisedByFocus] = React.useState(false)
  const handleFocusEnd = useHandler(() => {
    // The call can arrive after a blur:
    if (isFocusedRef.current) setIsRaisedByFocus(true)
  })

  const handleBlur = useHandler(() => {
    isFocusedRef.current = false
    setIsRaisedByFocus(false)
    focusAnimation.value = withDelay(
      animationDelay,
      withTiming(0, textInputTiming),
      ReduceMotion.Never
    )
    if (onBlur != null) onBlur()
  })

  const handleChangeText = useHandler((raw: string) => {
    let transformedValue = transformInput != null ? transformInput(raw) : raw
    let shown = transformedValue

    if (numeric === true && transformedValue !== '') {
      if (isValidInput(transformedValue)) {
        transformedValue = formatToNativeNumber(transformedValue)
        shown = formatNumberInput(transformedValue, {
          minDecimals,
          maxDecimals
        })
      } else {
        shown = getText()
        transformedValue = formatToNativeNumber(shown)
      }
    }

    reportText(raw, shown)
    if (autoSelect) setNativeProps({ selection: {} })

    if (onChangeText != null) onChangeText(transformedValue)
  })
  const handleClearPress = useHandler(() => {
    clear()
  })
  const handleFocus = useHandler(() => {
    isFocusedRef.current = true
    focusAnimation.value = withTiming(1, textInputTiming, finished => {
      'worklet'
      if (finished === true) runOnJS(handleFocusEnd)()
    })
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

  // A label that is not raised yet would cross a text that arrives. So the
  // commit that brings the text swaps it for one that fades in at its raised
  // place:
  const hasText = textProps.defaultValue !== ''
  const [arrivals, setArrivals] = React.useState({ count: 0, hasText })
  if (hasText !== arrivals.hasText) {
    const isCrossing = hasText && !isRaisedByFocus
    setArrivals({ count: arrivals.count + (isCrossing ? 1 : 0), hasText })
  }
  // The label's own progress, which only travels when a text leaves:
  const labelTextProgress = useSharedValue(hasText ? 1 : 0)
  React.useLayoutEffect(() => {
    labelTextProgress.value = hasText ? 1 : withTiming(0, textInputTiming)
  }, [hasText, labelTextProgress])
  const labelProgress = useDerivedValue(() =>
    Math.max(focusAnimation.value, labelTextProgress.value)
  )

  // The label, the prefix and the side icons make way for the focus, and for a
  // text in a field without focus. Under Reduce Motion they do it in one step,
  // while everything it moves is hidden:
  const isReducedMotion = useReducedMotion()
  const usedProgress = useDerivedValue(() =>
    Math.max(focusAnimation.value, textProgress.value)
  )
  const usedSize = useDerivedValue(() =>
    sizeAt(usedProgress.value, isReducedMotion)
  )
  const usedOpacity = useDerivedValue(() =>
    opacityAt(usedProgress.value, isReducedMotion)
  )
  // Only these move the line of text:
  const isTextMoved = hasIcon || placeholder != null || prefix != null
  const textOpacity = useDerivedValue(() =>
    isTextMoved ? usedOpacity.value : 1
  )
  const leftIconSize = useDerivedValue(() =>
    hasIcon ? (1 - usedSize.value) * themeRem : 0
  )
  const rightIconSize = useDerivedValue(() =>
    clearIcon ? usedSize.value * themeRem : 0
  )

  // The spinner's slot moves the suffix too:
  const slotOpacity = useSharedValue(1)
  const suffixOpacity = useDerivedValue(() =>
    Math.min(slotOpacity.value, usedOpacity.value)
  )

  const scale = useDerivedValue(() => scaleProp?.value ?? 1)

  const interpolateIconColor = useAnimatedColorInterpolateFn(
    theme.textInputIconColor,
    theme.textInputIconColorFocused,
    theme.textInputIconColorDisabled
  )
  const iconColor = useDerivedValue(() =>
    interpolateIconColor(focusAnimation, disableAnimation)
  )

  // Character Limit:
  const textLength = textProps.defaultValue.length
  const charactersLeft =
    maxLength === undefined || hideCharacterCount
      ? ''
      : `${maxLength - textLength}`

  // Check if below minimum length
  const isBelowMinLength = minLength !== undefined && textLength < minLength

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
          <SideContainer fade={usedOpacity} scale={leftIconSize}>
            {LeftIcon == null ? null : (
              <LeftIcon color={iconColor} size={leftIconSize} />
            )}
          </SideContainer>

          <InnerContainer
            focusValue={usedSize}
            hasPlaceholder={placeholder != null}
          >
            {placeholder == null ? null : (
              <Label
                key={arrivals.count}
                disableAnimation={disableAnimation}
                fade={usedOpacity}
                focusAnimation={focusAnimation}
                isArriving={arrivals.count > 0}
                progress={labelProgress}
                scale={scale}
                text={placeholder}
                textsizeRem={textsizeRem}
              />
            )}

            {prefix == null ? null : (
              <PrefixAnimatedText
                allowFontScaling={false}
                fade={usedOpacity}
                visibility={usedSize}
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
              disableAnimation={disableAnimation}
              fade={textOpacity}
              focusAnimation={focusAnimation}
              multiline={multiline}
              selectionColor={theme.textInputSelectionColor}
              testID={`${testID}.textInput`}
              textAlignVertical="top"
              textsizeRem={textsizeRem}
              scale={scale}
              {...textProps}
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
            {suffix == null ? null : (
              <SuffixAnimatedText allowFontScaling={false} fade={suffixOpacity}>
                {suffix}
              </SuffixAnimatedText>
            )}
          </InnerContainer>

          <SpinnerContainer fade={usedOpacity}>
            <AnimatedWidthSlot
              neighborOpacity={suffix == null ? undefined : slotOpacity}
              visible={showSpinner}
            >
              <ActivityIndicator />
            </AnimatedWidthSlot>
          </SpinnerContainer>
          {secureTextEntry ? (
            <TouchContainer
              extendTappable="leftOnly"
              testID={`${testID}.eyeIcon`}
              onPress={handleHidePassword}
            >
              <EyeContainer fade={usedOpacity}>
                <EyeGlyphs color={iconColor} off={!hidePassword} />
              </EyeContainer>
            </TouchContainer>
          ) : null}

          <TouchContainer
            extendTappable={secureTextEntry ? 'rightOnly' : 'full'}
            accessible
            onPress={handleClearPress}
            testID={`${testID}.clearIcon`}
          >
            <SideContainer fade={usedOpacity} scale={rightIconSize}>
              <CloseIconAnimated color={iconColor} size={rightIconSize} />
            </SideContainer>
          </TouchContainer>
        </Container>
      </EdgeTouchableWithoutFeedback>
      <MessagesContainer
        noLayoutFlow={charactersLeft === ''}
        pointerEvents="none"
      >
        <MessageSlot>
          <FadingMessage
            changes="fade"
            mode={error != null ? 'danger' : undefined}
            text={valid ?? error ?? ''}
          />
        </MessageSlot>
        <View>
          <FadingMessage
            changes="inPlace"
            mode={isBelowMinLength ? 'warn' : undefined}
            text={charactersLeft}
          />
        </View>
      </MessagesContainer>
    </OuterContainer>
  )
})

interface LabelProps {
  disableAnimation: SharedValue<number>
  /** The opacity of what moves with the line of text. */
  fade: SharedValue<number>
  focusAnimation: SharedValue<number>
  /** Fades in as it mounts, for a text that takes its place. */
  isArriving: boolean
  /** From its place inside the field, at 0, to its raised one, at 1. */
  progress: SharedValue<number>
  scale: SharedValue<number>
  text: string
  textsizeRem?: number
}

const Label: React.FC<LabelProps> = props => {
  const {
    disableAnimation,
    fade,
    focusAnimation,
    isArriving,
    progress,
    scale,
    text,
    textsizeRem
  } = props
  const isReducedMotion = useReducedMotion()

  const arrival = useSharedValue(isArriving ? 0 : 1)
  useMount(() => {
    arrival.value = withTiming(1, textInputTiming)
  })

  const shift = useDerivedValue(() => sizeAt(progress.value, isReducedMotion))
  const opacity = useDerivedValue(() =>
    Math.min(
      // Under Reduce Motion the line of text it sits on moves halfway:
      sizeAt(arrival.value, isReducedMotion),
      opacityAt(progress.value, isReducedMotion),
      fade.value
    )
  )

  return (
    <Placeholder fade={opacity} shift={shift}>
      <PlaceholderText
        allowFontScaling={false}
        disableAnimation={disableAnimation}
        ellipsizeMode="tail"
        focusAnimation={focusAnimation}
        numberOfLines={1}
        scale={scale}
        shift={shift}
        textsizeRem={textsizeRem}
      >
        {text}
      </PlaceholderText>
    </Placeholder>
  )
}

interface EyeGlyphsProps {
  color: SharedValue<string>
  off: boolean
}

/** Both of the eye's glyphs, of which one shows. */
const EyeGlyphs: React.FC<EyeGlyphsProps> = props => {
  const { color, off } = props
  const { disableAnimations } = getDeviceSettings()

  const offOpacity = useSharedValue(off ? 1 : 0)
  React.useEffect(() => {
    const target = off ? 1 : 0
    offOpacity.value = disableAnimations
      ? target
      : withTiming(target, textInputTiming)
  }, [disableAnimations, off, offOpacity])
  const onOpacity = useDerivedValue(() => 1 - offOpacity.value)

  return (
    <View>
      <EyeGlyph fade={onOpacity} isShown={!off}>
        <EyeIconAnimated accessible={!off} color={color} off={false} />
      </EyeGlyph>
      <EyeGlyph fade={offOpacity} isShown={off} isStacked>
        <EyeIconAnimated accessible={off} color={color} off />
      </EyeGlyph>
    </View>
  )
}

interface EyeGlyphProps {
  children: React.ReactNode
  fade: SharedValue<number>
  isShown: boolean
  /** Lies over the glyph before it. */
  isStacked?: boolean
}

const EyeGlyph: React.FC<EyeGlyphProps> = props => {
  const { children, fade, isShown, isStacked = false } = props
  const style = useAnimatedStyle(() => ({ opacity: fade.value }))
  return (
    <Animated.View
      accessibilityElementsHidden={!isShown}
      importantForAccessibility={isShown ? 'auto' : 'no-hide-descendants'}
      style={isStacked ? [StyleSheet.absoluteFill, style] : style}
    >
      {children}
    </Animated.View>
  )
}

interface FadingMessageProps {
  /** Whether a new text cross-fades with the old one, or takes its place. */
  changes: 'fade' | 'inPlace'
  mode?: MessageMode
  text: string
}

/**
 * A text under the field, which fades in and out. A new colour always
 * cross-fades. What the field mounts with is there at once.
 */
const FadingMessage: React.FC<FadingMessageProps> = props => {
  const { changes, mode, text } = props
  const key = `${mode ?? ''}:${changes === 'fade' ? text : ''}`

  const visible = text !== ''
  const [mountedKey, setMountedKey] = React.useState(visible ? key : undefined)
  if (mountedKey != null && (!visible || key !== mountedKey)) {
    setMountedKey(undefined)
  }

  return (
    <FadeView key={key} noFadeIn={key === mountedKey} visible={visible}>
      <Message mode={mode}>{text}</Message>
    </FadeView>
  )
}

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

const EyeContainer = styled(Animated.View)<{ fade: SharedValue<number> }>(
  theme =>
    ({ fade }) =>
      [
        { paddingHorizontal: theme.rem(0.25) },
        useAnimatedStyle(() => ({ opacity: fade.value }))
      ]
)

/** Gives the spinner's slot the height of the row. */
const SpinnerContainer = styled(Animated.View)<{ fade: SharedValue<number> }>(
  () =>
    ({ fade }) =>
      [
        { alignSelf: 'stretch', flexDirection: 'row' },
        useAnimatedStyle(() => ({ opacity: fade.value }))
      ]
)

const SideContainer = styled(Animated.View)<{
  fade: SharedValue<number>
  scale: SharedValue<number>
}>(theme => ({ fade, scale }) => {
  return [
    {
      alignItems: 'stretch',
      aspectRatio: 1
    },
    useAnimatedStyle(() => ({
      width: scale.value,
      opacity: Math.min(scale.value, fade.value)
    }))
  ]
})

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
  fade: SharedValue<number>
  visibility: SharedValue<number>
}>(theme => ({ fade, visibility }) => {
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
        opacity: Math.min(visibility.value, fade.value),
        transform: [
          { translateY: (1 - visibility.value) * rem },
          { scale: visibility.value }
        ]
      }
    })
  ]
})

const SuffixAnimatedText = styled(Animated.Text)<{
  fade: SharedValue<number>
}>(theme => ({ fade }) => [
  {
    color: theme.secondaryText,
    fontFamily: theme.fontFaceDefault,
    fontSize: theme.rem(1),
    includeFontPadding: false,
    marginRight: theme.rem(0.5)
  },
  useAnimatedStyle(() => ({ opacity: fade.value }))
])

const Placeholder = styled(Animated.View)<{
  fade: SharedValue<number>
  shift: SharedValue<number>
}>(theme => ({ fade, shift }) => {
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
      opacity: fade.value,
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
})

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
  fade: SharedValue<number>
  focusAnimation: SharedValue<number>
  scale: SharedValue<number>
  textsizeRem?: number
}>(theme => props => {
  const { disableAnimation, fade, focusAnimation, scale, textsizeRem } = props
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
      opacity: fade.value,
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

/** Leaves the count its room, however long the message is. */
const MessageSlot = styled(View)({ flexShrink: 1 })

type MessageMode = 'danger' | 'warn'

const Message = styled(UnscaledText)<{ mode?: MessageMode }>(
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
