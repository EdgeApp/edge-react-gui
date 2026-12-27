import { FilledTextInput as LoginFilledTextInput } from 'edge-login-ui-rn/lib/components/themed/FilledTextInput'
import { SimpleTextInput as LoginSimpleTextInput } from 'edge-login-ui-rn/lib/components/themed/SimpleTextInput'
import * as React from 'react'
import { Platform, View } from 'react-native'

import { EdgeButton } from '../../components/buttons/EdgeButton'
import { SearchIconAnimated } from '../../components/icons/ThemedIcons'
import {
  cacheStyles,
  type Theme,
  useTheme
} from '../../components/services/ThemeContext'
import { SettingsSwitchRow } from '../../components/settings/SettingsSwitchRow'
import { EdgeText } from '../../components/themed/EdgeText'
import { FilledTextInput } from '../../components/themed/FilledTextInput'
import { SimpleTextInput } from '../../components/themed/SimpleTextInput'
import { useHandler } from '../../hooks/useHandler'
import { makeFilledTextInput } from '../measure/makeFilledTextInput'
import { makeSimpleTextInput } from '../measure/makeSimpleTextInput'
import { useTextInputSyncForm1 } from '../measure/useTextInputSyncForm1'
import { useTextInputSyncForm2 } from '../measure/useTextInputSyncForm2'
import {
  type RenderFields,
  type Section,
  SLOW_RENDER_MS,
  SlowScreen,
  type SpinnerFieldProps
} from './TextInputsFixture'

/** What a setup's field takes, beside what the section gives every field. */
interface InputProps extends SpinnerFieldProps {
  onBlur: () => void
  onFocus: () => void
}
type Input = React.FC<InputProps>

const MOUNTED_TEXT = '500'

const simple = (Field: typeof SimpleTextInput): Input => {
  const Named: React.FC<InputProps> = props => (
    <Field
      horizontalRem={1}
      verticalRem={0.5}
      disabled={props.disabled}
      iconComponent={SearchIconAnimated}
      placeholder="Search here"
      testID={props.id}
      value={props.text}
      onBlur={props.onBlur}
      onChangeText={props.onChangeText}
      onFocus={props.onFocus}
    />
  )
  return Named
}

const filled = (Field: typeof FilledTextInput): Input => {
  const Named: React.FC<InputProps> = props => (
    <Field
      horizontalRem={1}
      verticalRem={0.5}
      disabled={props.disabled}
      iconComponent={SearchIconAnimated}
      placeholder="Type here"
      showSpinner={props.spinner}
      testID={props.id}
      value={props.text}
      onBlur={props.onBlur}
      onChangeText={props.onChangeText}
      onFocus={props.onFocus}
    />
  )
  return Named
}

const number = (Field: typeof FilledTextInput): Input => {
  const Named: React.FC<InputProps> = props => (
    <Field
      horizontalRem={1}
      verticalRem={0.5}
      disabled={props.disabled}
      keyboardType="decimal-pad"
      maxDecimals={2}
      numeric
      placeholder="Amount"
      testID={props.id}
      value={props.text}
      onBlur={props.onBlur}
      onChangeText={props.onChangeText}
      onFocus={props.onFocus}
    />
  )
  return Named
}

const LoginSimple: React.FC<InputProps> = props => (
  <LoginSimpleTextInput
    horizontal={1}
    vertical={0.5}
    placeholder="Search here"
    testID={props.id}
    value={props.text}
    onBlur={props.onBlur}
    onChangeText={props.onChangeText}
    onFocus={props.onFocus}
  />
)

const LoginFilled: React.FC<InputProps> = props => (
  <LoginFilledTextInput
    horizontal={1}
    vertical={0.5}
    placeholder="Type here"
    testID={props.id}
    value={props.text}
    onBlur={props.onBlur}
    onChangeText={props.onChangeText}
    onFocus={props.onFocus}
  />
)

/** Adds a line saying what the field's switches and focus are, as proof. */
const withLook = (Field: Input): React.FC<SpinnerFieldProps> => {
  const Look: React.FC<SpinnerFieldProps> = props => {
    const { disabled, id, spinner } = props
    const styles = getStyles(useTheme())
    const [focused, setFocused] = React.useState(false)
    const handleBlur = useHandler(() => {
      setFocused(false)
    })
    const handleFocus = useHandler(() => {
      setFocused(true)
    })
    const words = [
      disabled ? 'disabled' : 'enabled',
      spinner ? 'spinner' : 'plain',
      focused ? 'focused' : 'blurred'
    ]
    return (
      <>
        <Field {...props} onBlur={handleBlur} onFocus={handleFocus} />
        <EdgeText style={styles.line} testID={`${id}.look`}>
          {words.join(' ')}
        </EdgeText>
      </>
    )
  }
  return Look
}

