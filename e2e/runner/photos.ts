// The photo library of a scenario's phones, for `ctx.photoLibrary`. The
// phones are shared and hold other people's pictures, so everything here
// keeps to this run's own images:
//
//   - an image is told by its mark, a capture date no real picture has
//     (`markOf`), and on Android's Files by a name with the run's id. Nothing
//     is ever picked by its place, and a find that matches nothing taps
//     nothing;
//   - `removeMedia` is never sent: on Android it clears the index of every
//     picture on the phone;
//   - nothing is captured while Photos or Files is open. The phone is
//     attached with devices.ts's `NO_CAPTURES`, and Mason's words for a
//     failed find, which quote the labels near it, are never passed on;
//   - each image ends `removed`, once a look through the whole list found it
//     gone, or `left`, which makes the run a harness error. Both are final.
//     `<runDir>/photos.json` has them at every change.
//
// The removal (`end`) never rejects, since its callers release the phones and
// take the stack down after it. It waits for the scenario's calls in flight
// (TAKE_OVER_MS), then cleans all the phones at once, each in a time of its
// own (CLEAN_MS) and whatever becomes of the others, and puts each back on
// its home screen (LEAVE_MS).

import { randomInt } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { StepResult } from '@edge.app/mason-types/testing'
import { PNG } from 'pngjs'
import qrcodeGenerator from 'qrcode-generator'

import type { LibraryImage, PhotoLibraryMaker } from '../core/context'
import { type EdgeDevice, isCommandFailure } from '../core/device'
import type { Platform } from '../core/e2eSpec'
import { HarnessError } from '../core/result'
import type { DevicesClient } from './devices'
import { mayAttachAgain } from './masonOutage'
import type { Timers } from './mesh'
import { hide, holdsSecret } from './redact'

/**
 * The most images of a run. Eleven is what was measured: the picker's swipes
 * (`PICKER_SWIPES` in rigs/scan.ts) reach the farthest of eleven, and CLEAN_MS
 * holds the removal of eleven. The time zones of `marksOf` need fewer than 15.
 */
export const MAX_IMAGES = 11

/**
 * The longest the removal waits for the scenario's calls in flight, which is
 * no part of CLEAN_MS. It is twice the longest limit of a step that a spec
 * with `photos: true` can send (`WAIT_STEP_MS` in core/device.ts), and twice
 * the 15 s an iPhone takes to add eleven images.
 */
export const TAKE_OVER_MS = 30_000

/**
 * The longest the removal takes on a phone, counted from when it can start.
 * Eleven images took up to 64 s on an iPhone and 61 s on Android, before each
 * look went through the whole list, which adds about 10 s.
 *
 * `INTERRUPTED_WAIT_MS` (lanes.ts) holds TAKE_OVER_MS, this, LEAVE_MS twice,
 * then for the network TAKE_OVER_MS again and RESTORE_MS twice (network.ts),
 * HIDE_KEYS_MS (apps.ts), END_BROWSER_MS (lanes.ts) and 40 s more, in which
 * `lanes run` lets go of the phone and the stack: raise it with any of these.
 */
export const CLEAN_MS = 100_000

/** The longest each of the two tries to leave the pictures' app takes. */
export const LEAVE_MS = 10_000

/** How many screens past the first a look for the run's images goes. */
const LIST_SWIPES = 4

/** How often the removal asks for a phone that Mason does not answer for. */
export const ATTACH_TRIES = 3

/** How often it opens Photos, when a system prompt stands before it. */
export const OPEN_TRIES = 4

/** The file in the run's directory that lists its images. */
const PHOTOS_JSON = 'photos.json'

const PHOTOS_APP = 'com.apple.mobileslideshow'
const FILES_APP = 'com.google.android.documentsui'
/** Where Mason's `addMedia` puts an image on Android, as Files opens it. */
const FILES_LINK =
  'content://com.android.externalstorage.documents/document/primary%3APictures%2FMaestroRunner'

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
]

const two = (n: number): string => String(n).padStart(2, '0')

// The images:

/** The PNG chunk checksum. `zlib.crc32` is missing from Node 18. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++)
      crc = (crc & 1) === 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** `DateTimeOriginal` and its offset from UTC, as an Exif block. */
