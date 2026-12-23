import type { EdgeE2eContext } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  isCommandFailure
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import {
  type Bounds,
  elementsIn,
  middle,
  type ReadElement,
  readScreen,
  type ReadTiming,
  screenOf
} from './readHierarchy'
import { escapePattern, PATTERN_CHARS, tapCenter, tapFirm } from './tap'
import { type NamedWallet, walletRowId } from './walletList'

/**
 * An id or a text as Mason must be given it to be sure to find it as it is. By
 * Mason's source, an Android phone does not find "My Polygon (Split from My
 * Ether)" by itself, which it takes for a pattern, where an iPhone compares an
 * id as plain text first. A value with none of `PATTERN_CHARS` stays as it is,
 * dots and all, which every row's id has: that keeps Mason's faster lookup.
 */
export const literal = (value: string): string =>
  PATTERN_CHARS.test(value) ? escapePattern(value) : value

/** A wallet's row by its name, whatever is in it, and not the row's buttons. */
export function namedRow(name: string, currencyCode: string): { id: string } {
  const id = walletRowId(name, currencyCode)
  const safe = literal(id)
  return { id: safe === id ? id : `${safe}$` }
}

/**
 * The id to press for a row that a read has just listed. A pattern costs an iPhone
 * up to 14 s, so an id that needs one is cut before its first such character
 * when no other row's id holds what is left: Mason takes the first element
 * whose id holds a plain value, when none is equal to it.
 */
function rowToPress(elements: ReadElement[], wallet: NamedWallet): string {
  const id = walletRowId(wallet.name, wallet.code)
  if (!PATTERN_CHARS.test(id)) return id
  const plain = id.slice(0, id.search(PATTERN_CHARS))
  const alone =
    plain.length > ROW_PREFIX.length &&
    elements.every(
      ({ id: other = '' }) => !other.includes(plain) || other.startsWith(id)
    )
  return alone ? plain : namedRow(wallet.name, wallet.code).id
}

/** How often the wallet list is read and scrolled for a row, before each press. */
const ROW_LOOKS = 12
/** The share of the screen above which the header may cover a row. */
const HEADER_SHARE = 0.15
/** How many long presses may open no menu before that is a failure. */
const ROW_PRESSES = 3
/** An option every wallet's menu has. */
const MENU_ID = 'walletListMenu.walletSettings'
/** What lies over the foot of the wallet list. */
const FOOTER_ID = 'WalletListScene-SearchFooter'
const CARD_PREFIX = 'notif'
const ROW_PREFIX = 'walletListRow.'
/** How far from each end of the clear part a stroke that scrolls it stays. */
const STROKE_MARGIN = 0.2
/** How long that stroke takes: slow, so that the list does not run on. */
const STROKE_MS = 800

/** The most strokes made after one read, however far off the row is. */
const MAX_STROKES = 20

/** Where on the screen, from its top, a nudge of the list starts and ends. */
const NUDGE_SHARES = [0.48, 0.43]

/** Where a wallet's row is, in one read of the wallet list. */
type RowPlace = 'clear' | 'above' | 'below' | 'absent'

/**
 * The part of the wallet list a press or a stroke reaches: under the header,
 * and over the search, the tabs and the notification cards on the foot.
 */
function clearBand(
  elements: ReadElement[],
  height: number
): { top: number; foot: number } {
  const covers = elements
    .filter(({ id = '' }) => id === FOOTER_ID || id.startsWith(CARD_PREFIX))
    .flatMap(({ bounds }) => (bounds == null ? [] : [bounds.y]))
  return { top: height * HEADER_SHARE, foot: Math.min(height, ...covers) }
}

/**
 * Strokes the wallet list towards an end, by most of its clear part and never
 * more, so that a row of the read before stays on the screen. `away` is how far
 * the list must go; one stroke is made when that is not known.
 *
 * Not `scroll`, whose stroke starts low enough on an Android phone to land on
 * a notification card, which does not scroll.
 */
async function strokeList(
  device: EdgeDevice,
  size: { width: number; height: number },
  elements: ReadElement[],
  direction: 'DOWN' | 'UP',
  away: number = 0
): Promise<void> {
  const { top, foot } = clearBand(elements, size.height)
  const x = Math.round(size.width / 2)
  const low = Math.round(foot - (foot - top) * STROKE_MARGIN)
  const high = Math.round(top + (foot - top) * STROKE_MARGIN)
  const strokes = Math.ceil(away / Math.max(1, low - high))
  for (let i = 0; i < Math.min(MAX_STROKES, Math.max(1, strokes)); ++i) {
    await device.swipe({
      startX: x,
      startY: direction === 'DOWN' ? low : high,
      endX: x,
      endY: direction === 'DOWN' ? high : low,
      duration: STROKE_MS
    })
  }
}

/**
 * Scrolls the wallet list until nothing covers an element of it, and answers
 * the read that shows so, or undefined when a wallet's menu is open, which
 * covers the list.
 */
