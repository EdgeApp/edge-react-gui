import * as React from 'react'
import type { ViewStyle } from 'react-native'
import {
  type AnimatedStyle,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { runOnJS } from 'react-native-worklets'

import { getDeviceSettings } from '../../actions/DeviceSettingsActions'
import { useHandler } from '../../hooks/useHandler'

const FADE_OUT_MS = 100
const FADE_IN_MS = 200
const MAX_WAIT_MS = 500

// A short fade moves nothing, so it also runs with Reduce Motion on. Without
// it, the end of a search would draw new rows as the keyboard closes, and iOS
// would fling them in from the corner of the list:
const reduceMotion = ReduceMotion.Never

/** The props that fade the content. Its outermost animated view takes them. */
export interface FadeProps {
  pointerEvents: 'auto' | 'none'
  style: AnimatedStyle<ViewStyle>
}

interface Props<T> {
  /** What to draw. Memoize this, since a new object counts as a change. */
  value: T

  /**
   * Draws a value, which is an older one while the content fades out. This
   * adds no view of its own around the content, since the scenes that use it
   * are nested nearly as deep as iOS accessibility can read.
   */
  children: (value: T, fadeProps: FadeProps) => React.ReactNode

  /** True if this change goes behind a fade. Others show at once. */
  shouldFade: (drawn: T, next: T) => boolean

  /**
   * False while a value is still loading its content. The old content stays,
   * or the faded-out view stays invisible, until the value is ready or half a
   * second has passed.
   */
  isReady?: (value: T) => boolean
}

interface State<T> {
  phase: 'shown' | 'leaving' | 'hidden'
  drawn: T

  /** True if a value took too long, so we draw it as it is. */
  gaveUp: boolean
}

/**
 * Puts large changes to its content behind one short fade. The content fades
 * out, changes while it is invisible, and fades in again, which costs the same
 * no matter how many rows change.
 */
export function FadeOnChange<T>(props: Props<T>): React.ReactElement {
  const { value, children, shouldFade, isReady = () => true } = props

  const [state, setState] = React.useState<State<T>>({
    phase: 'shown',
    drawn: value,
    gaveUp: false
  })

  // Take the new value while rendering, so no frame shows a mix:
  const next = getNextState(state, value, shouldFade, isReady)
  if (next !== state) setState(next)
  const { phase, drawn, gaveUp } = next

  const handleFadedOut = useHandler(() => {
    setState(state => ({ ...state, phase: 'hidden' }))
  })

  const opacity = useSharedValue(1)
  React.useEffect(() => {
    if (phase === 'leaving') {
      opacity.value = withTiming(
        0,
        { duration: FADE_OUT_MS, reduceMotion },
        finished => {
          if (finished === true) runOnJS(handleFadedOut)()
        }
      )
    } else if (phase === 'shown') {
      opacity.value = withTiming(1, { duration: FADE_IN_MS, reduceMotion })
    }
  }, [handleFadedOut, opacity, phase])

  // Something is loading if the value we were given is not the one we drew:
  const isWaiting =
    !gaveUp && !isReady(value) && (phase === 'hidden' || drawn !== value)
  React.useEffect(() => {
    if (!isWaiting) return
    const timeout = setTimeout(() => {
      setState(state => ({
        ...state,
        phase: state.phase === 'shown' ? 'leaving' : state.phase,
        gaveUp: true
      }))
    }, MAX_WAIT_MS)
    return () => {
      clearTimeout(timeout)
    }
  }, [isWaiting])

  const opacityStyle = useAnimatedStyle(() => ({ opacity: opacity.value }))

  // Nobody can mean to tap what they cannot see:
  const pointerEvents = phase === 'hidden' ? 'none' : 'auto'
  const fadeProps = React.useMemo<FadeProps>(
    () => ({ pointerEvents, style: opacityStyle }),
    [opacityStyle, pointerEvents]
  )

  return <>{children(drawn, fadeProps)}</>
}

/**
 * Decides what to draw for a value. Returns the same state if nothing changes.
 */
function getNextState<T>(
  state: State<T>,
  value: T,
  shouldFade: (drawn: T, next: T) => boolean,
  isReady: (value: T) => boolean
): State<T> {
  const { phase, drawn, gaveUp } = state

  if (getDeviceSettings().disableAnimations) {
    return phase === 'shown' && drawn === value
      ? state
      : { phase: 'shown', drawn: value, gaveUp: false }
  }

  switch (phase) {
    case 'leaving':
      // The old content stays until it is invisible:
      return state

    case 'hidden':
      if (gaveUp || isReady(value)) {
        return { phase: 'shown', drawn: value, gaveUp: false }
      }
      return drawn === value ? state : { ...state, drawn: value }

    case 'shown':
      if (drawn === value) return state
      if (shouldFade(drawn, value)) return { ...state, phase: 'leaving' }
      // Keep what we have until the new content arrives:
      if (isReady(drawn) && !isReady(value)) return state
      return { ...state, drawn: value }
  }
}
