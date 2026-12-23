/**
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals'
import { base16 } from 'rfc4648'

import { P3_PROFILE, withChunk, withProfile } from '../test/colourPng'
import { colourSpaceOf, inSrgb } from './imageColour'
import { decodePng, encodePng } from './imageMask'

/** A PNG of one row, one pixel a colour, with nothing said of its colours. */
const row = (...colours: number[][]): Buffer =>
  encodePng({
    width: colours.length,
    height: 1,
    data: Buffer.from(colours.flatMap(rgb => [...rgb, 255]))
  })
const hex = (text: string): Buffer => Buffer.from(base16.parse(text))

/** hCaptcha's teal, as one phone wrote it in sRGB and another in Display P3. */
const TEAL = [0, 131, 143]
const TEAL_P3 = [57, 129, 141]

/** The profile with one of its s15Fixed16 numbers changed. */
function changed(tag: string, at: number, value: number): Buffer {
  const profile = Buffer.from(P3_PROFILE)
  const entry = profile.indexOf(tag, 128, 'latin1')
  profile.writeInt32BE(
    Math.round(value * 65536),
    profile.readUInt32BE(entry + 4) + at
  )
  return profile
}

/** The profile with its curves as ICC type 3, which has no numbers to add on. */
function shortCurve(): Buffer {
  const profile = Buffer.from(P3_PROFILE)
  const entry = profile.indexOf('rTRC', 128, 'latin1')
  // The three channels share the one curve:
  profile.writeUInt16BE(3, profile.readUInt32BE(entry + 4) + 8)
  return profile
}

/** The profile with sRGB's primaries in place of Display P3's. */
function srgbProfile(): Buffer {
  const profile = Buffer.from(P3_PROFILE)
  const primaries = {
    rXYZ: [0.4361, 0.2225, 0.0139],
    gXYZ: [0.3851, 0.7169, 0.0971],
    bXYZ: [0.1431, 0.0606, 0.7139]
  }
  for (const [tag, xyz] of Object.entries(primaries)) {
    const entry = profile.indexOf(tag, 128, 'latin1')
    const start = profile.readUInt32BE(entry + 4) + 8
    xyz.forEach((x, i) => {
      profile.writeInt32BE(Math.round(x * 65536), start + i * 4)
    })
  }
  return profile
}