function exifOf(taken: Date): Buffer {
  const date = `${taken.getUTCFullYear()}:${two(taken.getUTCMonth() + 1)}:${two(
    taken.getUTCDate()
  )} ${two(taken.getUTCHours())}:${two(taken.getUTCMinutes())}:${two(
    taken.getUTCSeconds()
  )}\0`
  const offset = '+00:00\0'
  const exifAt = 26
  const dateAt = 56
  const offsetAt = dateAt + date.length
  const out = Buffer.alloc(offsetAt + offset.length + 1)
  /** One entry of a directory: its tag, type, count and value. */
  const entry = (
    at: number,
    ...values: [number, number, number, number]
  ): void => {
    out.writeUInt16LE(values[0], at)
    out.writeUInt16LE(values[1], at + 2)
    out.writeUInt32LE(values[2], at + 4)
    out.writeUInt32LE(values[3], at + 8)
  }
  // The header, then a directory of one entry, which points at the Exif one:
  out.write('II*\0', 0, 'latin1')
  out.writeUInt32LE(8, 4)
  out.writeUInt16LE(1, 8)
  entry(10, 0x8769, 4, 1, exifAt)
  out.writeUInt16LE(2, exifAt)
  entry(exifAt + 2, 0x9003, 2, date.length, dateAt)
  entry(exifAt + 14, 0x9011, 2, offset.length, offsetAt)
  out.write(date, dateAt, 'latin1')
  out.write(offset, offsetAt, 'latin1')
  return out
}

/** A PNG of dark and light squares, `isDark` by column and row, with its capture date. */
function draw(
  size: number,
  isDark: (x: number, y: number) => boolean,
  taken: Date
): Buffer {
  const scale = 10
  const png = new PNG({ width: size * scale, height: size * scale })
  for (let y = 0; y < png.height; y++)
    for (let x = 0; x < png.width; x++)
      png.data.fill(
        isDark(Math.floor(x / scale), Math.floor(y / scale)) ? 0 : 255,
        (y * png.width + x) * 4,
        (y * png.width + x) * 4 + 3
      )
  for (let at = 3; at < png.data.length; at += 4) png.data[at] = 255
  const file = PNG.sync.write(png)
  const exif = exifOf(taken)
  const chunk = Buffer.alloc(exif.length + 12)
  chunk.writeUInt32BE(exif.length, 0)
  chunk.write('eXIf', 4, 'latin1')
  exif.copy(chunk, 8)
  chunk.writeUInt32BE(
    crc32(chunk.subarray(4, 8 + exif.length)),
    8 + exif.length
  )
  // Before the pixels, whose chunk starts with its length:
  const pixels = file.indexOf('IDAT') - 4
  return Buffer.concat([file.subarray(0, pixels), chunk, file.subarray(pixels)])
}

/** The empty modules a QR code needs around it. */
const QUIET = 4

/** A PNG of the text's QR code, captured at `taken`. */
export function renderQr(text: string, taken: Date): Buffer {
  const qr = qrcodeGenerator(0, 'M')
  qr.addData(text)
  qr.make()
  const size = qr.getModuleCount()
  const isInside = (n: number): boolean => n >= QUIET && n < size + QUIET
  return draw(
    size + QUIET * 2,
    (x, y) => isInside(x) && isInside(y) && qr.isDark(y - QUIET, x - QUIET),
    taken
  )
}

/** A PNG with no QR code in it, captured at `taken`. */
export function renderPlain(taken: Date): Buffer {
  return draw(48, (x, y) => ((x >> 3) + (y >> 3)) % 2 === 0, taken)
}

/**
 * What a time zone adds to the minute: India, Newfoundland and central
 * Australia are half an hour off the full hour, and Nepal 45 minutes. A run's
 * images are minutes apart, fewer than 15 (MAX_IMAGES), so none of them has
 * another's minute in any zone.
 */
const ZONE_MINUTES = [0, 30, 45]

/** The pattern of the labels of the pictures taken at any of these times. */
function marksOf(times: Date[], platform: Platform): string {
  const [first] = times
  const day = first.getUTCDate()
  const days = `(${day - 1}|${day}|${day + 1})`
  const minutes = times
    .flatMap(taken =>
      ZONE_MINUTES.map(more => two((taken.getUTCMinutes() + more) % 60))
    )
    .join('|')
  const month = MONTHS[first.getUTCMonth()]
  const year = first.getUTCFullYear()
  const time = `[0-9]{1,2}:(${minutes})([^0-9].*)?$`
  return platform === 'ios'
    ? `^Photo, ${month} ${days}, ${year}, ${time}`
    : `^(Selected )?Photo taken on ${month.slice(0, 3)}(${month.slice(
        3
      )})? ${days}, ${year},? ${time}`
}