async function scrollClear(
  device: EdgeDevice,
  what: string,
  find: (elements: ReadElement[]) => ReadElement | undefined
): Promise<ReadElement[] | undefined> {
  const size = await screenOf(device)
  let direction: 'DOWN' | 'UP' = 'DOWN'
  let before = ''
  for (let look = 0; look < ROW_LOOKS; ++look) {
    const elements = elementsIn(await device.hierarchy())
    if (menuIn(elements)) return undefined
    const { top, foot } = clearBand(elements, size.height)
    const row = find(elements)?.bounds
    let place: RowPlace = 'clear'
    if (row == null) place = 'absent'
    else if (row.y < top) place = 'above'
    else if (row.y + row.height > foot) place = 'below'
    if (place === 'clear') return elements
    // Android lists only the rows on the screen. A list that no longer moves
    // is at its end, so the row is the other way:
    const now = rowsSeen(elements)
    if (place === 'above') direction = 'UP'
    else if (place === 'below') direction = 'DOWN'
    else if (now === before) direction = direction === 'UP' ? 'DOWN' : 'UP'
    before = now
    // An iPhone lists the rows off the screen too, and a read of them takes it
    // seconds, so a row far away gets its strokes in one go:
    let away = 0
    if (row != null) {
      away = place === 'above' ? top - row.y : row.y + row.height - foot
    }
    await strokeList(device, size, elements, direction, away)
  }
  throw new CheckpointFailure(`The wallet list never showed ${what}`)
}

/** Moves the wallet list a little, up and back, so one of them moves it at an end. */
async function nudgeList(device: EdgeDevice): Promise<void> {
  const { width, height } = await screenOf(device)
  const x = Math.round(width / 2)
  const [low, high] = NUDGE_SHARES.map(share => Math.round(height * share))
  for (const [startY, endY] of [
    [low, high],
    [high, low]
  ]) {
    await device.swipe({
      startX: x,
      startY,
      endX: x,
      endY,
      duration: STROKE_MS / 2
    })
  }
}

/** Whether a device's check passed. Any error but the check's own is thrown. */
async function checkPassed(check: Promise<unknown>): Promise<boolean> {
  try {
    await check
    return true
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    return false
  }
}

/** Whether a wallet's menu that is open goes by itself. */
const menuGone = async (
  device: EdgeDevice,
  timing: ReadTiming
): Promise<boolean> =>
  (await readScreen(
    device,
    screen => (menuIn(elementsIn(screen)) ? undefined : true),
    { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  )) === true

/**
 * Opens the menu of a wallet on the wallet list, with a long press on its
 * row, which it first scrolls clear of what covers the list's ends. Now
 * and then an Android phone's rows take no press at all after a scroll, however
 * often it is made, until the list moves again. So a press that opened no menu
 * is logged, and made again once the list was nudged.
 *
 * A menu that is open before the first press is another wallet's, or this
 * one's from before, on its way out. It is waited for until it has gone, since
 * the caller's next choice would act on it.
 */
export async function openWalletMenu(
  ctx: EdgeE2eContext,
  name: string,
  currencyCode: string,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const device = ctx.device(role)
  const id = walletRowId(name, currencyCode)
  let waited = false
  for (let missed = 0; missed < ROW_PRESSES; ) {
    const clear = await scrollClear(device, `the row ${id}`, elements =>
      elements.find(element => element.id === id)
    )
    if (clear == null) {
      // The menu that was only slow to open after the last press:
      if (missed > 0) return
      if (waited || !(await menuGone(device, timing))) {
        throw new CheckpointFailure(
          `A wallet's menu stayed open before the one of ${id} was asked for`
        )
      }
      waited = true
      continue
    }
    // By selector: Mason makes a plain tap of a long press at a point.
    await device.longPressOn({
      id: rowToPress(clear, { name, code: currencyCode }),
      timeout: ELEMENT_TIMEOUT_MS
    })
    // One find, since an iPhone takes seconds to read a whole list:
    const opened = await checkPassed(
      device.assertVisible({ id: MENU_ID, timeout: ELEMENT_TIMEOUT_MS })
    )
    if (opened) return
    ctx.log(`${id}: long press ${++missed} opened no menu`)
    if (missed < ROW_PRESSES) await nudgeList(device)
  }
  throw new CheckpointFailure(
    `The menu of ${id} did not open after ${ROW_PRESSES} long presses`
  )
}

/** What a row's swipe buttons add to its id. */
const ROW_BUTTON = /\.(?:send|request)(?:\.menu)?$/

/** The wallet rows of one read, without the buttons in them. */
const listRows = (elements: ReadElement[]): ReadElement[] =>
  elements.filter(
    ({ id = '' }) => id.startsWith(ROW_PREFIX) && !ROW_BUTTON.test(id)
  )

/** Those rows and where they are, to tell whether the list has moved. */
const rowsSeen = (elements: ReadElement[]): string =>
  listRows(elements)
    .map(({ id, bounds }) => `${id} ${bounds?.y}`)
    .join('\n')

/** Takes an option of the open wallet menu, such as `getSeed`. */
export async function chooseInMenu(
  ctx: EdgeE2eContext,
  value: string,
  role?: string
): Promise<void> {
  await tapFirm(ctx.device(role), { id: `walletListMenu.${value}` })
}

/**
 * Answers the app's password question. After a refusal the field still holds
 * the refused password, so the next answer passes `again`, which empties it
 * first. A first answer must not: clearing an empty field takes its focus.
 */
export async function answerPassword(
  ctx: EdgeE2eContext,
  password: string,
  opts: { again?: boolean } = {},
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: 'textInputModal.textInput' })
  if (opts.again === true) {
    await tapFirm(device, { id: 'textInputModal.clearIcon' })
  }
  await device.inputText({ text: password })
  await device.pressKey({ key: 'Enter' })
}

