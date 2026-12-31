// The login UI does not export its text fields. Only this fixture may reach into
// `edge-login-ui-rn/lib/`:
import { FilledTextInput as LoginFilledTextInput } from 'edge-login-ui-rn/lib/components/themed/FilledTextInput'
import { SimpleTextInput as LoginSimpleTextInput } from 'edge-login-ui-rn/lib/components/themed/SimpleTextInput'
import * as React from 'react'
import { TextInput, View } from 'react-native'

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

/**
 * How long each render of `SlowScreen` keeps the JavaScript thread busy with
 * the slow screen on. Keys that arrive meanwhile are handled between its
 * commit and the fields' own render.
 */
export const SLOW_RENDER_MS = 300

const SHORT_LENGTH = 10
const SAMPLE_TEXT = 'from the app'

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

interface Section {
  id: string
  title: string
  Field: React.FC<SpinnerFieldProps>
  /** What the field mounts with; empty by default. */
  mountedText?: string
  /** What the `<id>.set` button sets; `SAMPLE_TEXT` by default. */
  sampleText?: string
}

const AppSimpleField: React.FC<AppFieldProps> = props => (
  <SimpleTextInput
    horizontalRem={1}
    verticalRem={0.5}
    disabled={props.disabled}
    iconComponent={SearchIconAnimated}
    placeholder="Search here"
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
    placeholder="Type here"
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
      error={length === SHORT_LENGTH ? 'The field is full' : undefined}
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

const ProbeCorrectField: React.FC<AppFieldProps> = props => (
  <FilledTextInput
    horizontalRem={1}
    verticalRem={0.5}
    autoCorrect
    placeholder="Type here"
    testID={props.id}
    value={props.text}
    onChangeText={props.onChangeText}
  />
)

/**
 * The worst order a shown password can end in: the keyboard type is there from
 * the start, and two later commits set `secureTextEntry` and clear it, which
 * leaves Android's field with no text class at all.
 */
const ProbeNoClassField: React.FC<AppFieldProps> = props => {
  const [secure, setSecure] = React.useState<boolean | undefined>(undefined)
  React.useEffect(() => {
    const timers = [
      setTimeout(() => {
        setSecure(true)
      }, 500),
      setTimeout(() => {
        setSecure(false)
      }, 1000)
    ]
    return () => {
      timers.forEach(clearTimeout)
    }
  }, [])
  return (
    <TextInput
      autoCapitalize="none"
      autoCorrect={false}
      keyboardType="visible-password"
      secureTextEntry={secure}
      style={{ color: 'white', fontSize: 20, margin: 16 }}
      testID={`${props.id}.textInput`}
      value={props.text}
      onChangeText={props.onChangeText}
    />
  )
}

const MicProtectedField: React.FC<FieldProps> = props => (
  <FilledTextInput
    horizontalRem={1}
    verticalRem={0.5}
    keyboardType="visible-password"
    placeholder="Type here"
    testID={props.id}
    value={props.text}
    onChangeText={props.onChangeText}
  />
)

const MicPlainField: React.FC<FieldProps> = props => (
  <FilledTextInput
    horizontalRem={1}
    verticalRem={0.5}
    placeholder="Type here"
    testID={props.id}
    value={props.text}
    onChangeText={props.onChangeText}
  />
)

const LoginSimpleField: React.FC<FieldProps> = props => (
  <LoginSimpleTextInput
    horizontal={1}
    vertical={0.5}
    placeholder="Search here"
    testID={props.id}
    value={props.text}
    onChangeText={props.onChangeText}
  />
)

const LoginFilledField: React.FC<FieldProps> = props => (
  <LoginFilledTextInput
    horizontal={1}
    vertical={0.5}
    placeholder="Type here"
    testID={props.id}
    value={props.text}
    onChangeText={props.onChangeText}
  />
)

// The end-to-end tests go by these ids, titles and texts, their order and the
// switches' (`e2e/core/textInputs.ts`, which this fixture's unit test checks).
// Every text on this screen is plain English on purpose, since no user can
// reach it, and none may contain the word "Error", which a checkpoint takes for
// a failure:
const sections: Section[] = [
  { id: 'micControl', title: 'Probe micControl', Field: MicProtectedField },
  {
    id: 'micVoiceInput',
    title: 'Probe micVoiceInput',
    Field: MicProtectedField
  },
  { id: 'micVoice', title: 'Probe micVoice', Field: MicProtectedField },
  { id: 'micNm', title: 'Probe micNm', Field: MicProtectedField },
  { id: 'micGoogle', title: 'Probe micGoogle', Field: MicProtectedField },
  { id: 'micNoLearn', title: 'Probe micNoLearn', Field: MicProtectedField },
  { id: 'micAll', title: 'Probe micAll', Field: MicProtectedField },
  { id: 'micPlain', title: 'Probe micPlain', Field: MicPlainField },
  { id: 'appSimple', title: 'App search field', Field: AppSimpleField },
  { id: 'appFilled', title: 'App form field', Field: AppFilledField },
  {
    id: 'appFilledNumber',
    title: 'App number field',
    Field: AppNumberField,
    sampleText: '1234.5'
  },
  {
    id: 'appFilledShort',
    title: 'App ten-letter field',
    Field: AppShortField,
    sampleText: 'short'
  },
  {
    id: 'appFilledPassword',
    title: 'App password field',
    Field: AppPasswordField
  },
  {
    id: 'appSimpleMounted',
    title: 'Search field mounted with text',
    Field: AppSimpleField,
    mountedText: '500'
  },
  {
    id: 'appFilledMounted',
    title: 'Form field mounted with text',
    Field: AppFilledField,
    mountedText: '500'
  },
  { id: 'loginSimple', title: 'Login search field', Field: LoginSimpleField },
  { id: 'loginFilled', title: 'Login form field', Field: LoginFilledField },
  { id: 'probeCorrect', title: 'Probe correct', Field: ProbeCorrectField },
  { id: 'probeNoClass', title: 'Probe no class', Field: ProbeNoClassField }
]

const mountedTexts: Record<string, string> = Object.fromEntries(
  sections.map(({ id, mountedText = '' }) => [id, mountedText])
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
        label="Slow screen"
        testID="slowScreen"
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
          label="Disable the app fields"
          testID="disabled"
          value={disabled}
          onPress={handleDisabled}
        />
        <SettingsSwitchRow
          label="Show the spinner"
          testID="spinner"
          value={spinner}
          onPress={handleSpinner}
        />
        <SectionView>
          {sections.map(section => (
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
  section: Section
  spinner: boolean
  text: string
  onText: (id: string, text: string) => void
}

const FieldSectionComponent: React.FC<FieldSectionProps> = props => {
  const { disabled, section, spinner, text, onText } = props
  const { id, title, Field, sampleText = SAMPLE_TEXT } = section
  const theme = useTheme()
  const styles = getStyles(theme)

  const handleChangeText = useHandler((text: string) => {
    onText(id, text)
  })
  const handleSet = useHandler(() => {
    onText(id, sampleText)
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