/**
 * The pattern that tells an image by the label the system gives it, in the
 * library and in the picker: its capture date, to the minute. A phone shows
 * the date in its own time zone, which moves the hour, the day by at most one,
 * and in some zones the minute (ZONE_MINUTES).
 */
export const markOf = (taken: Date, platform: Platform): string =>
  marksOf([taken], platform)

/**
 * The first day of the month a run draws. An iPhone may write a one-digit
 * day with a zero, so the day before it, which a phone west of UTC can show,
 * has two digits as well.
 */
const FIRST_DAY = 11

/** A run's date and hour, as no real picture has. Each image adds a minute. */
function randomDate(): Date {
  return new Date(
    Date.UTC(
      2040 + randomInt(60),
      randomInt(12),
      FIRST_DAY + randomInt(10),
      randomInt(24),
      randomInt(60)
    )
  )
}

// The list of a run's images:

/** One image of a run, as `photos.json` has it. */
interface PhotoRecord {
  name: string
  role: string
  file: string
  mark: string
  /** `pending` until `addMedia` answers; `removed` and `left` are final. */
  state: 'pending' | 'added' | 'removed' | 'left'
  /**
   * Of one that is `left`: a look through the whole list did not show it, or
   * it is still there, or may be, since the removal stopped before it could
   * show that it is gone.
   */
  why?: 'not found' | 'not deleted'
  /** Mason answered that adding it failed, so it may never have been there. */
  refused?: true
}

interface Image extends PhotoRecord {
  taken: Date
}

// Removing them:

/** The removal cannot go on: the phone does not answer, or shows what it should not. */
class CannotRemove extends Error {}

/** What the removal asks of a phone. A command that failed answers undefined. */
type Ask = <T>(
  send: (device: EdgeDevice) => Promise<T>
) => Promise<T | undefined>

interface Removal {
  ask: Ask
  images: Image[]
  runId: string
  sleep: (ms: number) => Promise<void>
}

/** What a removal found: the images it deleted, and those still there after it. */
interface Outcome {
  deleted: Set<Image>
  still: Set<Image>
}

/** The text of the element a step found. */
const textOf = (step: StepResult | undefined): string =>
  step?.element?.text ?? (typeof step?.data === 'string' ? step.data : '')

/** How a platform's list of pictures is walked. */
interface List {
  /** The pattern that matches these images' elements, and no other. */
  patternOf: (images: Image[]) => string
  /** From one stop to the next: slow, since a fling drops the selection. */
  swipe: { start: string; end: string; duration: number }
  /**
   * The bars drawn over the list, where a tap on a scrolled row would land on
   * the bar: the parts of the screen's height between which no bar is.
   */
  clear?: { top: number; bottom: number }
}

const IOS_LIST: List = {
  patternOf: images =>
    marksOf(
      images.map(image => image.taken),
      'ios'
    ),
  // The library opens at its newest end, the last row:
  swipe: { start: '50%, 40%', end: '50%, 75%', duration: 800 },
  clear: { top: 0.16, bottom: 0.86 }
}

const ANDROID_LIST: List = {
  patternOf: images =>
    `^(${images.map(image => image.file.replace('.', '\\.')).join('|')})$`,
  swipe: { start: '50%, 70%', end: '50%, 35%', duration: 800 }
}

/** The image an element's text is of. */
function imageOf(
  list: List,
  images: Iterable<Image>,
  text: string
): Image | undefined {
  return [...images].find(image =>
    new RegExp(list.patternOf([image])).test(text)
  )
}

const NEAR_MS = 1_000

/** Whether a bar covers the middle of the element a step found. */
function isCovered(
  { clear }: List,
  { element }: StepResult,
  height: number | undefined
): boolean {
  const bounds = element?.bounds
  if (clear == null || bounds == null || height == null) return false
  const middle = (bounds.y + bounds.height / 2) / height
  return middle < clear.top || middle > clear.bottom
}

