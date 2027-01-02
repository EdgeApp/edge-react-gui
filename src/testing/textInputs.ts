/**
 * What the `text-inputs` fixture (`fixtures/TextInputsFixture.tsx`) draws and
 * its end-to-end tests look for. The tests load this file under plain Node, so
 * it imports nothing.
 *
 * Every text on that screen is plain English on purpose, since no user can
 * reach it, and none may contain the word "Error", which a checkpoint takes for
 * a failure.
 */
export const TEXT_INPUTS_FIXTURE = 'text-inputs'

/** What the `<id>.set` button sets in a plain field, and in the number field. */
export const SET_TEXT = 'from the app'
export const SET_NUMBER = '1234.5'

/** What the two mounted sections start with. */
export const MOUNTED_TEXT = '500'

/** The most letters of `appFilledShort`, and its message once it has them. */
export const SHORT_LENGTH = 10
export const SHORT_MESSAGE = 'The field is full'

/** What an empty field reads as on a phone that gives its placeholder. */
export const SEARCH_PLACEHOLDER = 'Search here'
export const FORM_PLACEHOLDER = 'Type here'
export const NOTES_PLACEHOLDER = 'Write notes'
export const NAME_PLACEHOLDER = 'Write a name'
export const PLACEHOLDERS = [
  SEARCH_PLACEHOLDER,
  FORM_PLACEHOLDER,
  NOTES_PLACEHOLDER,
  NAME_PLACEHOLDER
]

export type TextInputSectionId =
  | 'appSimple'
  | 'appFilled'
  | 'appFilledNumber'
  | 'appFilledShort'
  | 'appFilledPassword'
  | 'appSimpleMounted'
  | 'appFilledMounted'
  | 'loginSimple'
  | 'loginFilled'
  | 'appFilledNotes'
  | 'appFilledName'

export interface TextInputSection {
  /** Also the `testID` of the section's field. */
  id: TextInputSectionId
  title: string
  /** What the field mounts with; empty by default. */
  mountedText?: string
  /** What the `<id>.set` button sets; `SET_TEXT` by default. */
  setText?: string
}

/** The sections, from the top. */
export const TEXT_INPUT_SECTIONS: TextInputSection[] = [
  { id: 'appSimple', title: 'App search field' },
  { id: 'appFilled', title: 'App form field' },
  { id: 'appFilledNumber', title: 'App number field', setText: SET_NUMBER },
  { id: 'appFilledShort', title: 'App ten-letter field', setText: 'short' },
  { id: 'appFilledPassword', title: 'App password field' },
  {
    id: 'appSimpleMounted',
    title: 'Search field mounted with text',
    mountedText: MOUNTED_TEXT
  },
  {
    id: 'appFilledMounted',
    title: 'Form field mounted with text',
    mountedText: MOUNTED_TEXT
  },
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
