/**
 * What the end-to-end tests know of the `text-inputs` fixture
 * (`src/testing/fixtures/TextInputsFixture.tsx`). Its unit test checks each of
 * these against what the fixture renders.
 */
export const TEXT_INPUTS_FIXTURE = 'text-inputs'

/** The sections, from the top. Each `id` is also the `testID` of its field. */
export const TEXT_INPUT_SECTIONS = [
  { id: 'appSimple', title: 'App search field' },
  { id: 'appFilled', title: 'App form field' },
  { id: 'appFilledNumber', title: 'App number field' },
  { id: 'appFilledShort', title: 'App ten-letter field' },
  { id: 'appFilledPassword', title: 'App password field' },
  { id: 'appSimpleMounted', title: 'Search field mounted with text' },
  { id: 'appFilledMounted', title: 'Form field mounted with text' },
  { id: 'loginSimple', title: 'Login search field' },
  { id: 'loginFilled', title: 'Login form field' },
  { id: 'appFilledNotes', title: 'App notes field' },
  { id: 'appFilledName', title: 'App name field' }
]

export interface FixtureSwitch {
  /** The `testID` of the switch itself. */
  id: string
  label: string
}

/** The switches, from the top. */
export const TEXT_INPUT_SWITCHES = {
  slow: { id: 'slowScreen', label: 'Slow screen' },
  disable: { id: 'disabled', label: 'Disable the app fields' },
  spinner: { id: 'spinner', label: 'Show the spinner' }
}

/** What an empty field reads as on a phone that gives its placeholder. */
export const PLACEHOLDERS = [
  'Search here',
  'Type here',
  'Write notes',
  'Write a name'
]

/** What the `<id>.set` button sets in a plain field, and in the number field. */
export const SET_TEXT = 'from the app'
export const SET_NUMBER = '1234.5'

/** What the two mounted sections start with. */
export const MOUNTED_TEXT = '500'

/** The most letters of `appFilledShort`, and its message once it has them. */
export const SHORT_LENGTH = 10
export const SHORT_MESSAGE = 'The field is full'