describe('colourSpaceOf', () => {
  const png = row(TEAL)
  const GAMMA = hex('0000b18f')
  const CHROMATICITIES = hex(
    '00007a26000080840000fa00000080e8000075300000ea6000003a9800001770'
  )

  it.each([
    ['nothing', png, 'srgb'],
    ['an sRGB chunk', withChunk(png, 'sRGB', hex('00')), 'srgb'],
    [
      "sRGB's gamma and chromaticities",
      withChunk(withChunk(png, 'gAMA', GAMMA), 'cHRM', CHROMATICITIES),
      'srgb'
    ],
    ['an sRGB profile', withProfile(png, srgbProfile()), 'srgb'],
    ["a phone's Display P3 profile", withProfile(png), 'display-p3'],
    [
      'the same profile with the shorter curve',
      withProfile(png, shortCurve()),
      'display-p3'
    ],
    ["sRGB's cICP", withChunk(png, 'cICP', hex('010d0001')), 'srgb'],
    [
      "Display P3's cICP",
      withChunk(png, 'cICP', hex('0c0d0001')),
      'display-p3'
    ],
    [
      'a cICP over a profile',
      withChunk(withProfile(png), 'cICP', hex('010d0001')),
      'srgb'
    ],
    [
      'a profile over an sRGB chunk',
      withProfile(withChunk(png, 'sRGB', hex('00'))),
      'display-p3'
    ]
  ])('reads %s', (_, bytes, space) => {
    expect(colourSpaceOf(bytes)).toBe(space)
  })

  const table = Buffer.from(P3_PROFILE)
  table.write('curv', table.readUInt32BE(table.indexOf('rTRC', 128) + 4))
  const plainGamma = Buffer.from(P3_PROFILE)
  plainGamma.writeUInt16BE(
    0,
    plainGamma.readUInt32BE(plainGamma.indexOf('rTRC', 128) + 4) + 8
  )
  const lookup = Buffer.from(P3_PROFILE)
  lookup.write('A2B0', lookup.indexOf('cprt', 128))
  const noBlue = Buffer.from(P3_PROFILE)
  noBlue.write('none', noBlue.indexOf('bXYZ', 128))
  const grey = Buffer.from(P3_PROFILE)
  grey.write('GRAY', 16)

  it.each([
    ['other primaries', changed('gXYZ', 8, 0.35)],
    ['another curve', changed('gTRC', 12, 2.2)],
    ['a curve with light added on', changed('gTRC', 32, 0.05)],
    ['a curve given as a table', table],
    ['a curve of another type', plainGamma],
    ['a lookup table', lookup],
    ['a primary missing', noBlue],
    ['no RGB', grey]
  ])('names a profile with %s, never taking it for sRGB', (_, profile) => {
    expect(() => colourSpaceOf(withProfile(png, profile, 'Odd'))).toThrow(
      'its colour profile "Odd" is not one the compare knows, sRGB or Display P3'
    )
  })

  it.each([
    [
      'a cICP of another space',
      withChunk(png, 'cICP', hex('09100001')),
      'cICP 09100001'
    ],
    ['another gamma', withChunk(png, 'gAMA', hex('000186a0')), 'gAMA 000186a0'],
    [
      'other chromaticities',
      withChunk(png, 'cHRM', Buffer.alloc(32)),
      'cHRM 0000'
    ],
    [
      'a profile it cannot unpack',
      withChunk(png, 'iCCP', Buffer.from('Bad\0\0xx', 'latin1')),
      'its colour profile "Bad" cannot be read'
    ],
    [
      'a profile cut short',
      withProfile(png, P3_PROFILE.subarray(0, 140)),
      'its colour profile "Skia" cannot be read'
    ]
  ])('names %s', (_, bytes, message) => {
    expect(() => colourSpaceOf(bytes)).toThrow(message)
    expect(() => inSrgb(bytes)).toThrow(message)
  })
})

describe('inSrgb', () => {
  it('gives an sRGB or untagged image its own pixels', () => {
    // Every value of a channel, alone and beside others:
    const png = row(
      ...Array.from({ length: 256 }, (_, i) => [i, 255 - i, (i * 7) % 256])
    )
    const image = decodePng(png)
    for (const bytes of [png, withChunk(png, 'sRGB', hex('00'))]) {
      expect(inSrgb(bytes, image)).toBe(image)
      expect(inSrgb(bytes).data).toEqual(image.data)
    }
  })

  it("gives a Display P3 image's colours their sRGB numbers", () => {
    const png = withProfile(
      row(TEAL_P3, [128, 128, 128], [234, 51, 35], [0, 255, 0], [255, 255, 255])
    )
    const image = decodePng(png)
    const before = Buffer.from(image.data)
    const { data, width, height } = inSrgb(png, image)
    expect([width, height]).toEqual([5, 1])
    const pixels = Array.from({ length: 5 }, (_, i) => [
      ...data.subarray(i * 4, i * 4 + 4)
    ])
    // The teal comes back within a byte's rounding of the P3 numbers:
    TEAL.forEach((value, i) => {
      expect(Math.abs(pixels[0][i] - value)).toBeLessThanOrEqual(2)
    })
    expect(pixels.slice(1)).toEqual([
      [128, 128, 128, 255],
      // sRGB's own red, as Display P3 numbers it:
      [255, expect.any(Number), expect.any(Number), 255],
      // A green sRGB does not have takes the nearest of each channel:
      [0, 255, 0, 255],
      [255, 255, 255, 255]
    ])
    expect(pixels[2][1]).toBeLessThanOrEqual(3)
    expect(pixels[2][2]).toBeLessThanOrEqual(3)
    // The decoded capture is another reader's too, so it stays as it was:
    expect(image.data).toEqual(before)
  })
})
