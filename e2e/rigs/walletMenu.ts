import type { EdgeE2eContext } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  type ElementSelector,
  findInHierarchy,
  type HierarchyNode,
  hierarchyTexts,
  isCommandFailure
} from '../core/device'
import { CheckpointFailure, HarnessError } from '../core/result'
import {
  type Bounds,
  elementsIn,
  type ReadElement,
  readScreen,
  type ReadTiming
} from './readHierarchy'
import { tapCenter, tapFirm } from './tap'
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

/**
 * The button with this label and no more, on a screen that shows it. For a
 * plain text, Mason takes a button with just that label first on an iPhone,
 * where a pattern costs a read of the whole screen, and any text that holds it
 * on Android.
 */
export function buttonNamed(
  ctx: EdgeE2eContext,
  label: string,
  role?: string
): ElementSelector {
  return { text: ctx.platform(role) === 'ios' ? label : `^${label}$` }
}

/** A wallet's row by its name, whatever is in it, and not the row's buttons. */
export function namedRow(name: string, currencyCode: string): ElementSelector {
  const id = walletRowId(name, currencyCode)
  const safe = literal(id)
  return { id: safe === id ? id : `${safe}$` }
}

/** A wallet as its row names it. */
export interface WalletName {
  name: string
  code: string
}

/**
 * The id to press for a row that a read has just listed. A pattern costs an iPhone
 * up to 14 s, so an id that needs one is cut before its first such character
 * when no other row's id holds what is left: Mason takes the first element
 * whose id holds a plain value, when none is equal to it.
 */
