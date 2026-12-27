import * as React from 'react'
import type { TextInput } from 'react-native'

import { useHandler } from '../../hooks/useHandler'
import { type TextInputSync, useTextProgress } from './textInputSync'

/**
 * THROWAWAY. Form 1: the standard `value`. React Native keeps the field in
 * step, and the hook writes nothing itself.
 */
export function useTextInputSyncForm1(
  inputRef: React.RefObject<TextInput | null>,
  value: string
): TextInputSync {
  const lastText = React.useRef(value)
  const [textProgress, followText] = useTextProgress(value)

  React.useEffect(() => {
    lastText.current = value
    followText(value)
  }, [followText, value])

  const getText = useHandler(() => lastText.current)
  const reportText = useHandler((raw: string, shown: string) => {
    lastText.current = shown
    followText(shown)
  })

  return { textProps: { value }, getText, textProgress, reportText }
}
