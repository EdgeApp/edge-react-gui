/**
 * IMPORTANT: Changes in this file MUST be synced between edge-react-gui and
 * edge-login-ui-rn! The two differ only in where they
 * import `codegenNativeCommands` and React Native's types from.
 */

import * as React from 'react'
import {
  codegenNativeCommands,
  type HostInstance,
  type TextInput,
  type TextInputChangeEvent
} from 'react-native'
import {
  type SharedValue,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { getTextInputTiming } from '../components/themed/textInputMotion'
import { useHandler } from './useHandler'

export interface TextInputSync {
  /** Spread on the native TextInput. */
  textProps: {
    defaultValue: string
    onChange: (event: TextInputChangeEvent) => void
  }
  /** The text the field should show now. */
  getText: () => string
  /** 0 when empty, 1 with text, moved with withTiming. For animations only. */
  textProgress: SharedValue<number>
  /**
   * The native field reported `raw`, or was just cleared, which is a `raw` of
   * ''. It should show `shown`. Call this before `onChangeText`, and inside
   * the change event itself, never after an `await`: `TextInput` stores the
   * event's count right after it, and React Native writes a text only when
   * its count is the native field's own. In one commit the two belong
   * together. Later, this text could go out with the count of a newer key,
   * and overwrite that key.
   */
  reportText: (raw: string, shown: string) => void
}

interface TextInputCommands {
  /** The same name and arguments on Android and iPhone, single line or not. */
  setTextAndSelection: (
    viewRef: HostInstance,
    eventCount: number,
    text: string,
    start: number,
    end: number
  ) => void
}

/** Leaves the cursor where it is: no place in a text, on either platform. */
const KEEP_CURSOR = -1

const Commands = codegenNativeCommands<TextInputCommands>({
  supportedCommands: ['setTextAndSelection']
})

interface FieldText {
  /** The field's own latest text, which React Native's tree then holds too. */
  text: string
  /** How many reports of the native field this render has caught up with. */
  reports: number
}

/**
 * Keeps a native text field and the parent's `value` in step without losing
 * letters typed while the parent renders.
 *
 * The field keeps its own text. `defaultValue` is the hook's text, never the
 * parent's `value`, so a parent that renders late cannot put an older text
 * back. A new `value` is written unless it is a text the field reported and
 * still waits to see from the parent. Any other is the parent's own.
 *
 * Three limits. In the first two, one case looks the same as another:
 * - A parent that skipped some of the typed texts, then sets one of those
 *   itself, is taken to pass it on late. The field shows its next text. This
 *   includes a text typed twice, of which the parent showed one: it may be the
 *   first, with the texts in between still to come. Neither a pause nor a blur
 *   tells the two apart, since a slow parent can be late after both.
 * - A parent that both reformats the text and renders behind newer typing
 *   shows its older text until its next one. A parent that sets its state in
 *   the change event does not lag.
 * - A parent that turns a typed text back into the `value` it already had, by
 *   lower-casing it or refusing a letter, gives no new `value`. So the field
 *   keeps what was typed. Such a change belongs in the `shown` given to
 *   `reportText`, which is what `transformInput` of `FilledTextInput` does.
 *
 * It compares plain refs: a shared value can read back an older text just
 * after it was set.
 */
export function useTextInputSync(
  inputRef: React.RefObject<TextInput | null>,
  value: string
): TextInputSync {
  const [fieldText, setFieldText] = React.useState<FieldText>({
    text: value,
    reports: 0
  })
  const [textProgress, followText] = useTextProgress(value)

  // The text the field should show: the one last reported, or set by the
  // parent. And how often the native field has reported one:
  const lastText = React.useRef(value)
  const reports = React.useRef(0)
  // The texts reported and not yet echoed by the parent, oldest first. The
  // last one, if any, is always the field's text:
  const waitingTexts = React.useRef<string[]>([])
  // The parent's latest `value` that was dealt with:
  const parentText = React.useRef(value)
  // The text the native field holds once it has taken every write. Inside a
  // change event this is already the new text, and `lastText` the one before:
  const nativeText = React.useRef(value)
  // From the latest change event:
  const lastEvent = React.useRef<{ count: number; selectionEnd?: number }>({
    count: 0
  })

  // The `defaultValue` of the last commit, which is what the tree holds:
  const treeText = React.useRef(value)
  React.useLayoutEffect(() => {
    treeText.current = fieldText.text
  }, [fieldText.text])

  React.useEffect(() => {
    // Nothing new from the parent:
    if (value === parentText.current) return
    // An echo of the oldest such text. Those before it were skipped, and the
    // later ones may still come:
    const index = waitingTexts.current.indexOf(value)
    if (index >= 0) {
      waitingTexts.current.splice(0, index + 1)
      parentText.current = value
      return
    }
    // An older render, with a later one coming:
    if (fieldText.reports < reports.current) return

    // The parent set its own text:
    lastText.current = value
    nativeText.current = value
    parentText.current = value
    waitingTexts.current = []
    followText(value)
    setFieldText({ text: value, reports: reports.current })
  }, [fieldText.reports, followText, value])

  // `TextInput` calls this just before `onChangeText`:
  const handleChange = useHandler((event: TextInputChangeEvent) => {
    // React Native's types leave `selection` out:
    const { eventCount, selection } =
      event.nativeEvent as typeof event.nativeEvent & {
        selection?: { start: number; end: number }
      }
    lastEvent.current = { count: eventCount, selectionEnd: selection?.end }
    nativeText.current = event.nativeEvent.text
  })

  const getText = useHandler(() => lastText.current)

  const reportText = useHandler((raw: string, shown: string) => {
    // The parent does not echo a text that stays the same:
    if (shown !== lastText.current) waitingTexts.current.push(shown)
    lastText.current = shown
    reports.current += 1
    followText(shown)
    setFieldText({ text: shown, reports: reports.current })

    const { count, selectionEnd } = lastEvent.current
    const text = nativeText.current
    nativeText.current = shown

    // React Native drops a `text` prop its tree already holds, so that one
    // is sent as a command. `shown !== text` is for a field that was just
    // cleared while keys wait to render: `TextInput.clear()` carries the count
    // of the last commit, so the native field refuses it.
    if (
      (shown !== raw || shown !== text) &&
      shown === treeText.current &&
      inputRef.current != null
    ) {
      // The same distance from the end of the text:
      const cursor =
        selectionEnd == null
          ? KEEP_CURSOR
          : Math.max(0, shown.length - (text.length - selectionEnd))
      Commands.setTextAndSelection(
        inputRef.current as unknown as HostInstance,
        count,
        shown,
        cursor,
        cursor
      )
    }
  })

  return {
    textProps: { defaultValue: fieldText.text, onChange: handleChange },
    getText,
    textProgress,
    reportText
  }
}

/** `textProgress`, and what moves it when a text becomes empty or not. */
function useTextProgress(
  value: string
): [SharedValue<number>, (text: string) => void] {
  const hadText = React.useRef(value !== '')
  const textProgress = useSharedValue(value !== '' ? 1 : 0)
  const followText = useHandler((text: string) => {
    const hasText = text !== ''
    if (hasText === hadText.current) return
    hadText.current = hasText
    textProgress.value = withTiming(hasText ? 1 : 0, getTextInputTiming())
  })
  return [textProgress, followText]
}
