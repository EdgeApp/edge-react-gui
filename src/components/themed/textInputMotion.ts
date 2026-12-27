/**
 * IMPORTANT: Changes in this file MUST be synced between edge-react-gui and
 * edge-login-ui-rn!
 */

import { ReduceMotion, type WithTimingConfig } from 'react-native-reanimated'

import { DEFAULT_ANIMATION_DURATION_MS } from '../common/EdgeAnim'

/** Runs under Reduce Motion too, where the styles turn it into fades. */
export const textInputTiming: WithTimingConfig = {
  duration: DEFAULT_ANIMATION_DURATION_MS,
  reduceMotion: ReduceMotion.Never
}

/**
 * How large something is at a progress from 0 to 1. Under Reduce Motion it
 * changes in one step halfway, while `opacityAt` hides it.
 */
export function sizeAt(progress: number, isReducedMotion: boolean): number {
  'worklet'
  if (!isReducedMotion) return progress
  return progress < 0.5 ? 0 : 1
}

/**
 * The opacity that goes with `sizeAt`. It stays 0 for a moment on both sides
 * of the step. `textInputTiming` moves by up to 0.11 in a frame there, so the
 * last frame before the step and the first one after it are both hidden.
 */
export function opacityAt(progress: number, isReducedMotion: boolean): number {
  'worklet'
  if (!isReducedMotion) return 1
  return Math.max(0, (Math.abs(progress - 0.5) - 0.125) / 0.375)
}
