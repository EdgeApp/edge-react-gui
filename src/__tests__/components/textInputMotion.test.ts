import { describe, expect, it } from '@jest/globals'

import { opacityAt, sizeAt } from '../../components/themed/textInputMotion'

/** Reanimated's own easing for `withTiming`, which the fields use. */
const progressAt = (ms: number): number => {
  const t = Math.min(Math.max(ms / 300, 0), 1)
  return t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t)
}

describe('textInputMotion', () => {
  it('follows the progress, always visible', () => {
    for (const progress of [0, 0.3, 0.5, 1]) {
      expect(sizeAt(progress, false)).toBe(progress)
      expect(opacityAt(progress, false)).toBe(1)
    }
  })

  it('fades out, steps halfway and fades in under Reduce Motion', () => {
    expect([0, 0.49, 0.5, 1].map(p => sizeAt(p, true))).toEqual([0, 0, 1, 1])
    expect([0, 1].map(p => opacityAt(p, true))).toEqual([1, 1])
    expect([0.38, 0.5, 0.62].map(p => opacityAt(p, true))).toEqual([0, 0, 0])
    expect(opacityAt(0.25, true)).toBeCloseTo(1 / 3)
    expect(opacityAt(0.75, true)).toBeCloseTo(1 / 3)
  })

  it('is hidden in the frames on both sides of the step', () => {
    const frameMs = 1000 / 60
    // Wherever the frames fall:
    for (let start = 0; start < frameMs; start += 0.5) {
      for (let ms = start; ms < 300; ms += frameMs) {
        const [before, after] = [progressAt(ms), progressAt(ms + frameMs)]
        if (sizeAt(before, true) === sizeAt(after, true)) continue
        expect([opacityAt(before, true), opacityAt(after, true)]).toEqual([
          0, 0
        ])
      }
    }
  })
})
