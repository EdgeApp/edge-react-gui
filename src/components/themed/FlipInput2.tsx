import * as React from 'react'
import { useMemo } from 'react'
import {
  type ReturnKeyType,
  StyleSheet,
  Text,
  TextInput,
  type TextInputProps,
  View
} from 'react-native'
import Animated, {
  type AnimationCallback,
  Easing,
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
import { runOnJS } from 'react-native-worklets'

import { useHandler } from '../../hooks/useHandler'
import { useNumericInputProps } from '../../hooks/useNumericInputProps'
import { formatNumberInput, isValidInput } from '../../locales/intl'
import { lstrings } from '../../locales/strings'
import { useState } from '../../types/reactHooks'
import { zeroString } from '../../util/utils'
import { EdgeTouchableOpacity } from '../common/EdgeTouchableOpacity'
import { EdgeTouchableWithoutFeedback } from '../common/EdgeTouchableWithoutFeedback'
import { styled } from '../hoc/styled'
import { CloseIconAnimated, SwapVerticalIcon } from '../icons/ThemedIcons'
import { showDevError } from '../services/AirshipInstance'
import { useTheme } from '../services/ThemeContext'
import { UnscaledText } from '../text/UnscaledText'
import { ButtonBox } from './ThemedButtons'

export interface FlipInputRef {
  setAmounts: (value: string[]) => void
  triggerConvertValue: () => void
}

export type FieldNum = 0 | 1
export interface FlipInputFieldInfo {
  currencyName: string

  // Maximum number of decimals to allow the user to enter. FlipInput will automatically truncate use input to this
  // number of decimals as the user types.
  maxEntryDecimals: number
}
export type FlipInputFieldInfos = [FlipInputFieldInfo, FlipInputFieldInfo]

export interface Props {
  convertValue: (
    sourceFieldNum: FieldNum,
    value: string
  ) => Promise<string | undefined>
  disabled?: boolean
  fieldInfos: FlipInputFieldInfos
  forceFieldNum?: FieldNum
  keyboardVisible?: boolean
  placeholders?: [string, string]
  returnKeyType?: ReturnKeyType
  startAmounts: [string, string]

  // Renders:
  renderFooter?: () => React.ReactNode
  renderHeader?: () => React.ReactNode
  renderIcon?: () => React.ReactNode

  // Events:
  onBlur?: () => void
  onFocus?: () => void
  onNext?: () => void

  // Identifies the whole input. The showing text field gets
  // `${testID}.textInput`, and the buttons `.flipButton` and `.clearButton`.
  // A scene that renders two flip inputs must pass a distinct id to each:
  testID?: string
}

const FLIP_DURATION = 300
const flipField = (fieldNum: FieldNum): FieldNum => {
  return fieldNum === 0 ? 1 : 0
}

export const FlipInput2 = React.forwardRef<FlipInputRef, Props>(
  (props: Props, ref) => {
    const theme = useTheme()
    const themeRem = theme.rem(1)

    // These need to be animated refs, because the text box itself is animated:
    const inputRefs = [useAnimatedRef<TextInput>(), useAnimatedRef<TextInput>()]

    const {
      convertValue,
      disabled = false,
      fieldInfos,
      forceFieldNum = 0,
      keyboardVisible,
      placeholders = [lstrings.string_tap_to_edit, ''],
      returnKeyType,
      startAmounts,

      // Renders:
      renderFooter,
      renderHeader,
      renderIcon,

      // Events:
      onBlur,
      onFocus,
      onNext,
      testID = 'flipInput'
    } = props
    const animatedValue = useSharedValue<number>(forceFieldNum)

    // `amounts` is always a 2-tuple
    const [amounts, setAmounts] = useState<[string, string]>(startAmounts)

    const hasAmount = !zeroString(amounts[0])

    // primaryField is the index into the 2-tuple, 0 or 1
    const [primaryField, setPrimaryField] = useState<FieldNum>(forceFieldNum)

    // Animates between 0 and 1 based our disabled state:
    const disableAnimation = useSharedValue(0)
    React.useEffect(() => {
      disableAnimation.value = withTiming(disabled ? 1 : 0)
    }, [disableAnimation, disabled])

    const [amountFocused, setAmountFocused] = useState(false)
    const focusAnimation = useSharedValue(0)

    const interpolateIconColor = useAnimatedColorInterpolateFn(
      theme.textInputIconColor,
      theme.textInputIconColorFocused,
      theme.textInputIconColorDisabled
    )
    const clearIconColor = useDerivedValue(() =>
      interpolateIconColor(focusAnimation, disableAnimation)
    )
    const clearIconScale = useDerivedValue(() =>
      hasAmount ? 1 : focusAnimation.value
    )
    // We have to use a SharedValue for the icon size event though it's not animated,
    // just because that is the expected type
    const clearIconSize = useSharedValue(themeRem)

    const onToggleFlipInput = useHandler(() => {
      const otherField = primaryField === 1 ? 0 : 1
      inputRefs[otherField]?.current?.focus()

      const jsCallback: AnimationCallback = done => {
        'worklet'
        if (done === true) runOnJS(setPrimaryField)(otherField)
      }

      animatedValue.value = withTiming(
        otherField,
        {
          duration: FLIP_DURATION,
          easing: Easing.inOut(Easing.ease)
        },
        jsCallback
      )
    })

    const onNumericInputChange = useHandler((text: string) => {
      convertValue(primaryField, text)
        .then(amount => {
          if (amount != null) {
            const otherField = flipField(primaryField)
            const newAmounts: [string, string] = ['', '']
            newAmounts[primaryField] = text
            newAmounts[otherField] = amount
            setAmounts(newAmounts)
          }
        })
        .catch((e: unknown) => {
          showDevError(e)
        })
    })

    const handleBottomFocus = useHandler(() => {
      setAmountFocused(true)
      focusAnimation.value = withTiming(1, { duration: 300 })
      if (onFocus != null) onFocus()
    })

    const handleBottomBlur = useHandler(() => {
      setAmountFocused(false)
      focusAnimation.value = withDelay(120, withTiming(0, { duration: 300 }))
      if (onBlur != null) onBlur()
    })

    const handleClearPress = useHandler(() => {
      onNumericInputChange('')
    })

    const renderBottomRow = (fieldNum: FieldNum): React.ReactNode => {
      const zeroAmount = zeroString(amounts[fieldNum])
      const primaryAmount =
        zeroAmount && !amountFocused ? '' : amounts[fieldNum]

      const placeholder = placeholders[0]
      const isEnterTextMode = amountFocused || !zeroAmount
      const currencyName = fieldInfos[fieldNum].currencyName

      return (
        <BottomContainerView key="bottom">
          <AmountAnimatedNumericInput
            value={primaryAmount}
            disableAnimation={disableAnimation}
            focusAnimation={focusAnimation}
            maxDecimals={fieldInfos[fieldNum].maxEntryDecimals}
            onChangeText={onNumericInputChange}
            autoCorrect={false}
            editable={!disabled}
            returnKeyType={returnKeyType}
            autoFocus={primaryField === fieldNum && keyboardVisible}
            ref={inputRefs[fieldNum]}
            // Only the showing side carries the id, so it is never on
            // two inputs at once:
            testID={
              primaryField === fieldNum ? `${testID}.textInput` : undefined
            }
            onSubmitEditing={onNext}
            onFocus={handleBottomFocus}
            onBlur={handleBottomBlur}
          />
          {!isEnterTextMode && placeholder !== '' ? (
            <PlaceholderAnimatedText allowFontScaling={false}>
              {placeholder}
            </PlaceholderAnimatedText>
          ) : null}
          {isEnterTextMode ? (
            <CurrencySymbolAnimatedText
              allowFontScaling={false}
              disableAnimation={disableAnimation}
              focusAnimation={focusAnimation}
            >
              {currencyName}
            </CurrencySymbolAnimatedText>
          ) : null}
        </BottomContainerView>
      )
    }

    const renderTopRow = (fieldNum: FieldNum): React.ReactNode => {
      let topText = amounts[fieldNum]
      if (isValidInput(topText)) {
        topText = formatNumberInput(topText, {
          minDecimals: 0,
          maxDecimals: fieldInfos[fieldNum].maxEntryDecimals
        })
      }

      const placeholder = placeholders[1]
      const zeroAmount = zeroString(amounts[fieldNum])
      const isEnterTextMode = amountFocused || !zeroAmount

      const fieldInfo = fieldInfos[fieldNum]
      topText = `${topText} ${fieldInfo.currencyName}`

      return (
        <EdgeTouchableWithoutFeedback
          onPress={onToggleFlipInput}
          key="top"
          disabled={disabled}
        >
          <TopAmountText
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.65}
          >
            {isEnterTextMode || placeholder === '' ? topText : placeholder}
          </TopAmountText>
        </EdgeTouchableWithoutFeedback>
      )
    }

    React.useImperativeHandle(ref, () => ({
      setAmounts: amounts => {
        setAmounts([amounts[0], amounts[1]])
      },
      triggerConvertValue: () => {
        onNumericInputChange(amounts[primaryField])
      }
    }))

    return (
      <ContainerView
        disableAnimation={disableAnimation}
        focusAnimation={focusAnimation}
        testID={testID}
      >
        {renderHeader != null ? renderHeader() : null}

        <InputContainerView>
          <ButtonBox
            onPress={onToggleFlipInput}
            paddingRem={[1, 0.5, 1, 1]}
            testID={`${testID}.flipButton`}
          >
            {renderIcon != null ? (
              renderIcon()
            ) : (
              <SwapVerticalIcon
                color={theme.iconTappable}
                size={theme.rem(1.5)}
              />
            )}
          </ButtonBox>

          <AmountFieldContainerTouchable
            accessible={false}
            onPress={() => inputRefs[primaryField].current?.focus()}
          >
            <InputTextView
              disableAnimation={disableAnimation}
              focusAnimation={focusAnimation}
            >
              <FrontAnimatedView
                animatedValue={animatedValue}
                pointerEvents={flipField(primaryField) === 1 ? 'auto' : 'none'}
              >
                {renderTopRow(1)}
                {renderBottomRow(0)}
              </FrontAnimatedView>
              <BackAnimatedView
                animatedValue={animatedValue}
                pointerEvents={primaryField === 1 ? 'auto' : 'none'}
              >
                {renderTopRow(0)}
                {renderBottomRow(1)}
              </BackAnimatedView>
            </InputTextView>
          </AmountFieldContainerTouchable>
          <SideContainer scale={clearIconScale}>
            <EdgeTouchableOpacity
              accessible
              onPress={handleClearPress}
              testID={`${testID}.clearButton`}
            >
              <CloseIconAnimated color={clearIconColor} size={clearIconSize} />
            </EdgeTouchableOpacity>
          </SideContainer>
        </InputContainerView>

        {renderFooter != null ? renderFooter() : null}
      </ContainerView>
    )
  }
)

