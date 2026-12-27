import { describe, expect, it } from '@jest/globals'
import { render, screen } from '@testing-library/react-native'
import * as React from 'react'
import Animated, { ReduceMotion } from 'react-native-reanimated'

import {
  type Anim,
  EdgeAnim,
  fadeIn,
  fadeInDown20
} from '../../components/common/EdgeAnim'

/** The settings of the builder `EdgeAnim` hands over, functions left out. */
const builtFrom = (enter: Anim): unknown => {
  render(<EdgeAnim enter={enter} />)
  const { entering } = screen.UNSAFE_getByType(Animated.View).props
  return JSON.parse(JSON.stringify(entering))
}

describe('EdgeAnim', () => {
  it.each([fadeIn, fadeInDown20])(
    "passes reduceMotion on, and follows the system's setting without it",
    anim => {
      const system = builtFrom(anim)
      expect(system).toMatchObject({
        durationV: 300,
        reduceMotionV: ReduceMotion.System
      })
      expect(builtFrom({ ...anim, reduceMotion: ReduceMotion.Never })).toEqual({
        ...(system as object),
        reduceMotionV: ReduceMotion.Never
      })
    }
  )
})