/** Selects each of the images the list shows, stop by stop; answers which. */
async function selectImages(
  { ask, images }: Removal,
  list: List,
  /** Already selected. */
  selected = new Set<Image>()
): Promise<Set<Image>> {
  const screen = await ask(async d => await d.screenSize())
  for (let stop = 0; stop <= LIST_SWIPES; stop++) {
    if (selected.size === images.length) break
    if (stop > 0) await ask(async d => await d.swipe(list.swipe))
    /** Under a bar at this stop. */
    const covered = new Set<Image>()
    for (;;) {
      const wanted = images.filter(
        image => !selected.has(image) && !covered.has(image)
      )
      if (wanted.length === 0) break
      let text = list.patternOf(wanted)
      if (list.clear != null) {
        const seen = await ask(
          async d => await d.copyTextFrom({ text, timeout: NEAR_MS })
        )
        if (seen == null) break
        const image = imageOf(list, wanted, textOf(seen))
        if (image == null) throw new CannotRemove('a find named no image')
        if (isCovered(list, seen, screen?.height)) {
          covered.add(image)
          continue
        }
        text = list.patternOf([image])
      }
      const tapped = await ask(
        async d => await d.tapOn({ text, timeout: NEAR_MS })
      )
      if (tapped == null) break
      const image = imageOf(list, wanted, textOf(tapped))
      if (image == null) throw new CannotRemove('a tap named no image')
      selected.add(image)
    }
  }
  return selected
}

/**
 * The images the whole list still shows, stop by stop. `isHasty` ends the look
 * at the first stop that shows any.
 */
async function imagesShown(
  { ask, images }: Removal,
  list: List,
  isHasty = false
): Promise<Set<Image>> {
  const shown = new Set<Image>()
  for (let stop = 0; stop <= LIST_SWIPES; stop++) {
    // Without the swipe the rest of the list was not seen, so nothing is known
    // of the images that this look has not found:
    if (stop > 0 && (await ask(async d => await d.swipe(list.swipe))) == null)
      throw new CannotRemove('the list of pictures did not scroll')
    for (;;) {
      const rest = images.filter(image => !shown.has(image))
      if (rest.length === 0) return shown
      const text = list.patternOf(rest)
      const timeout = stop === 0 ? NEAR_MS * 2 : NEAR_MS
      const seen = await ask(async d => await d.copyTextFrom({ text, timeout }))
      if (seen == null) break
      const image = imageOf(list, rest, textOf(seen))
      if (image == null) throw new CannotRemove('a find named no image')
      shown.add(image)
    }
    if (isHasty && shown.size > 0) return shown
  }
  return shown
}

/** An iPhone: Photos, whose own confirmation counts what it deletes. */
async function removeOnIos(removal: Removal): Promise<Outcome> {
  const { ask, sleep } = removal
  const tap = async (text: string, timeout: number): Promise<boolean> =>
    (await ask(async d => await d.tapOn({ text, timeout }))) != null
  const read = async (text: string): Promise<string> =>
    textOf(await ask(async d => await d.copyTextFrom({ text, timeout: 3_000 })))
  const open = async (): Promise<void> => {
    for (let tries = 1; ; tries++) {
      await ask(
        async d => await d.launchApp({ appId: PHOTOS_APP, stopApp: true })
      )
      const front = await ask(async d => await d.foregroundApp())
      if (front === PHOTOS_APP) return
      if (tries === OPEN_TRIES) throw new CannotRemove('Photos did not open')
      // A system prompt the scenario's app raised, such as the camera's,
      // stands before it, and the alert monitor that would accept it is off:
      await ask(async d => await d.acceptAlert())
      await sleep(1_000)
    }
  }
  const startSelecting = async (): Promise<boolean> =>
    (await tap('^Select$', 4_000)) && (await read('^Cancel$')) !== ''

  // Photos turns with the phone, and a tap on a system prompt then misses:
  await ask(async d => await d.setOrientation({ orientation: 'PORTRAIT' }))
  await open()
  let isSelecting = await startSelecting()
  if (!isSelecting) {
    // Its first run on a phone: what is new, then a request to notify.
    await tap('^Continue$', 2_000)
    await tap('^Don.t Allow$', 3_000)
    isSelecting = await startSelecting()
  }
  // A library with no picture in it has no Select:
  let deleted = new Set<Image>()
  if (isSelecting) deleted = await selectImages(removal, IOS_LIST)
  if (deleted.size > 0) {
    const n = deleted.size
    const cancel = async (why: string): Promise<never> => {
      await tap('^Cancel$', 2_000)
      await ask(async d => await d.killApp({ appId: PHOTOS_APP }))
      throw new CannotRemove(why)
    }
    // "2 Photos Selected" on iOS 26, "Show Selected (2)" on iOS 27:
    const counted = await read(
      '^([0-9]+ Photos? Selected|Show Selected \\([0-9]+\\))$'
    )
    if (Number(/[0-9]+/.exec(counted)?.[0]) !== n)
      return await cancel('Photos counts other pictures as selected')
    if (!(await tap('^Delete$', 3_000)))
      return await cancel('Photos offers no Delete')
    const confirm = n === 1 ? 'Delete Photo' : `Delete ${n} Photos`
    if ((await read('^Delete ([0-9]+ )?Photos?$')) !== confirm)
      return await cancel('Photos asks to delete another count')
    if (!(await tap(`^${confirm}$`, 3_000)))
      return await cancel('Photos did not take the confirmation')
    // Photos stopped before it has deleted them keeps them all, so its
    // library must be back, without them, before it is opened again:
    await read('^Library$')
    const text = IOS_LIST.patternOf([...deleted])
    await ask(async d => await d.assertNotVisible({ text, timeout: 8_000 }))
  }
  await open()
  if ((await read('^Library$')) === '')
    throw new CannotRemove('Photos did not show its library')
  return { deleted, still: await imagesShown(removal, IOS_LIST) }
}