function rowToPress(elements: ReadElement[], wallet: WalletName): string {
  const id = walletRowId(wallet.name, wallet.code)
  if (!REGEX_CHARS.test(id)) return id
  const plain = id.slice(0, id.search(REGEX_CHARS))
  const alone =
    plain.length > ROW_PREFIX.length &&
    elements.every(
      ({ id: other = '' }) => !other.includes(plain) || other.startsWith(id)
    )
  return alone ? plain : namedRow(wallet.name, wallet.code).id ?? id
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
/** The button under the last wallet, once there are archived ones. */
const RESTORE_WALLETS = 'Restore Wallets'
/** How far from each end of the clear part a stroke that scrolls it stays. */
const STROKE_MARGIN = 0.2
/** How long that stroke takes: slow, so that the list does not run on. */
const STROKE_MS = 800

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
 * Scrolls the wallet list until nothing covers an element of it, and answers
 * the read that shows so, or undefined when a wallet's menu is open, which
 * covers the list.
 */
async function scrollClear(
  device: EdgeDevice,
  what: string,
  find: (elements: ReadElement[]) => ReadElement | undefined
): Promise<ReadElement[] | undefined> {
  const size = await device.screenSize()
  let direction: 'DOWN' | 'UP' = 'DOWN'
  let before = ''
  for (let look = 0; look < ROW_LOOKS; ++look) {
    const tree: HierarchyNode = await device.hierarchy()
    const elements = elementsIn(tree)
    if (menuIn(elements)) return undefined
    const { width = 0, height = 0 } = size ?? tree.bounds ?? {}
    const { top, foot } = clearBand(elements, height)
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
    const strokes = Math.max(1, Math.ceil(away / (low - high)))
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
  throw new CheckpointFailure(`The wallet list never showed ${what}`)
}

/** Moves the wallet list a little, up and back, so one of them moves it at an end. */
async function nudgeList(device: EdgeDevice): Promise<void> {
  const { width = 0, height = 0 } = (await device.screenSize()) ?? {}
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
async function holds(check: Promise<unknown>): Promise<boolean> {
  try {
    await check
    return true
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    return false
  }
}

/**
 * Opens the menu of a wallet on the wallet list, with a long press on its
 * row, which it first scrolls clear of what covers the list's ends. Now
 * and then an Android phone's rows take no press at all after a scroll, however
 * often it is made, until the list moves again. So a press that opened no menu
 * is logged, and made again once the list was nudged.
 */
export async function openWalletMenu(
  ctx: EdgeE2eContext,
  name: string,
  currencyCode: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const id = walletRowId(name, currencyCode)
  for (let missed = 0; missed < ROW_PRESSES; ) {
    const clear = await scrollClear(device, `the row ${id}`, elements =>
      elements.find(element => element.id === id)
    )
    // The menu that was only slow to open after the last press:
    if (clear == null) return
    // By selector: Mason makes a plain tap of a long press at a point.
    await device.longPressOn({
      id: rowToPress(clear, { name, code: currencyCode }),
      timeout: ELEMENT_TIMEOUT_MS
    })
    // One find, since an iPhone takes seconds to read a whole list:
    const opened = await holds(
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

/** Taps the button at the foot of the wallet list that opens the archived wallets. */
export async function openRestoreWallets(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await scrollClear(device, `"${RESTORE_WALLETS}"`, elements =>
    elements.find(({ text }) => text === RESTORE_WALLETS)
  )
  await tapFirm(device, { text: RESTORE_WALLETS })
}

/** The wallet rows of one read and where they are. */
const rowsSeen = (elements: ReadElement[]): string =>
  elements
    .filter(({ id }) => id?.startsWith(ROW_PREFIX) === true)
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

/** The wallets whose rows the list must have, and must not. */
export interface ListedRows {
  listed?: WalletName[]
  notListed?: WalletName[]
}

/** Whether one read shows a wallet's menu. */
const menuIn = (elements: ReadElement[]): boolean =>
  elements.some(({ id }) => id === MENU_ID)

/**
 * Waits until one read has no wallet menu, every row of `listed` and none of
 * `notListed`. A menu closes by itself once what was chosen in it is done, and
 * the next `openWalletMenu` could take a closing one for its own. A
 * checkpoint finds each row by itself, which takes an iPhone up to 15 s for a
 * row that is gone or whose name has parentheses.
 */
export async function waitForRows(
  ctx: EdgeE2eContext,
  rows: ListedRows,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const idsOf = (wallets: WalletName[] = []): string[] =>
    wallets.map(({ name, code }) => walletRowId(name, code))
  const listed = idsOf(rows.listed)
  const notListed = idsOf(rows.notListed)
  let wrong: string[] = []
  const passed = await readScreen(
    ctx.device(role),
    screen => {
      const elements = elementsIn(screen)
      const ids = new Set(elements.map(({ id }) => id))
      wrong = [
        ...(menuIn(elements) ? ['a menu over it'] : []),
        ...listed.filter(id => !ids.has(id)).map(id => `no ${id}`),
        ...notListed.filter(id => ids.has(id)).map(id => `still ${id}`)
      ]
      return wrong.length === 0 ? true : undefined
    },
    { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (passed == null) {
    throw new CheckpointFailure(`The wallet list has ${wrong.join(', ')}`)
  }
}

/** Gives a wallet another name in its Wallet Settings, until its row has it. */
export async function renameWallet(
  ctx: EdgeE2eContext,
  wallet: WalletName,
  newName: string,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const device = ctx.device(role)
  await openWalletMenu(ctx, wallet.name, wallet.code, role)
  await chooseInMenu(ctx, 'walletSettings', role)
  const field = 'walletSettingsNameInput.textInput'
  await tapFirm(device, { id: field })
  await tapFirm(device, { id: 'walletSettingsNameInput.clearIcon' })
  await device.inputText({ text: newName })
  // An iPhone can drop typed characters, which is not the app's failure:
  const typed = await readScreen(
    device,
    screen =>
      findInHierarchy(screen, { id: field })?.text === newName
        ? true
        : undefined,
    { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (typed == null) {
    throw new HarnessError(
      `The wallet's name field does not hold "${newName}", which was typed`
    )
  }
  // The keyboard can cover the button:
  await device.pressKey({ key: 'Enter' })
  await tapFirm(device, { id: 'walletSettingsDoneButton' })
  const renamed = { name: newName, code: wallet.code }
  await waitForRows(
    ctx,
    { listed: [renamed], notListed: [wallet] },
    role,
    timing
  )
}

/** What a paused wallet's row says. */
const PAUSED_LABEL = 'Wallet Paused'

/**
 * Waits until no wallet's menu is open and a wallet's own row says that it is
 * paused, or no longer says so. An iPhone joins the row's texts into one.
 */
export async function waitForPaused(
  ctx: EdgeE2eContext,
  wallet: WalletName,
  paused: boolean,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const id = walletRowId(wallet.name, wallet.code)
  const passed = await readScreen(
    ctx.device(role),
    screen => {
      const row = findInHierarchy(screen, { id })
      if (row == null || menuIn(elementsIn(screen))) return undefined
      const says = hierarchyTexts(row).some(text => text.includes(PAUSED_LABEL))
      return says === paused ? true : undefined
    },
    { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (passed == null) {
    throw new CheckpointFailure(
      `The row ${id} ${paused ? 'never said' : 'still says'} "${PAUSED_LABEL}"`
    )
  }
}

/** Pauses a wallet, or starts it again, and waits until its row says so. */
export async function togglePause(
  ctx: EdgeE2eContext,
  wallet: WalletName,
  paused: boolean,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  await openWalletMenu(ctx, wallet.name, wallet.code, role)
  await chooseInMenu(ctx, 'togglePause', role)
  await waitForPaused(ctx, wallet, paused, role, timing)
}

/** What the archive modal asks, up to the wallet's name and a question mark. */
const ARCHIVE_QUESTION = 'Are you sure you want to archive '

/**
 * Archives a wallet, once the modal has asked about that wallet and no other,
 * and waits until its row is gone and the list is as `rows` says.
 */
export async function archiveWallet(
  ctx: EdgeE2eContext,
  wallet: WalletName,
  rows: ListedRows = {},
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const device = ctx.device(role)
  await openWalletMenu(ctx, wallet.name, wallet.code, role)
  await chooseInMenu(ctx, 'delete', role)
  const question = await readScreen(
    device,
    screen =>
      hierarchyTexts(screen).find(text => text.startsWith(ARCHIVE_QUESTION)),
    { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (question?.trim() !== `${ARCHIVE_QUESTION}${wallet.name}?`) {
    throw new CheckpointFailure(
      question == null
        ? `The app did not ask whether to archive ${wallet.name}`
        : `The app asked "${question}", not about ${wallet.name}`
    )
  }
  // The menu behind has an "Archive Wallet" of its own:
  await tapFirm(device, buttonNamed(ctx, 'Archive', role))
  const { listed, notListed = [] } = rows
  await waitForRows(
    ctx,
    { listed, notListed: [wallet, ...notListed] },
    role,
    timing
  )
}

const LIST_SEARCH = `${FOOTER_ID}.textInput`
const LIST_CLEAR = `${FOOTER_ID}.clearIcon`

/**
 * Searches the wallet list for each wallet, and fails for the first one whose
 * row the filtered list does not show. As in `selectAssets`, a
 * search is one read, and the bounds it gave place the tap that clears it.
 *
 * It waits for the list first: on an iPhone, what was typed while the scene
 * was still coming in after 76 wallets were created never reached the field.
 */
export async function findOnWalletList(
  ctx: EdgeE2eContext,
  wallets: Array<{ search: string; name: string; code: string }>,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const device = ctx.device(role)
  const arrived = await readScreen(
    device,
    screen => {
      const elements = elementsIn(screen)
      const field = elements.some(({ id }) => id === LIST_SEARCH)
      return field && rowsSeen(elements) !== '' ? true : undefined
    },
    { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (arrived == null) {
    throw new CheckpointFailure('The wallet list did not come up')
  }
  await tapFirm(device, { id: LIST_SEARCH })
  for (const { search, name, code } of wallets) {
    await device.inputText({ text: search })
    const id = walletRowId(name, code)
    let held = ''
    let rows = 0
    const clear = await readScreen(
      device,
      screen => {
        const elements = elementsIn(screen)
        held = elements.find(({ id }) => id === LIST_SEARCH)?.text ?? ''
        rows = new Set(
          elements.flatMap(({ id = '' }) =>
            id.startsWith(ROW_PREFIX) ? [id] : []
          )
        ).size
        // The app can lose typed letters, which fails here on purpose:
        // EdgeApp/edge-react-gui#6396
        const typed = held.toLowerCase() === search.toLowerCase()
        const listed = elements.some(element => element.id === id)
        const bounds = elements.find(({ id }) => id === LIST_CLEAR)?.bounds
        return typed && listed && bounds != null ? { bounds } : undefined
      },
      { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
    )
    if (clear == null) {
      throw new CheckpointFailure(
        `The wallet list, searched for "${search}", did not show ${id}; the field held "${held}", over ${rows} rows`
      )
    }
    await tapCenter(device, clear)
  }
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
  const shown = await readScreen(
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
