import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  type ElementSelector,
  type HierarchyNode
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import {
  type Bounds,
  elementsIn,
  type ReadElement,
  type ReadTiming,
  readUntil,
  tapElement
} from './readHierarchy'
import { tapFirm } from './tap'
import { walletRowId } from './walletList'

const REGEX_CHARS = /[\\^$*+?()[\]{}|]/

/**
 * An id or a text as Mason must be given it to be sure to find it as it is.
 * Mason takes a value with a character of a regular expression for one, and
 * as one "My Polygon (Split from My Ether)" does not match itself. Any other
 * value stays as it is, which keeps Mason's faster lookup.
 */
export function literal(value: string): string {
  return REGEX_CHARS.test(value)
    ? value.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
    : value
}

/** A wallet's row by its name, whatever is in it, and not the row's buttons. */
export function namedRow(name: string, currencyCode: string): ElementSelector {
  const id = walletRowId(name, currencyCode)
  const safe = literal(id)
  return { id: safe === id ? id : `${safe}$` }
}

/** How often the wallet list is read and scrolled for a row. */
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
/** How far from each end of the clear part a stroke that scrolls it stays. */
const STROKE_MARGIN = 0.2
/** How long that stroke takes: slow, so that the list does not run on. */
const STROKE_MS = 800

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
 * Opens the menu of a wallet on the wallet list, with a long press on its
 * row, which it first scrolls clear of what covers the list's ends. Now
 * and then a long press does nothing at all on an Android phone, on a list at
 * rest too, so one that opened no menu is logged and made again.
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
  let missed = 0
  const size = await device.screenSize()
  let direction: 'DOWN' | 'UP' = 'DOWN'
  let before = ''
  for (let look = 0; look < ROW_LOOKS; ++look) {
    const tree: HierarchyNode = await device.hierarchy()
    const elements = elementsIn(tree)
    // A menu that was only slow to open covers the row:
    if (elements.some(({ id }) => id === MENU_ID)) return
    const { width = 0, height = 0 } = size ?? tree.bounds ?? {}
    const { top, foot } = clearBand(elements, height)
    const row = elements.find(element => element.id === id)?.bounds
    let place: RowPlace = 'clear'
    if (row == null) place = 'absent'
    else if (row.y < top) place = 'above'
    else if (row.y + row.height > foot) place = 'below'
    if (place === 'clear') {
      await device.longPressOn({
        ...namedRow(name, currencyCode),
        timeout: ELEMENT_TIMEOUT_MS
      })
      const menu = await readUntil(
        device,
        shown => elementsIn(shown).find(({ id }) => id === MENU_ID),
        { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
      )
      if (menu != null) return
      ctx.log(`${id}: long press ${++missed} opened no menu`)
      if (missed < ROW_PRESSES) continue
      throw new CheckpointFailure(
        `The menu of ${id} did not open after ${missed} long presses`
      )
    }
    // Android lists only the rows on the screen. A list that no longer moves
    // is at its end, so the row is the other way:
    const now = rowsSeen(elements)
    if (place === 'above') direction = 'UP'
    else if (place === 'below') direction = 'DOWN'
    else if (now === before) direction = direction === 'UP' ? 'DOWN' : 'UP'
    before = now
    // Not `scroll`, whose stroke starts low enough on an Android phone to land
    // on a notification card, which does not scroll:
    const x = Math.round(width / 2)
    const low = Math.round(foot - (foot - top) * STROKE_MARGIN)
    const high = Math.round(top + (foot - top) * STROKE_MARGIN)
    // An iPhone lists the rows off the screen too, and a read of them takes it
    // seconds, so a row far away gets its strokes in one go:
    let away = 0
    if (row != null) {
      away = place === 'above' ? top - row.y : row.y + row.height - foot
    }
    const strokes = Math.max(1, Math.floor(away / (low - high)))
    for (let i = 0; i < strokes; ++i) {
      await device.swipe({
        startX: x,
        startY: direction === 'DOWN' ? low : high,
        endX: x,
        endY: direction === 'DOWN' ? high : low,
        duration: STROKE_MS
      })
    }
  }
  throw new CheckpointFailure(`The wallet list never showed the row ${id}`)
}

/** The wallet rows of one read and where they are. */
const rowsSeen = (elements: ReadElement[]): string =>
  elements
    .filter(({ id }) => id?.startsWith('walletListRow.') === true)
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

const CLOSE_BUTTON = 'modal-close-button'

const middle = (bounds: Bounds): number => bounds.y + bounds.height / 2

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
 * every text of the screen, or undefined when none came.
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
  const shown = await readUntil(
    device,
    screen => {
      const elements = elementsIn(screen)
      const texts = elements.flatMap(({ text }) => (text == null ? [] : [text]))
      const secret = elements.find(
        ({ text, bounds }) =>
          text != null && bounds != null && holds(text, texts)
      )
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
  if (shown == null) return undefined
  await tapElement(device, shown.close)
  const gone = await readUntil(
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