/** Android: the folder in Files, searched for the run's id. */
async function removeOnAndroid(removal: Removal): Promise<Outcome> {
  const { ask, images, runId, sleep } = removal
  const tap = async (
    selector: { text: string } | { id: string },
    timeout: number
  ): Promise<boolean> =>
    (await ask(async d => await d.tapOn({ ...selector, timeout }))) != null
  const read = async (
    selector: { text: string } | { id: string }
  ): Promise<string> =>
    textOf(
      await ask(
        async d => await d.copyTextFrom({ ...selector, timeout: 3_000 })
      )
    )
  // The list then holds this run's files only. Files is never stopped once a
  // deletion is confirmed, since that ends the deletion part of the way:
  const search = async (): Promise<void> => {
    const text = `e2e-${runId}-`
    const isSearched =
      (await ask(
        async d => await d.openLink({ link: FILES_LINK, appId: FILES_APP })
      )) != null &&
      (await tap({ text: '^Search$' }, 6_000)) &&
      (await ask(async d => await d.inputText({ text }))) != null &&
      (await ask(async d => await d.pressKey({ key: 'Enter' }))) != null
    if (!isSearched) throw new CannotRemove('Files did not search the folder')
  }
  const cancel = async (why: string): Promise<never> => {
    await tap({ text: '^Cancel$' }, 2_000)
    await ask(async d => await d.killApp({ appId: FILES_APP }))
    throw new CannotRemove(why)
  }
  const holdFirst = async (): Promise<Image | undefined> => {
    const text = ANDROID_LIST.patternOf(images)
    // A long press can do nothing at all, so a dead one is tried once more:
    for (let tries = 0; tries < 2; tries++) {
      const held = await ask(
        async d => await d.longPressOn({ text, timeout: 5_000 })
      )
      if (held == null) return undefined
      if ((await read({ text: '^[0-9]+ selected$' })) !== '1 selected') continue
      const image = imageOf(ANDROID_LIST, images, textOf(held))
      if (image != null) return image
      break
    }
    return await cancel('Files selected nothing, or other files too')
  }

  await ask(async d => await d.killApp({ appId: FILES_APP }))
  await search()
  const first = await holdFirst()
  let deleted = new Set<Image>()
  if (first != null) {
    deleted = await selectImages(removal, ANDROID_LIST, new Set([first]))
    const n = deleted.size
    if ((await read({ text: '^[0-9]+ selected$' })) !== `${n} selected`)
      return await cancel('Files counts other files as selected')
    if (!(await tap({ id: 'action_menu_delete' }, 3_000)))
      return await cancel('Files offers no Delete')
    const asked = await read({ id: 'android:id/message' })
    if (!(n === 1 ? asked.includes(first.file) : asked.startsWith(`${n} `)))
      return await cancel('Files asks to delete another count')
    if (!(await tap({ text: '^OK$' }, 3_000)))
      return await cancel('Files did not take the confirmation')
  }
  // Files goes on deleting after it answers, and a search does not renew its
  // list, so each look is a search of its own:
  for (let looks = 1; ; looks++) {
    await search()
    const isLast = deleted.size === 0 || looks === 4
    const still = await imagesShown(removal, ANDROID_LIST, !isLast)
    if (still.size === 0 || isLast) return { deleted, still }
    await sleep(1_500)
  }
}