const ContainerView = styled(Animated.View)<{
  disableAnimation: SharedValue<number>
  focusAnimation: SharedValue<number>
}>(theme => ({ disableAnimation, focusAnimation }) => {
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
      flexDirection: 'column',
      alignItems: 'stretch',
      margin: theme.rem(0.5),

      borderWidth: theme.textInputBorderWidth,
      borderRadius: theme.rem(0.5),
      overflow: 'hidden'
    },

    useAnimatedStyle(() => ({
      backgroundColor: interpolateInputBackgroundColor(
        focusAnimation,
        disableAnimation
      ),
      borderColor: interpolateOutlineColor(focusAnimation, disableAnimation)
    }))
  ]
})

const InputContainerView = styled(View)(theme => ({
  flexDirection: 'row',
  alignItems: 'center'
}))

const InputTextView = styled(Animated.View)<{
  disableAnimation: SharedValue<number>
  focusAnimation: SharedValue<number>
}>(theme => {
  return {
    alignItems: 'center',
    flex: 1,
    flexDirection: 'row',
    overflow: 'hidden'
  }
})

const FrontAnimatedView = styled(Animated.View)<{
  animatedValue: SharedValue<number>
}>(theme => ({ animatedValue }) => [
  {
    backfaceVisibility: 'hidden',
    paddingRight: theme.rem(1),
    paddingVertical: theme.rem(0.5)
  },
  useAnimatedStyle(() => {
    const degrees = interpolate(animatedValue.value, [0, 0.5, 1], [0, 90, 90])
    return {
      transform: [{ rotateX: `${degrees}deg` }]
    }
  })
])

