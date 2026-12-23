// The colours of a golden's two images, brought to one colour space before
// they are compared. An Android phone set to a wide-colour display mode
// writes its screenshots in Display P3 and says so in the PNG, so the same
// colour has other numbers there than on a phone that writes sRGB.

import { inflateSync } from 'node:zlib'

import { base16 } from 'rfc4648'

import { decodePng, type Image } from './imageMask'

/** The colour spaces a golden's image may be in. */
export type ColourSpace = 'display-p3' | 'srgb'

const PNG_SIGNATURE_BYTES = 8
/** A chunk's length and type before its data, and its checksum after. */
const CHUNK_HEAD_BYTES = 8
const CHUNK_TAIL_BYTES = 4

/** Far above any RGB profile of a matrix and curves; a phone's has 520 bytes. */
const MOST_PROFILE_BYTES = 1 << 20

/** The PNG's chunks before its pixels, where every colour chunk must be. */
function headChunks(bytes: Uint8Array): Map<string, Buffer> {
  const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const chunks = new Map<string, Buffer>()
  let at = PNG_SIGNATURE_BYTES
  while (at + CHUNK_HEAD_BYTES <= png.length) {
    const start = at + CHUNK_HEAD_BYTES
    const type = png.toString('latin1', at + 4, start)
    if (type === 'IDAT') break
    const end = start + png.readUInt32BE(at)
    chunks.set(type, png.subarray(start, end))
    at = end + CHUNK_TAIL_BYTES
  }
  return chunks
}

/** An ICC profile's red, green and blue in XYZ, one after the other. */
const PROFILE_PRIMARIES: Record<ColourSpace, number[]> = {
  'display-p3': [
    0.5151, 0.2412, -0.0011, 0.292, 0.6922, 0.0419, 0.1571, 0.0666, 0.7841
  ],
  srgb: [0.4361, 0.2225, 0.0139, 0.3851, 0.7169, 0.0971, 0.1431, 0.0606, 0.7139]
}

/** The sRGB curve as an ICC parametric curve: g, a, b, c and d. */
const SRGB_CURVE = [2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045]

/**
 * The parametric curves that can say it, by their ICC type: 3 has those five
 * numbers, and 4 two more to add on, which are zero for sRGB's.
 */
const SRGB_CURVES: Record<number, number[] | undefined> = {
  3: SRGB_CURVE,
  4: [...SRGB_CURVE, 0, 0]
}

/** How far a profile's figures may be rounded from the ones above. */
const PROFILE_TOLERANCE = 0.001

const near = (actual: number[], expected: number[]): boolean =>
  actual.length === expected.length &&
  actual.every((x, i) => Math.abs(x - expected[i]) <= PROFILE_TOLERANCE)

/** `count` of an ICC profile's s15Fixed16 numbers. */
const fixedNumbers = (tag: Buffer, at: number, count: number): number[] =>
  Array.from({ length: count }, (_, i) => tag.readInt32BE(at + i * 4) / 65536)

/**
 * The colour space an ICC profile describes, by its figures and never its
 * name; undefined for one with other primaries, another curve, or a curve
 * given as a table.
 */
function profileSpace(profile: Buffer): ColourSpace | undefined {
  if (profile.toString('latin1', 16, 20) !== 'RGB ') return
  const tags = new Map<string, Buffer>()
  const count = profile.readUInt32BE(128)
  for (let at = 132; at < 132 + count * 12; at += 12) {
    const offset = profile.readUInt32BE(at + 4)
    tags.set(
      profile.toString('latin1', at, at + 4),
      profile.subarray(offset, offset + profile.readUInt32BE(at + 8))
    )
  }
  // A profile with a lookup table is not its matrix and curves alone:
  if (tags.has('A2B0')) return
  const primaries: number[] = []
  for (const channel of ['r', 'g', 'b']) {
    const curve = tags.get(`${channel}TRC`)
    const primary = tags.get(`${channel}XYZ`)
    if (curve == null || primary == null) return
    if (curve.toString('latin1', 0, 4) !== 'para') return
    const wanted = SRGB_CURVES[curve.readUInt16BE(8)]
    if (wanted == null) return
    if (!near(fixedNumbers(curve, 12, wanted.length), wanted)) return
    primaries.push(...fixedNumbers(primary, 8, 3))
  }
  if (near(primaries, PROFILE_PRIMARIES['display-p3'])) return 'display-p3'
  if (near(primaries, PROFILE_PRIMARIES.srgb)) return 'srgb'
}

/** The same two spaces as a `cICP` chunk's four bytes. */
const CICP_SPACES: Record<string, ColourSpace | undefined> = {
  '010d0001': 'srgb',
  '0c0d0001': 'display-p3'
}

