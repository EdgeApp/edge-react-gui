// The golden layer's own image work, until Mason's assertScreenshot takes
// region masks (EdgeApp/mason#45): the boxes a golden keeps and leaves out,
// painted on the pinned image and the capture alike, and the pixels that
// still differ, counted as Mason counts them.

import { PNG } from 'pngjs'

/**
 * A box, in the unit its user states: the full image's pixels, as captured,
 * in this module and in a golden's `regions`, and the points of the
 * hierarchy's `bounds` in its `pointRegions`.
 */
export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/**
 * A golden's region: `include` boxes are the parts of the image kept (all of
 * it when there is none), and `exclude` boxes are then left out.
 */
export type Region = { include: Box } | { exclude: Box }

/** A decoded image: RGBA bytes, row by row. */
export interface Image {
  width: number
  height: number
  data: Buffer
}

/** The masked pixels' colour, as Mason paints them: opaque black. */
const MASKED = [0, 0, 0, 255]

/**
 * Maestro's per-pixel tolerance, as Mason's `CompareImages` applies it: a
 * pixel differs when its RGB distance is more than a tenth of the largest.
 */
const PIXEL_TOLERANCE = 0.1
const DIFFERENCE_LIMIT = (PIXEL_TOLERANCE * Math.sqrt(255 * 255 * 3)) ** 2

/**
 * How much of the image's height the status bar takes: its clock, signal,
 * battery and notification icons change from run to run and phone to phone.
 * Measured on the bench phones' captures with room to spare above the app's
 * header: 150 px of a Pixel 6 Pro's 3120, 154 px of an iPhone 15's 2556.
 */
export const STATUS_BAR_FRACTION: Record<'ios' | 'android', number> = {
  ios: 0.06,
  android: 0.048
}

/** The status bar's box on an image of this size. */
export function statusBarBox(
  os: 'ios' | 'android',
  width: number,
  height: number
): Box {
  return {
    x: 0,
    y: 0,
    width,
    height: Math.ceil(height * STATUS_BAR_FRACTION[os])
  }
}

export function decodePng(bytes: Uint8Array): Image {
  const png = PNG.sync.read(Buffer.from(bytes))
  return { width: png.width, height: png.height, data: png.data }
}

export function encodePng(image: Image): Buffer {
  const png = new PNG({ width: image.width, height: image.height })
  image.data.copy(png.data)
  return PNG.sync.write(png)
}

/** A box's pixel rows and columns on this image, or undefined when it has no area. */
function clip(
  box: Box,
  image: Image
): { x0: number; y0: number; x1: number; y1: number } | undefined {
  const x0 = Math.max(0, Math.floor(box.x))
  const y0 = Math.max(0, Math.floor(box.y))
  const x1 = Math.min(image.width, Math.ceil(box.x + box.width))
  const y1 = Math.min(image.height, Math.ceil(box.y + box.height))
  if (x1 <= x0 || y1 <= y0) return
  return { x0, y0, x1, y1 }
}

/** Whether a box has an area at all: a spec's box that does not is refused. */
export function hasArea(box: Box): boolean {
  return (
    [box.x, box.y, box.width, box.height].every(Number.isFinite) &&
    box.width > 0 &&
    box.height > 0
  )
}

/**
 * Which pixels the regions keep: those inside any `include` box (every pixel
 * when there is none), less those inside any `exclude` box, whatever order
 * the regions are listed in. A box past the image's edge is clipped to it.
 */
export function keptPixels(
  width: number,
  height: number,
  regions: Region[]
): Uint8Array {
  const image = { width, height, data: Buffer.alloc(0) }
  const includes = regions.flatMap(r => ('include' in r ? [r.include] : []))
  const excludes = regions.flatMap(r => ('exclude' in r ? [r.exclude] : []))
  const kept = new Uint8Array(width * height).fill(includes.length > 0 ? 0 : 1)
  const paint = (box: Box, value: 0 | 1): void => {
    const area = clip(box, image)
    if (area == null) return
    for (let y = area.y0; y < area.y1; ++y) {
      kept.fill(value, y * width + area.x0, y * width + area.x1)
    }
  }
  for (const box of includes) paint(box, 1)
  for (const box of excludes) paint(box, 0)
  return kept
}

/** A copy of the image with every pixel the regions do not keep painted black. */
export function maskImage(image: Image, kept: Uint8Array): Image {
  const data = Buffer.from(image.data)
  for (let i = 0; i < kept.length; ++i) {
    if (kept[i] === 0) data.set(MASKED, i * 4)
  }
  return { width: image.width, height: image.height, data }
}

export interface ImageCompare {
  /** The kept pixels whose colour differs beyond the tolerance. */
  differingPixels: number
  /** The pixels compared: the kept ones, not the masked. */
  keptPixels: number
  /** The differing pixels as a percentage of the kept ones. */
  differingPercent: number
  /** The masked capture, the differing pixels in magenta. */
  diff: Image
}

/**
 * Compares the kept pixels of two images of one size, as Mason's
 * `CompareImages` does, and draws the differences on the masked capture.
 */
export function compareImages(
  reference: Image,
  capture: Image,
  kept: Uint8Array
): ImageCompare {
  if (
    reference.width !== capture.width ||
    reference.height !== capture.height
  ) {
    throw new Error(
      `the capture is ${capture.width}x${capture.height}, the golden ${reference.width}x${reference.height}`
    )
  }
  const diff = maskImage(capture, kept)
  let differing = 0
  let total = 0
  for (let i = 0; i < kept.length; ++i) {
    if (kept[i] === 0) continue
    ++total
    const at = i * 4
    const dr = capture.data[at] - reference.data[at]
    const dg = capture.data[at + 1] - reference.data[at + 1]
    const db = capture.data[at + 2] - reference.data[at + 2]
    if (dr * dr + dg * dg + db * db > DIFFERENCE_LIMIT) {
      ++differing
      diff.data.set([255, 0, 255, 255], at)
    }
  }
  return {
    differingPixels: differing,
    keptPixels: total,
    differingPercent: total === 0 ? 0 : (differing / total) * 100,
    diff
  }
}
