/**
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals'

import {
  compareImages,
  decodePng,
  encodePng,
  hasArea,
  type Image,
  keptPixels,
  maskImage,
  statusBarBox
} from './imageMask'

function grey(width: number, height: number): Image {
  return { width, height, data: Buffer.alloc(width * height * 4, 128) }
}

/** The kept map as rows of 0 and 1, for reading. */
function rows(kept: Uint8Array, width: number): string[] {
  const out: string[] = []
  for (let i = 0; i < kept.length; i += width) {
    out.push([...kept.subarray(i, i + width)].join(''))
  }
  return out
}

describe('the golden masks', () => {
  it('sizes the status bar by platform, rounding up', () => {
    expect(statusBarBox('ios', 1178, 2556)).toEqual({
      x: 0,
      y: 0,
      width: 1178,
      height: 154
    })
    expect(statusBarBox('android', 1440, 3120)).toEqual({
      x: 0,
      y: 0,
      width: 1440,
      height: 150
    })
  })

  it('keeps everything with no include, only the includes with one, and excludes last whatever the order', () => {
    expect(rows(keptPixels(4, 2, []), 4)).toEqual(['1111', '1111'])
    expect(
      rows(
        keptPixels(4, 2, [
          { exclude: { x: 1, y: 0, width: 1, height: 2 } },
          { include: { x: 0, y: 0, width: 2, height: 2 } },
          { include: { x: 3, y: 1, width: 1, height: 1 } }
        ]),
        4
      )
    ).toEqual(['1000', '1001'])
  })

  it('clips a box past the edge, and paints nothing for one with no area there', () => {
    expect(
      rows(
        keptPixels(3, 2, [
          { exclude: { x: -5, y: 1, width: 6, height: 9 } },
          { exclude: { x: 10, y: 0, width: 2, height: 2 } }
        ]),
        3
      )
    ).toEqual(['111', '011'])
    expect(hasArea({ x: 0, y: 0, width: 1, height: 1 })).toBe(true)
    expect(hasArea({ x: 0, y: 0, width: 1, height: -1 })).toBe(false)
    expect(hasArea({ x: Number.NaN, y: 0, width: 1, height: 1 })).toBe(false)
  })

  it('paints the masked pixels black, and round-trips through PNG', () => {
    const masked = maskImage(grey(2, 1), Uint8Array.from([0, 1]))
    expect([...masked.data]).toEqual([0, 0, 0, 255, 128, 128, 128, 128])
    expect(decodePng(encodePng(masked))).toEqual(masked)
  })

  it('counts nothing of a fully masked image, and refuses two sizes', () => {
    const none = compareImages(grey(2, 2), grey(2, 2), new Uint8Array(4))
    expect([
      none.differingPixels,
      none.keptPixels,
      none.differingPercent
    ]).toEqual([0, 0, 0])
    expect(() =>
      compareImages(grey(2, 2), grey(2, 3), new Uint8Array(4).fill(1))
    ).toThrow('the capture is 2x3, the golden 2x2')
  })
})
