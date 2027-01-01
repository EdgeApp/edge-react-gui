// The login UI does not export its text fields. Only this fixture may reach into
// `edge-login-ui-rn/lib/`:
import { FilledTextInput as LoginFilledTextInput } from 'edge-login-ui-rn/lib/components/themed/FilledTextInput'
import { SimpleTextInput as LoginSimpleTextInput } from 'edge-login-ui-rn/lib/components/themed/SimpleTextInput'
import * as React from 'react'
import { View } from 'react-native'

import { EdgeButton } from '../../components/buttons/EdgeButton'
import { SectionHeader } from '../../components/common/SectionHeader'
import { SearchIconAnimated } from '../../components/icons/ThemedIcons'
import { SectionView } from '../../components/layout/SectionView'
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
import { busyWait } from '../busyWait'
import {
  FORM_PLACEHOLDER,
  NAME_PLACEHOLDER,
  NOTES_PLACEHOLDER,
  SEARCH_PLACEHOLDER,
  SET_TEXT,
  SHORT_LENGTH,
  SHORT_MESSAGE,
  TEXT_INPUT_SECTIONS,
  TEXT_INPUT_SWITCHES,
  type TextInputSection,
  type TextInputSectionId
} from '../textInputs'

/**
 * How long each render of `SlowScreen` keeps the JavaScript thread busy with
 * the slow screen on. Keys that arrive meanwhile are handled between its
 * commit and the fields' own render.
 */
export const SLOW_RENDER_MS = 300

interface FieldProps {
  id: string
  text: string
  onChangeText: (text: string) => void
}

interface AppFieldProps extends FieldProps {
  disabled: boolean
}

interface SpinnerFieldProps extends AppFieldProps {
  spinner: boolean
}

const AppSimpleField: React.FC<AppFieldProps> = props => (
  <SimpleTextInput
    horizontalRem={1}
    verticalRem={0.5}
    disabled={props.disabled}
    iconComponent={SearchIconAnimated}
    placeholder={SEARCH_PLACEHOLDER}
    testID={props.id}
    value={props.text}
    onChangeText={props.onChangeText}
  />
)

const AppFilledField: React.FC<SpinnerFieldProps> = props => (
  <FilledTextInput
    horizontalRem={1}
    verticalRem={0.5}
    disabled={props.disabled}
    iconComponent={SearchIconAnimated}
    placeholder={FORM_PLACEHOLDER}
    showSpinner={props.spinner}
    testID={props.id}
    value={props.text}
    onChangeText={props.onChangeText}
  />
)

const AppNumberField: React.FC<AppFieldProps> = props => (
  <FilledTextInput
    horizontalRem={1}
    verticalRem={0.5}
    disabled={props.disabled}
    keyboardType="decimal-pad"
    maxDecimals={2}
    numeric
    placeholder="Amount"
    testID={props.id}
    value={props.text}
    onChangeText={props.onChangeText}
  />
)

const AppShortField: React.FC<AppFieldProps> = props => {
  const { length } = props.text
  return (
    <FilledTextInput
      horizontalRem={1}
      verticalRem={0.5}
      disabled={props.disabled}
      error={length === SHORT_LENGTH ? SHORT_MESSAGE : undefined}
      maxLength={SHORT_LENGTH}
      placeholder="Short text"
      showSpinner={length === SHORT_LENGTH}
      testID={props.id}
      valid={length === SHORT_LENGTH - 1 ? 'Room for one more' : undefined}
      value={props.text}
      onChangeText={props.onChangeText}
    />
  )
}

const AppPasswordField: React.FC<AppFieldProps> = props => (
  <FilledTextInput
    horizontalRem={1}
    verticalRem={0.5}
    disabled={props.disabled}
    placeholder="Hidden text"
    secureTextEntry
    testID={props.id}
    value={props.text}
    onChangeText={props.onChangeText}
  />
)

const AppNotesField: React.FC<AppFieldProps> = props => (
  <FilledTextInput
    allowDictation
    autoCorrect
    horizontalRem={1}
    verticalRem={0.5}
    disabled={props.disabled}
    placeholder={NOTES_PLACEHOLDER}
    testID={props.id}
    value={props.text}
    onChangeText={props.onChangeText}
  />
)

const AppNameField: React.FC<AppFieldProps> = props => (
  <FilledTextInput
    allowDictation
    horizontalRem={1}
    verticalRem={0.5}
    disabled={props.disabled}
    placeholder={NAME_PLACEHOLDER}
    testID={props.id}
    value={props.text}
    onChangeText={props.onChangeText}
  />
)

const LoginSimpleField: React.FC<FieldProps> = props => (
  <LoginSimpleTextInput
    horizontal={1}
    vertical={0.5}
    placeholder={SEARCH_PLACEHOLDER}
    testID={props.id}
    value={props.text}
    onChangeText={props.onChangeText}
  />
)

const LoginFilledField: React.FC<FieldProps> = props => (
  <LoginFilledTextInput
    horizontal={1}
    vertical={0.5}
    placeholder={FORM_PLACEHOLDER}
    testID={props.id}
    value={props.text}
    onChangeText={props.onChangeText}
  />
)