const BackAnimatedView = styled(Animated.View)<{
  animatedValue: SharedValue<number>
}>(theme => ({ animatedValue }) => [
  {
    backfaceVisibility: 'hidden',
    paddingRight: theme.rem(1),
    paddingVertical: theme.rem(0.5),
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0
  },
  useAnimatedStyle(() => {
    const degrees = interpolate(animatedValue.value, [0, 0.5, 1], [90, 90, 0])
    return {
      transform: [{ rotateX: `${degrees}deg` }]
    }
  })
])

const TopAmountText = styled(UnscaledText)(theme => () => [
  {
    alignSelf: 'flex-start',
    color: theme.textInputPlaceholderColor,
    fontFamily: theme.fontFaceDefault,
    fontSize: theme.rem(0.8),
    includeFontPadding: false
  }
])

const sizerStyle = { opacity: 0 } as const

const AnimatedTextInput = Animated.createAnimatedComponent(TextInput)

const AmountAnimatedNumericInput = React.forwardRef<
  TextInput,
  TextInputProps & {
    disableAnimation: SharedValue<number>
    focusAnimation: SharedValue<number>
    maxDecimals?: number
  }
>((props, ref) => {
  const {
    disableAnimation,
    focusAnimation,
    maxDecimals,
    value,
    onChangeText,
    ...rest
  } = props
  const numericProps = useNumericInputProps({
    maxDecimals,
    value,
    onChangeText
  })

  const theme = useTheme()
  const interpolateTextColor = useAnimatedColorInterpolateFn(
    theme.textInputTextColor,
    theme.textInputTextColorFocused,
    theme.textInputTextColorDisabled
  )
  const animatedStyle = useAnimatedStyle(() => ({
    color: interpolateTextColor(focusAnimation, disableAnimation)
  }))

  const style = {
    includeFontPadding: false,
    fontFamily: theme.fontFaceMedium,
    fontSize: theme.rem(1.5),
    padding: 0
  }

  // The input's own width is measured one edit behind its contents, so a
  // value that grows by more than one character at once - like 123 becoming
  // 1,234, which also gains a separator - ends up wider than its box and the
  // leading digits are clipped. Size the box with a matching Text instead,
  // which measures in the same pass as the value it draws.
  return (
    <View>
      <Text
        accessible={false}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        allowFontScaling={false}
        numberOfLines={1}
        style={[style, sizerStyle]}
      >
        {/* One character of slack: the field echoes a keystroke a frame
            before this text has re-measured, and without the slack the
            text scrolls for that frame and the leading digits jump. It
            also absorbs rejected keystrokes, which never widen the box. */}
        {numericProps.value + '0'}
      </Text>
      <AnimatedTextInput
        allowFontScaling={false}
        ref={ref}
        style={[style, animatedStyle, StyleSheet.absoluteFill]}
        {...rest}
        {...numericProps}
      />
    </View>
  )
})