/** A chunk's bytes as the tables here, and a failure's message, give them. */
const hexOf = (chunk: Buffer | undefined): string | undefined =>
  chunk == null ? undefined : base16.stringify(chunk).toLowerCase()

/** The `gAMA` and `cHRM` chunks that stand for sRGB. */
const SRGB_GAMMA = '0000b18f'
const SRGB_CHROMATICITIES =
  '00007a2600008084' +
  '0000fa00000080e8' +
  '000075300000ea60' +
  '00003a9800001770'

/**
 * The colour space a PNG says it is in, by the chunk that rules over the
 * others where it has several. One that says nothing is sRGB, as PNG viewers
 * take it. Throws for any other, and for a profile that cannot be read: its
 * numbers are not sRGB's, so to compare them as such could pass or fail
 * wrongly.
 */
export function colourSpaceOf(bytes: Uint8Array): ColourSpace {
  const chunks = headChunks(bytes)

  const cicp = hexOf(chunks.get('cICP'))
  if (cicp != null) {
    const space = CICP_SPACES[cicp]
    if (space != null) return space
    throw new Error(
      `its colour space is not one the compare knows: cICP ${cicp}`
    )
  }

  const iccp = chunks.get('iCCP')
  if (iccp != null) {
    // Its name, a zero, the compression method and the compressed profile:
    const nameEnd = iccp.indexOf(0)
    const name = JSON.stringify(
      iccp.toString('latin1', 0, Math.max(0, nameEnd))
    )
    let space: ColourSpace | undefined
    try {
      space = profileSpace(
        inflateSync(iccp.subarray(nameEnd + 2), {
          maxOutputLength: MOST_PROFILE_BYTES
        })
      )
    } catch (error: unknown) {
      throw new Error(
        `its colour profile ${name} cannot be read: ${String(error)}`
      )
    }
    if (space != null) return space
    throw new Error(
      `its colour profile ${name} is not one the compare knows, sRGB or Display P3`
    )
  }

  if (chunks.has('sRGB')) return 'srgb'
  const gamma = hexOf(chunks.get('gAMA')) ?? SRGB_GAMMA
  const chromaticities = hexOf(chunks.get('cHRM')) ?? SRGB_CHROMATICITIES
  if (gamma !== SRGB_GAMMA || chromaticities !== SRGB_CHROMATICITIES) {
    throw new Error(
      `its colour space is not one the compare knows: gAMA ${gamma}, cHRM ${chromaticities}`
    )
  }
  return 'srgb'
}

/** Linear Display P3 to linear sRGB; both have the same white, so each row adds up to 1. */
const P3_TO_SRGB = [
  [1.22494018, -0.22494018, 0],
  [-0.04205695, 1.04205695, 0],
  [-0.01963755, -0.07863605, 1.0982736]
]

/** Each byte's linear light; the two spaces share the sRGB curve. */
const LINEAR = Float64Array.from({ length: 256 }, (_, byte) => {
  const x = byte / 255
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
})

/** The steps of the table back to bytes: finer than a byte even near black. */
const LIGHT_STEPS = 65535
const BYTES = Uint8Array.from({ length: LIGHT_STEPS + 1 }, (_, step) => {
  const x = step / LIGHT_STEPS
  return Math.round(
    255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055)
  )
})

/** A colour outside sRGB takes the nearest value it has in each channel. */
const toByte = (light: number): number =>
  BYTES[Math.round(Math.min(1, Math.max(0, light)) * LIGHT_STEPS)]

/** A Display P3 image's own colours in sRGB numbers; the image is untouched. */
function p3ToSrgb(image: Image): Image {
  const data = Buffer.from(image.data)
  const [toR, toG, toB] = P3_TO_SRGB
  for (let at = 0; at < data.length; at += 4) {
    // A grey is the same in both, and most of a screen is grey:
    if (data[at] === data[at + 1] && data[at] === data[at + 2]) continue
    const r = LINEAR[data[at]]
    const g = LINEAR[data[at + 1]]
    const b = LINEAR[data[at + 2]]
    data[at] = toByte(toR[0] * r + toR[1] * g + toR[2] * b)
    data[at + 1] = toByte(toG[0] * r + toG[1] * g + toG[2] * b)
    data[at + 2] = toByte(toB[0] * r + toB[1] * g + toB[2] * b)
  }
  return { ...image, data }
}

/**
 * A decoded PNG with its colours as sRGB, for a compare; the file itself is
 * never changed. An image that is sRGB, or says nothing, comes back as it is.
 */
export function inSrgb(
  bytes: Uint8Array,
  image: Image = decodePng(bytes)
): Image {
  return colourSpaceOf(bytes) === 'srgb' ? image : p3ToSrgb(image)
}