const fields: Record<TextInputSectionId, React.FC<SpinnerFieldProps>> = {
  appSimple: AppSimpleField,
  appFilled: AppFilledField,
  appFilledNumber: AppNumberField,
  appFilledShort: AppShortField,
  appFilledPassword: AppPasswordField,
  appSimpleMounted: AppSimpleField,
  appFilledMounted: AppFilledField,
  loginSimple: LoginSimpleField,
  loginFilled: LoginFilledField,
  appFilledNotes: AppNotesField,
  appFilledName: AppNameField
}

const {
  slow: slowSwitch,
  disable,
  spinner: spinnerSwitch
} = TEXT_INPUT_SWITCHES

const mountedTexts: Record<string, string> = Object.fromEntries(
  TEXT_INPUT_SECTIONS.map(({ id, mountedText = '' }) => [id, mountedText])
)

type RenderFields = () => React.ReactElement | null

/**
 * The text fields of the app and of the login UI, given their text the way
 * the wallet list's search field is: `SlowScreen` holds the text, and hands
 * its fields over from an effect, so they render one commit after it does.
 */
const TextInputsFixture: React.FC = () => {
  const [slow, setSlow] = React.useState(false)
  const [renderFields, setRenderFields] = React.useState<RenderFields>(
    () => () => null
  )

  const handleSlow = useHandler(() => {
    setSlow(value => !value)
  })
  const handleRenderFields = useHandler((render: RenderFields) => {
    setRenderFields(() => render)
  })

  return (
    <>
      <SettingsSwitchRow
        label={slowSwitch.label}
        testID={slowSwitch.id}
        value={slow}
        onPress={handleSlow}
      />
      <SlowScreen slow={slow} onRenderFields={handleRenderFields} />
      {renderFields()}
    </>
  )
}

interface SlowScreenProps {
  slow: boolean
  onRenderFields: (render: RenderFields) => void
}

/**
 * Stands in for a screen that is slow to render. It draws nothing itself, and
 * it is memoized so that showing the fields does not render it again.
 */
const SlowScreenComponent: React.FC<SlowScreenProps> = props => {
  const { slow, onRenderFields } = props
  const [texts, setTexts] = React.useState(mountedTexts)
  const [disabled, setDisabled] = React.useState(false)
  const [spinner, setSpinner] = React.useState(false)

  if (slow) busyWait(SLOW_RENDER_MS)

  const handleText = useHandler((id: string, text: string) => {
    setTexts(texts => ({ ...texts, [id]: text }))
  })
  const handleDisabled = useHandler(() => {
    setDisabled(value => !value)
  })
  const handleSpinner = useHandler(() => {
    setSpinner(value => !value)
  })

  const renderFields = React.useCallback(
    () => (
      <>
        <SettingsSwitchRow
          label={disable.label}
          testID={disable.id}
          value={disabled}
          onPress={handleDisabled}
        />
        <SettingsSwitchRow
          label={spinnerSwitch.label}
          testID={spinnerSwitch.id}
          value={spinner}
          onPress={handleSpinner}
        />
        <SectionView>
          {TEXT_INPUT_SECTIONS.map(section => (
            <FieldSection
              key={section.id}
              disabled={disabled}
              section={section}
              spinner={spinner}
              text={texts[section.id]}
              onText={handleText}
            />
          ))}
        </SectionView>
      </>
    ),
    [disabled, handleDisabled, handleSpinner, handleText, spinner, texts]
  )

  // As `PortalSceneFooter` does with a scene's footer:
  React.useEffect(() => {
    onRenderFields(renderFields)
  }, [onRenderFields, renderFields])

  return null
}
const SlowScreen = React.memo(SlowScreenComponent)

interface FieldSectionProps {
  disabled: boolean
  section: TextInputSection
  spinner: boolean
  text: string
  onText: (id: string, text: string) => void
}

const FieldSectionComponent: React.FC<FieldSectionProps> = props => {
  const { disabled, section, spinner, text, onText } = props
  const { id, title, setText = SET_TEXT } = section
  const Field = fields[id]
  const theme = useTheme()
  const styles = getStyles(theme)

  const handleChangeText = useHandler((text: string) => {
    onText(id, text)
  })
  const handleSet = useHandler(() => {
    onText(id, setText)
  })
  const handleEmpty = useHandler(() => {
    onText(id, '')
  })

  return (
    <View style={styles.section}>
      <SectionHeader leftTitle={title} />
      <EdgeText style={styles.held} testID={`${id}.held`}>
        {`[${text}]`}
      </EdgeText>
      <Field
        id={id}
        disabled={disabled}
        spinner={spinner}
        text={text}
        onChangeText={handleChangeText}
      />
      <View style={styles.buttons}>
        <EdgeButton
          label="Set text"
          mini
          testID={`${id}.set`}
          type="secondary"
          onPress={handleSet}
        />
        <EdgeButton
          label="Empty text"
          mini
          testID={`${id}.empty`}
          type="secondary"
          onPress={handleEmpty}
        />
      </View>
    </View>
  )
}
const FieldSection = React.memo(FieldSectionComponent)

const getStyles = cacheStyles((theme: Theme) => ({
  buttons: {
    gap: theme.rem(1),
    margin: theme.rem(1)
  },
  held: {
    marginHorizontal: theme.rem(1),
    marginTop: theme.rem(0.5)
  },
  section: {
    marginVertical: theme.rem(0.5)
  }
}))

// `React.lazy` takes a default export:
export default TextInputsFixture