const PlaceholderAnimatedText = styled(Animated.Text)(theme => ({
  position: 'absolute',
  left: 0,
  top: 0,
  includeFontPadding: false,
  color: theme.textInputPlaceholderColor,
  fontFamily: theme.fontFaceMedium,
  fontSize: theme.rem(1.5)
}))

const CurrencySymbolAnimatedText = styled(Animated.Text)<{
  disableAnimation: SharedValue<number>
  focusAnimation: SharedValue<number>
}>(theme => ({ disableAnimation, focusAnimation }) => {
  const interpolateTextColor = useAnimatedColorInterpolateFn(
    theme.textInputTextColor,
    theme.textInputTextColorFocused,
    theme.textInputTextColorDisabled
  )
  return [
    {
      fontFamily: theme.fontFaceMedium,
      fontSize: theme.rem(1.5),
      includeFontPadding: false
    },
    useAnimatedStyle(() => ({
      color: interpolateTextColor(focusAnimation, disableAnimation)
    }))
  ]
})

const AmountFieldContainerTouchable = styled(EdgeTouchableWithoutFeedback)(
  theme => {
    return {
      marginRight: theme.rem(1.5),
      minHeight: theme.rem(2)
    }
  }
)

const BottomContainerView = styled(View)({
  flexDirection: 'row',
  alignItems: 'center'
})

const SideContainer = styled(Animated.View)<{ scale: SharedValue<number> }>(
  theme =>
    ({ scale }) => {
      return [
        {
          alignSelf: 'stretch',
          justifyContent: 'center',
          paddingHorizontal: theme.rem(1)
        },
        useAnimatedStyle(() => ({
          transform: [{ scale: scale.value }]
        }))
      ]
    }
)

function useAnimatedColorInterpolateFn(
  defaultColor: string,
  focusColor: string,
  disableColor: string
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
        [defaultColor, focusColor]
      )
      return interpolateColor(
        disabledValue.value,
        [0, 1],
        [interFocusColor, disableColor]
      )
    }
  }, [defaultColor, focusColor, disableColor])

  return interpolateFn
}