/** Whether one read shows a wallet's menu. */
const menuIn = (elements: ReadElement[]): boolean =>
  elements.some(({ id }) => id === MENU_ID)

const CLOSE_BUTTON = 'modal-close-button'
/** What the password question says after a refusal, until something is typed. */
const REFUSED_PASSWORD = 'Invalid Password'

const samePlace = (a: Bounds, b: Bounds): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

/**
 * The close button on the line of a modal's title. The wallet menu stays
 * open behind the modal, with a close button of its own and perhaps a row
 * with the title's words, so the button is the one whose middle is nearest
 * to the middle of such a text: a modal's own two are level.
 */
function closeButtonOf(
  elements: ReadElement[],
  title: string
): { bounds: Bounds } | undefined {
  const boundsWhere = (passes: (element: ReadElement) => boolean): Bounds[] =>
    elements
      .filter(passes)
      .flatMap(({ bounds }) => (bounds == null ? [] : [bounds]))
  const titles = boundsWhere(({ text }) => text === title)
  let nearest: { bounds: Bounds; away: number } | undefined
  for (const bounds of boundsWhere(({ id }) => id === CLOSE_BUTTON)) {
    for (const at of titles) {
      const away = Math.abs(middle(bounds) - middle(at))
      if (nearest == null || away < nearest.away) nearest = { bounds, away }
    }
  }
  return nearest
}

/**
 * Reads a secret off the modal with the title, and closes it and the menu
 * behind it. Answers the text for which `holds` is true, which is also given
 * every text of the screen, or undefined, with no tap, when no text passed
 * `holds`. A password that was refused is a failure of its own, and so is a
 * secret that came and that the rig could not close: one never in the same
 * place in two reads, or with no close button beside the title.
 *
 * After a failure the secret may still be on the screen. After undefined one
 * that `holds` did not accept may be, with its modal open. So the caller must
 * run no further step after either.
 *
 * Mason keeps a screenshot of a step that fails, so one step alone runs
 * while the secret shows, the tap that closes the modal. Compare what this
 * answers only once it has returned, and never quote it.
 */
export async function readSecretModal(
  ctx: EdgeE2eContext,
  title: string,
  holds: (text: string, texts: string[]) => boolean,
  role?: string,
  timing: ReadTiming = {}
): Promise<string | undefined> {
  const device = ctx.device(role)
  const limits = { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  let last: Bounds | undefined
  let refused = false
  let came = false
  const shown = await readScreen(
    device,
    screen => {
      const elements = elementsIn(screen)
      const texts = elements.flatMap(({ text }) => (text == null ? [] : [text]))
      refused = texts.some(text => text.includes(REFUSED_PASSWORD))
      const secret = elements.find(
        ({ text, bounds }) =>
          text != null && bounds != null && holds(text, texts)
      )
      came ||= secret != null
      const before = last
      last = secret?.bounds
      // Twice in one place, so the modal has stopped sliding:
      if (secret?.bounds == null || before == null) return undefined
      if (!samePlace(before, secret.bounds)) return undefined
      const close = closeButtonOf(elements, title)
      return close == null ? undefined : { text: secret.text, close }
    },
    limits
  )
  if (shown == null) {
    if (refused) {
      throw new CheckpointFailure(
        `The app says "${REFUSED_PASSWORD}" where the "${title}" modal was due: the phone typed it wrong or the app refused the right one, which cannot be told apart here`
      )
    }
    if (!came) return undefined
    throw new CheckpointFailure(
      `The "${title}" modal showed its text, but never held still with a close button beside its title, so it was not closed`
    )
  }
  await tapCenter(device, shown.close)
  const gone = await readScreen(
    device,
    screen =>
      elementsIn(screen).some(({ id }) => id === CLOSE_BUTTON)
        ? undefined
        : true,
    limits
  )
  if (gone == null) {
    throw new CheckpointFailure(`The "${title}" modal did not close`)
  }
  return shown.text
}