// The library:

/** A scenario's phone, by its role. */
export interface ScenarioPhone {
  id: string
  platform: Platform
  /** The app the scenario runs, which the attach names. */
  appId: string
}

export interface PhotoLibraryDeps {
  runDir: string
  runId: string
  say: (line: string) => void
  phones: Record<string, ScenarioPhone>
  /**
   * Takes the phones over from the scenario (`MasonWatch.takeOver`): answers
   * the client the removal goes through, and when the scenario's calls in
   * flight have ended.
   */
  takeOver: () => { client: DevicesClient; idle: Promise<void> }
  sleep: (ms: number) => Promise<void>
  timers?: Timers
}

export interface PhotoLibrary extends PhotoLibraryMaker {
  /**
   * Takes the phones over, removes every image and leaves each phone on its
   * home screen, within TAKE_OVER_MS, CLEAN_MS and LEAVE_MS twice. It runs
   * once, whoever calls it, never rejects, and does nothing when no image was
   * added.
   */
  end: () => Promise<void>
  /** Whether `end` was called while there was an image to remove. */
  isEnding: () => boolean
  /**
   * What makes the run a harness error, as of now: each image that is, or may
   * be, still on a phone, by its name and why, and each phone that may still
   * show its pictures. Undefined when there is nothing.
   */
  fault: () => string | undefined
}

const NAME = /^[A-Za-z0-9]+$/

/** An error's name and message. */
const saidOf = (error: unknown): string => {
  const { name = 'an error', message = String(error) } = (error ??
    {}) as Partial<Error>
  return `${name}: ${message}`
}

/** An error's name and code, without its message, which may quote a picture's label. */
const kindOf = (error: unknown): string => {
  const { name = 'an error', code } = (error ?? {}) as Partial<
    Error & { code: unknown }
  >
  return typeof code === 'string' ? `${name} ${code}` : name
}

