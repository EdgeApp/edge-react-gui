import * as React from 'react'
import type { TextInput, TextInputChangeEvent } from 'react-native'
import {
  type SharedValue,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { useHandler } from '../../hooks/useHandler'

/**
 * THROWAWAY, for the lost-text measurement: what the two forms of the hook
 * share, so one copy of each field runs on either.
 */
export interface TextInputSync {
  /** Spread on the native TextInput. */
  textProps:
    | { value: string }
    | { defaultValue: string; onChange: (event: TextInputChangeEvent) => void }
  /** The text the native field holds now. */
  getText: () => string
  /** 0 when empty, 1 with text, moved with withTiming. For animations only. */
  textProgress: SharedValue<number>
  /** The native field reported `raw`; it should show `shown`. Call before onChangeText. */
  reportText: (raw: string, shown: string) => void
}

export type UseTextInputSync = (
  inputRef: React.RefObject<TextInput | null>,
  value: string
) => TextInputSync

/** `textProgress`, and what moves it when a text becomes empty or not. */
export function useTextProgress(
  value: string
): [SharedValue<number>, (text: string) => void] {
  const hadText = React.useRef(value !== '')
  const textProgress = useSharedValue(value !== '' ? 1 : 0)
  const followText = useHandler((text: string) => {
    const hasText = text !== ''
    if (hasText === hadText.current) return
    hadText.current = hasText
    textProgress.value = withTiming(hasText ? 1 : 0)
  })
  return [textProgress, followText]
}
