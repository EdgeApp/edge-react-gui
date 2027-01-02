import { jest } from '@jest/globals'
import { act, type render } from '@testing-library/react-native'
import { StyleSheet } from 'react-native'

import { FadeOnChange } from '../../components/common/FadeOnChange'

type Rendered = ReturnType<typeof render>

/** The current opacity of the only `FadeOnChange` on the screen. */
export function getFadeOpacity(rendered: Rendered): number {
  const [view] = rendered
    .UNSAFE_getByType(FadeOnChange)
    .findAll(
      node =>
        typeof node.type === 'string' && node.props.jestAnimatedStyle != null
    )
  const { jestAnimatedStyle, style } = view.props
  return StyleSheet.flatten([style, jestAnimatedStyle.value]).opacity ?? 1
}

/**
 * Lets time pass on Jest's fake clock. React only takes state updates when an
 * act scope ends, so this uses many short ones.
 */
export async function passTime(
  ms: number,
  onStep: () => void = () => {}
): Promise<void> {
  const step = 20
  for (let time = 0; time < ms; time += step) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(Math.min(step, ms - time))
    })
    onStep()
  }
}

/**
 * Counts the times the content starts to fade out while `ms` milliseconds
 * pass. Changing the content from `onStep` keeps it all in one count.
 */
export async function countFades(
  rendered: Rendered,
  ms: number,
  onStep: () => void = () => {}
): Promise<number> {
  let count = 0
  let wasLeaving = false
  let last = getFadeOpacity(rendered)
  await passTime(ms, () => {
    const opacity = getFadeOpacity(rendered)
    if (opacity < last && !wasLeaving) ++count
    if (opacity !== last) wasLeaving = opacity < last
    last = opacity
    onStep()
  })
  return count
}