export function makePhotoLibrary(deps: PhotoLibraryDeps): PhotoLibrary {
  const { runDir, runId, phones, takeOver, sleep } = deps
  const timers: Timers = deps.timers ?? { setTimeout, clearTimeout }
  const base = randomDate()
  const images: Image[] = []
  /** The calls of `add` that have not ended. */
  const adding = new Set<Promise<void>>()
  /** The phones whose pictures may be on the screen. */
  const showing = new Set<string>()
  /** The scenario no longer has the phones, so no late answer counts. */
  let isTaken = false
  let ending: Promise<void> | undefined

  const say = (line: string): void => {
    deps.say(hide(`photo library: ${line}`))
  }

  const write = (): void => {
    const list = images.map(({ taken, ...record }) => record)
    writeFileSync(
      join(runDir, PHOTOS_JSON),
      `${JSON.stringify({ images: list }, null, 2)}\n`
    )
  }
  /** `write` once an image may be on a phone, when no full disk may stop the rest. */
  const record = (): void => {
    try {
      write()
    } catch (error) {
      say(`could not write ${PHOTOS_JSON}: ${saidOf(error)}`)
    }
  }

  /** The work's answer, or undefined after `ms`. The work itself then runs on. */
  const within = async <T>(
    ms: number,
    work: Promise<T>
  ): Promise<{ answer: T } | undefined> => {
    let timer: unknown
    const late = new Promise<undefined>(resolve => {
      timer = timers.setTimeout(() => {
        resolve(undefined)
      }, ms)
    })
    try {
      return await Promise.race([work.then(answer => ({ answer })), late])
    } finally {
      timers.clearTimeout(timer)
    }
  }

  const addNow: PhotoLibraryMaker['add'] = async (role, device, texts) => {
    const phone = phones[role]
    if (phone == null) throw new HarnessError(`Photo library: no role ${role}`)
    if (ending != null)
      throw new HarnessError('Photo library: the scenario has ended')
    const names = Object.keys(texts)
    for (const name of names) {
      const text = texts[name]
      if (!NAME.test(name) || images.some(image => image.name === name))
        throw new HarnessError(
          `Photo library: ${name} is taken, or is not letters and digits`
        )
      if (text != null && holdsSecret(text))
        throw new HarnessError(
          `Photo library: the text of ${name} holds a secret, and no secret goes on a shared phone`
        )
    }
    if (images.length + names.length > MAX_IMAGES)
      throw new HarnessError(
        `Photo library: a run has at most ${MAX_IMAGES} images, which is what its removal has time for`
      )
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-photos-'))
    try {
      const fresh = names.map((name, index): Image => {
        const taken = new Date(base)
        // Each has a minute of the one hour to itself:
        taken.setUTCMinutes(
          (base.getUTCMinutes() + images.length + index) % 60,
          randomInt(60)
        )
        return {
          name,
          role,
          file: `e2e-${runId}-${name}.png`,
          mark: markOf(taken, phone.platform),
          state: 'pending',
          taken
        }
      })
      for (const { name, file, taken } of fresh) {
        const text = texts[name]
        writeFileSync(
          join(dir, file),
          text == null ? renderPlain(taken) : renderQr(text, taken)
        )
      }
      images.push(...fresh)
      try {
        write()
      } catch (error) {
        // Nothing was sent, so none of them is on the phone:
        images.splice(images.length - fresh.length)
        throw error
      }
      try {
        await device.addMedia({
          files: fresh.map(({ file }) => join(dir, file))
        })
      } catch (error) {
        if (isCommandFailure(error) && !isTaken) {
          for (const image of fresh) image.refused = true
          record()
        }
        // The app was in front, so Mason's words quote no picture:
        throw new HarnessError(
          `Photo library: could not add ${names.join(', ')}: ${saidOf(error)}`
        )
      }
      // An answer that comes after the removal changes nothing it settled:
      for (const image of fresh)
        if (image.state === 'pending') image.state = 'added'
      record()
      say(`added ${names.join(', ')} to ${phone.id}`)
      return Object.fromEntries(
        fresh.map(({ name, mark }): [string, LibraryImage] => [
          name,
          { name, mark }
        ])
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  const add: PhotoLibraryMaker['add'] = async (...args) => {
    const work = addNow(...args)
    const ended = work.then(
      () => {},
      () => {}
    )
    adding.add(ended)
    try {
      return await work
    } finally {
      adding.delete(ended)
    }
  }

  /** Settles each image: `left` unless the outcome shows that it is gone. */
  const settle = (own: Image[], outcome?: Outcome): void => {
    for (const image of own) {
      const isStill = outcome == null || outcome.still.has(image)
      const wasDeleted = outcome?.deleted.has(image) === true
      if (!isStill && (wasDeleted || image.refused === true))
        image.state = 'removed'
      else {
        image.state = 'left'
        image.why = isStill ? 'not deleted' : 'not found'
      }
    }
    record()
  }

  /**
   * Attaches a phone for the removal. The client underneath sends nothing
   * again, and its connection may have closed since the scenario's last call,
   * so an attach that does not get through (`mayAttachAgain`) is sent again. An
   * attach is safe twice.
   */
  const attach = async (
    client: DevicesClient,
    { id, platform, appId }: ScenarioPhone,
    /** Throws once there is no time for another try. */
    mayGoOn: () => void
  ): Promise<EdgeDevice> => {
    for (let tries = 1; ; tries++) {
      mayGoOn()
      try {
        const handle = await client.attachDevice({
          device: id,
          platform,
          appId,
          noAppInstall: true,
          ...client.attachOptionsOf(id, platform, { noCaptures: true }),
          // Mason's alert monitor accepts Photos' confirmation by itself,
          // before its count can be read:
          alertMonitor: false
        })
        return client.edgeDevice(handle)
      } catch (error) {
        if (tries === ATTACH_TRIES || !mayAttachAgain(error)) throw error
      }
      await sleep(1_000)
    }
  }

  /**
   * Presses Home, so that the phone's next holder, whose attach may capture
   * again, finds no picture on the screen. A session that does not do it is
   * replaced once.
   */
  const leave = async (
    client: DevicesClient,
    phone: ScenarioPhone,
    device: EdgeDevice | undefined
  ): Promise<void> => {
    const tries: Array<() => Promise<unknown>> = [
      async () => {
        let isLate = false
        const work = async (): Promise<void> => {
          await client.detach(phone.id).catch(() => undefined)
          const fresh = await attach(client, phone, () => {
            if (isLate) throw new CannotRemove('out of time')
          })
          if (!isLate) await fresh.pressKey({ key: 'Home' })
        }
        const done = await within(LEAVE_MS, work())
        isLate = true
        return done
      }
    ]
    if (device != null)
      tries.unshift(
        async () => await within(LEAVE_MS, device.pressKey({ key: 'Home' }))
      )
    for (const press of tries)
      try {
        if ((await press()) != null) {
          showing.delete(phone.id)
          return
        }
        say(`${phone.id}: no answer to Home`)
      } catch (error) {
        say(`${phone.id}: Home failed: ${kindOf(error)}`)
      }
  }

  /** Removes one phone's images and settles each of them. Never rejects. */
  const clean = async (
    client: DevicesClient,
    phone: ScenarioPhone,
    own: Image[]
  ): Promise<void> => {
    let isOver = false
    const mayGoOn = (): void => {
      if (isOver) throw new CannotRemove('out of time')
    }
    let device: EdgeDevice | undefined
    const work = async (): Promise<Outcome> => {
      const attached = await attach(client, phone, mayGoOn)
      device = attached
      const removal: Removal = {
        // Sends nothing past the deadline; any error but a failed command
        // ends it:
        ask: async call => {
          mayGoOn()
          try {
            return await call(attached)
          } catch (error) {
            if (isCommandFailure(error)) return undefined
            throw new CannotRemove(
              `the phone does not answer: ${kindOf(error)}`
            )
          }
        },
        images: own,
        runId,
        sleep
      }
      // The scenario's app may still have the picker open over it:
      await removal.ask(async d => await d.killApp({ appId: phone.appId }))
      return phone.platform === 'ios'
        ? await removeOnIos(removal)
        : await removeOnAndroid(removal)
    }
    showing.add(phone.id)
    let outcome: Outcome | undefined
    try {
      outcome = (await within(CLEAN_MS, work()))?.answer
      if (outcome == null)
        say(`${phone.id}: not done within ${CLEAN_MS / 1000} s`)
    } catch (error) {
      say(
        `${phone.id}: ${
          error instanceof CannotRemove ? error.message : saidOf(error)
        }`
      )
    }
    isOver = true
    settle(own, outcome)
    await leave(client, phone, device)
  }

  const run = async (): Promise<void> => {
    say(`removing ${images.length} image(s)`)
    const { client, idle } = takeOver()
    // An `add` that Mason has answered may still have to note the answer:
    if ((await within(TAKE_OVER_MS, Promise.all([idle, ...adding]))) == null)
      say(
        `a call of the scenario's still runs after ${
          TAKE_OVER_MS / 1000
        } s; the removal ends its session`
      )
    isTaken = true
    await Promise.all(
      Object.entries(phones).map(async ([role, phone]) => {
        const own = images.filter(image => image.role === role)
        if (own.length > 0) await clean(client, phone, own)
      })
    )
  }

  /** The images that are, or may be, still on a phone, and why. */
  const left = (): string[] =>
    images
      .filter(({ state }) => state !== 'removed')
      .map(({ name, why = 'not deleted' }) => `${name} (${why})`)

  mkdirSync(runDir, { recursive: true })
  return {
    add,
    end: async () => {
      if (images.length === 0) ending ??= Promise.resolve()
      ending ??= run()
        .catch((error: unknown) => {
          say(`the removal broke: ${saidOf(error)}`)
        })
        .then(() => {
          const open = images.filter(
            ({ state }) => state === 'pending' || state === 'added'
          )
          if (open.length > 0) settle(open)
          const remain = left()
          say(
            `${images.length - remain.length} of ${
              images.length
            } image(s) removed${
              remain.length === 0 ? '' : `; left: ${remain.join(', ')}`
            }`
          )
        })
      await ending
    },
    isEnding: () => ending != null && images.length > 0,
    fault: () => {
      const remain = left()
      const parts = [
        ...(remain.length === 0
          ? []
          : [`left in the phone's photo library: ${remain.join(', ')}`]),
        ...[...showing].map(id => `${id} may still show its pictures`)
      ]
      return parts.length === 0 ? undefined : parts.join('; ')
    }
  }
}