const section = (
  setup: number,
  name: string,
  Field: Input,
  texts: Pick<Section, 'mountedText' | 'sampleText'> = {}
): Section => ({
  id: `s${setup}.${name}`,
  title: `Setup ${setup} ${name}`,
  Field: withLook(Field),
  ...texts
})

const formSections = (
  setup: number,
  Simple: typeof SimpleTextInput,
  Filled: typeof FilledTextInput
): Section[] => [
  section(setup, 'simple', simple(Simple)),
  section(setup, 'filled', filled(Filled)),
  section(setup, 'number', number(Filled), { sampleText: '1234.5' }),
  section(setup, 'simpleMounted', simple(Simple), {
    mountedText: MOUNTED_TEXT
  }),
  section(setup, 'filledMounted', filled(Filled), {
    mountedText: MOUNTED_TEXT
  })
]

/** The plan's four setups, in its order. */
const setups: Section[][] = [
  [
    section(1, 'simple', simple(SimpleTextInput)),
    section(1, 'filled', filled(FilledTextInput))
  ],
  formSections(
    2,
    makeSimpleTextInput(useTextInputSyncForm1),
    makeFilledTextInput(useTextInputSyncForm1)
  ),
  formSections(
    3,
    makeSimpleTextInput(useTextInputSyncForm2),
    makeFilledTextInput(useTextInputSyncForm2)
  ),
  [section(4, 'simple', LoginSimple), section(4, 'filled', LoginFilled)]
]

const phoneModel = (): string => {
  if (Platform.OS !== 'android') return 'iPhone'
  const { Brand, Model } = Platform.constants
  return `${Brand} ${Model}`
}

/**
 * THROWAWAY, for the lost-text measurement: one field of one setup at a time,
 * on M2's own `SlowScreen`. The others are not mounted, so they cannot slow
 * it, an iPhone reads a short screen, and the field and its buttons stay
 * above the keyboard. Each choice mounts a new field and a new `SlowScreen`.
 */
const TextInputsMeasureFixture: React.FC = () => {
  const styles = getStyles(useTheme())
  const [slow, setSlow] = React.useState(false)
  const [choice, setChoice] = React.useState({ setup: 0, field: 0 })
  const [renderFields, setRenderFields] = React.useState<RenderFields>(
    () => () => null
  )

  const sections = React.useMemo(
    () => [setups[choice.setup][choice.field]],
    [choice]
  )

  const handleSetup = useHandler(() => {
    setChoice(({ setup, field }) => {
      const next = (setup + 1) % setups.length
      return { setup: next, field: field < setups[next].length ? field : 0 }
    })
  })
  const handleField = useHandler(() => {
    setChoice(({ setup, field }) => ({
      setup,
      field: (field + 1) % setups[setup].length
    }))
  })
  const handleSlow = useHandler(() => {
    setSlow(value => !value)
  })
  const handleRenderFields = useHandler((render: RenderFields) => {
    setRenderFields(() => render)
  })

  return (
    <>
      <View style={styles.row}>
        <EdgeButton
          label="Next setup"
          layout="row"
          mini
          testID="measure.setup"
          type="secondary"
          onPress={handleSetup}
        />
        <EdgeButton
          label="Next field"
          layout="row"
          mini
          testID="measure.field"
          type="secondary"
          onPress={handleField}
        />
      </View>
      <SlowScreen
        key={sections[0].id}
        sections={sections}
        slow={slow}
        onRenderFields={handleRenderFields}
      />
      {renderFields()}
      <SettingsSwitchRow
        label="Slow screen"
        value={slow}
        onPress={handleSlow}
      />
      <EdgeText style={styles.line} testID="measure.slow">
        {slow ? String(SLOW_RENDER_MS) : '0'}
      </EdgeText>
      <EdgeText style={styles.line} testID="measure.phone">
        {phoneModel()}
      </EdgeText>
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  line: {
    marginHorizontal: theme.rem(1)
  },
  row: {
    flexDirection: 'row',
    marginHorizontal: theme.rem(1)
  }
}))

// `React.lazy` takes a default export:
export default TextInputsMeasureFixture
