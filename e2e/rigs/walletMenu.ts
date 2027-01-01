import type { EdgeE2eContext } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  type ElementSelector,
  findInHierarchy,
  type HierarchyNode,
  hierarchyTexts,
  stepPassed
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import {
  type Bounds,
  elementsIn,
  fieldSaid,
  isTyped,
  middle,
  MISTYPED,
  type ReadElement,
  readScreen,
  type ReadTiming,
  samePlace,
  screenOf
} from './readHierarchy'
import {
  escapePattern,
  PATTERN_CHARS,
  tapCenter,
  tapFirm,
  tapUnquoted,
  whole
} from './tap'
import { waitGone } from './waitGone'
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
  return { text: ctx.platform(role) === 'ios' ? label : whole(label) }
}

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

/**
 * How often the wallet list is read and scrolled, before each press for a row
 * that must be clear, and in `sweepList` each way, to the top and to the end.
 */
const ROW_LOOKS = 12
/** The share of the screen above which the header may cover a row. */
const HEADER_SHARE = 0.15
/** How many long presses may open no menu before that is a failure. */
const ROW_PRESSES = 3
/** An option every wallet's menu has. */
const MENU_ID = 'walletListMenu.walletSettings'
/** What lies over the foot of the wallet list: its search field, for `closeSearch` too. */
export const WALLET_LIST_SEARCH = 'WalletListScene-SearchFooter'
const CARD_PREFIX = 'notif'
/** What every wallet's row on that list has its id begin with. */
export const ROW_PREFIX = 'walletListRow.'
/** The button under the last wallet, once there are archived ones. */
const RESTORE_WALLETS = 'Restore Wallets'
/** The transaction list's button that opens the Receive scene. */
export const RECEIVE = 'Receive'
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
    .filter(
      ({ id = '' }) => id === WALLET_LIST_SEARCH || id.startsWith(CARD_PREFIX)
    )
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
 * Scrolls the wallet list until nothing covers or cuts an element of it, and
 * answers the read that shows so, or undefined when something else is up: a
 * wallet's menu, which covers the list, or what `isLeft` finds.
 */
async function scrollClear(
  device: EdgeDevice,
  what: string,
  find: (elements: ReadElement[]) => ReadElement | undefined,
  isLeft: (elements: ReadElement[]) => boolean = () => false
): Promise<HierarchyNode | undefined> {
  const size = await screenOf(device)
  let direction: 'DOWN' | 'UP' = 'DOWN'
  let before = ''
  for (let look = 0; look < ROW_LOOKS; ++look) {
    const screen = await device.hierarchy()
    const elements = elementsIn(screen)
    if (menuIn(elements) || isLeft(elements)) return undefined
    const { top, foot } = clearBand(elements, size.height)
    const row = find(elements)?.bounds
    let place: RowPlace = 'clear'
    if (row == null) place = 'absent'
    else if (row.y < top) place = 'above'
    else if (row.y + row.height > foot) place = 'below'
    if (place === 'clear') return screen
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
      id: rowToPress(elementsIn(clear), { name, code: currencyCode }),
      timeout: ELEMENT_TIMEOUT_MS
    })
    // One find, since an iPhone takes seconds to read a whole list:
    const opened = await stepPassed(
      async () =>
        await device.assertVisible({ id: MENU_ID, timeout: ELEMENT_TIMEOUT_MS })
    )
    if (opened) return
    ctx.log(`${id}: long press ${++missed} opened no menu`)
    if (missed < ROW_PRESSES) await nudgeList(device)
  }
  throw new CheckpointFailure(
    `The menu of ${id} did not open after ${ROW_PRESSES} long presses`
  )
}

/**
 * Opens a wallet's transaction list with a tap on its row, which it first
 * scrolls clear of what covers the list's ends. As in `openWalletMenu`, a tap
 * that opened nothing is logged, and made again once the list was nudged. A
 * list that was only slow to open after a tap is looked for before each of
 * these, since the row is not on it and a stroke would scroll it.
 */
export async function openWallet(
  ctx: EdgeE2eContext,
  wallet: NamedWallet,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const id = walletRowId(wallet.name, wallet.code)
  const rowIn = (elements: ReadElement[]): ReadElement | undefined =>
    elements.find(element => element.id === id)
  let missed = 0
  let isOpen = false
  // An iPhone may join the button's icon to its label:
  const isOpenLate = (elements: ReadElement[]): boolean => {
    isOpen =
      missed > 0 &&
      rowIn(elements) == null &&
      elements.some(({ text = '' }) => text.trim().endsWith(RECEIVE))
    return isOpen
  }
  while (missed < ROW_PRESSES) {
    const clear = await scrollClear(device, `the row ${id}`, rowIn, isOpenLate)
    if (isOpen) return
    const bounds = clear == null ? undefined : rowIn(elementsIn(clear))?.bounds
    if (bounds == null) {
      throw new CheckpointFailure(
        `A wallet's menu was open where ${id} was to be tapped`
      )
    }
    await tapCenter(device, { bounds })
    const opened = await stepPassed(
      async () =>
        await device.assertVisible({
          ...buttonNamed(ctx, RECEIVE, role),
          timeout: ELEMENT_TIMEOUT_MS
        })
    )
    if (opened) return
    ctx.log(`${id}: tap ${++missed} opened no transaction list`)
    if (isOpenLate(elementsIn(await device.hierarchy()))) return
    if (missed < ROW_PRESSES) await nudgeList(device)
  }
  throw new CheckpointFailure(
    `The transaction list of ${id} did not open after ${ROW_PRESSES} taps`
  )
}

/** Taps the button at the foot of the wallet list that opens the archived wallets. */
export async function openRestoreWallets(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const clear = await scrollClear(device, `"${RESTORE_WALLETS}"`, elements =>
    elements.find(({ text }) => text === RESTORE_WALLETS)
  )
  if (clear == null) {
    throw new CheckpointFailure(
      `A wallet's menu is open over the list, and over its "${RESTORE_WALLETS}"`
    )
  }
  await tapFirm(device, { text: RESTORE_WALLETS })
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

/** The wallets whose rows the whole list must have, and must not. */
export interface ListedRows {
  listed?: NamedWallet[]
  notListed?: NamedWallet[]
}

/** Whether one read shows a wallet's menu. */
const menuIn = (elements: ReadElement[]): boolean =>
  elements.some(({ id }) => id === MENU_ID)

/** The add button in the wallet list's header, which scrolls with the rows. */
const LIST_HEAD_ID = 'addButton'

/**
 * Whether one read has a part of the wallet list that is there with no wallet
 * too: its header, or its footer and what is in it.
 */
const showsList = (elements: ReadElement[]): boolean =>
  elements.some(
    ({ id = '' }) => id === LIST_HEAD_ID || id.startsWith(WALLET_LIST_SEARCH)
  )
/** What a failure says of a read with neither a wallet's row nor those parts. */
const NO_LIST = 'The wallet list is not on the screen'

/** How many strokes in a row must move nothing at the end of the list: one can be lost. */
const END_STROKES = 2

/**
 * Shows `visit` every row of an Android phone's wallet list, which lists only
 * those on the screen: from its header down to where it no longer moves, with
 * a row in common between each two reads. It leaves the list at its header.
 * Answers false when a menu opened or the list was not seen whole.
 *
 * Of its `ROW_LOOKS` strokes down, each by six tenths of the list's clear part,
 * the last `END_STROKES` must move nothing. So it cannot see a list whole that
 * takes more than ten to its end, such as one of all the app's wallet types.
 */
async function sweepList(
  device: EdgeDevice,
  first: HierarchyNode,
  visit: (screen: HierarchyNode) => void
): Promise<boolean> {
  const size = await screenOf(device)
  let screen = first
  let elements = elementsIn(screen)
  const stroke = async (direction: 'DOWN' | 'UP'): Promise<void> => {
    await strokeList(device, size, elements, direction)
    screen = await device.hierarchy()
    elements = elementsIn(screen)
  }
  const toTop = async (): Promise<boolean> => {
    for (let look = 0; look < ROW_LOOKS; ++look) {
      if (menuIn(elements)) return false
      if (elements.some(({ id }) => id === LIST_HEAD_ID)) return true
      await stroke('UP')
    }
    return false
  }
  const toEnd = async (): Promise<boolean> => {
    let still = 0
    for (let look = 0; look < ROW_LOOKS; ++look) {
      visit(screen)
      const before = elements
      await stroke('DOWN')
      if (menuIn(elements)) return false
      const known = new Set(listRows(before).map(({ id }) => id))
      if (!listRows(elements).some(({ id }) => known.has(id))) return false
      still = rowsSeen(elements) === rowsSeen(before) ? still + 1 : 0
      if (still === END_STROKES) return true
    }
    return false
  }
  if (!(await toTop())) return false
  const whole = await toEnd()
  return (await toTop()) && whole
}

/**
 * Waits until one look at the wallet list has no wallet menu, every row of
 * `listed` and none of `notListed`. A checkpoint finds each row by itself,
 * which takes an iPhone up to 15 s for a row that is gone or whose name has
 * parentheses.
 *
 * An iPhone lists the rows off the screen too, so there a look is one read.
 * Android lists only those on it. So a look scrolls through the whole list
 * before it says that a row is missing, or that one is gone. A list longer than
 * `sweepList` can see fails there as "not been seen whole", with nothing wrong
 * in the app: `findOnWalletList` is for those.
 *
 * A wallet that is active and still loading has a row with no id, which no
 * look can name. Only `waitForPeer` shows that a wallet is not active, and only
 * for a type whose plugin has passed `cliRequirePlugins` (see `peerHasType`).
 */
export async function waitForRows(
  ctx: EdgeE2eContext,
  rows: ListedRows,
  role?: string,
  opts: ReadTiming & { waitMs?: number } = {}
): Promise<void> {
  const { waitMs = ELEMENT_TIMEOUT_MS, ...timing } = opts
  const device = ctx.device(role)
  const idsOf = (wallets: NamedWallet[] = []): string[] =>
    wallets.map(({ name, code }) => walletRowId(name, code))
  const listed = idsOf(rows.listed)
  const notListed = idsOf(rows.notListed)
  let wrong: string[] = []
  let onList = true
  const passed = await readScreen(
    device,
    async screen => {
      const elements = elementsIn(screen)
      const ids = new Set<string | undefined>()
      const add = (screen: HierarchyNode): void => {
        for (const { id } of listRows(elementsIn(screen))) ids.add(id)
      }
      add(screen)
      const still = (): string[] => notListed.filter(id => ids.has(id))
      const missing = (): string[] => listed.filter(id => !ids.has(id))
      let whole = true
      if (
        ctx.platform(role) === 'android' &&
        !menuIn(elements) &&
        ids.size > 0 &&
        still().length === 0 &&
        (missing().length > 0 || notListed.length > 0)
      ) {
        whole = await sweepList(device, screen, add)
      }
      onList = ids.size > 0 || showsList(elements) || menuIn(elements)
      wrong = [
        ...(menuIn(elements) ? ['a menu over it'] : []),
        ...(ids.size === 0 ? ['no wallet at all'] : []),
        ...missing().map(id => `no ${id}`),
        ...still().map(id => `still ${id}`),
        ...(whole ? [] : ['not been seen whole'])
      ]
      return wrong.length === 0 ? true : undefined
    },
    { ...timing, limitMs: waitMs }
  )
  if (passed == null) {
    throw new CheckpointFailure(
      onList ? `The wallet list has ${wrong.join(', ')}` : NO_LIST
    )
  }
}

/** Gives a wallet another name in its Wallet Settings, until its row has it. */
export async function renameWallet(
  ctx: EdgeE2eContext,
  wallet: NamedWallet,
  newName: string,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const device = ctx.device(role)
  await openWalletMenu(ctx, wallet.name, wallet.code, role, timing)
  await chooseInMenu(ctx, 'walletSettings', role)
  const field = 'walletSettingsNameInput.textInput'
  await tapFirm(device, { id: field })
  await tapFirm(device, { id: 'walletSettingsNameInput.clearIcon' })
  await device.inputText({ text: newName })
  let shown = false
  const typed = await readScreen(
    device,
    screen => {
      const input = findInHierarchy(screen, { id: field })
      shown = input != null
      return input?.text === newName ? true : undefined
    },
    { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (typed == null) {
    throw new CheckpointFailure(
      shown
        ? `The wallet's name field does not hold "${newName}": ${MISTYPED}`
        : `The wallet's name field was not on the screen once "${newName}" was typed`
    )
  }
  // The keyboard can cover the button:
  await device.pressKey({ key: 'Enter' })
  await tapFirm(device, { id: 'walletSettingsDoneButton' })
  await waitForRows(
    ctx,
    { listed: [{ name: newName, code: wallet.code }], notListed: [wallet] },
    role,
    timing
  )
}

/** What a paused wallet's row says. */
const PAUSED_LABEL = 'Wallet Paused'

/** The most of a row's texts that a failed pause check quotes. */
const SAID_LENGTH = 200

/**
 * A row's texts as a failure quotes them. The row draws an "Engine Failed"
 * overlay before it looks at the pause, so this tells a lost pause from a
 * failed engine. The texts are a name, a code, a balance and an overlay.
 */
const saidBy = (texts: string[]): string =>
  texts.length === 0 ? '(no text)' : texts.join(' | ').slice(0, SAID_LENGTH)

/**
 * Waits until no wallet's menu is open and a wallet's own row says that it is
 * paused, or no longer says so. An iPhone joins the row's texts into one, and
 * lists the rows off the screen too.
 *
 * Android lists only what is on the screen, so a row cut by its edge can lack
 * the text. There the whole list is looked through for a row that a read does
 * not have, and the row is judged by a read that has it whole, once it is
 * scrolled clear.
 */
export async function waitForPaused(
  ctx: EdgeE2eContext,
  wallet: NamedWallet,
  paused: boolean,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const device = ctx.device(role)
  const id = walletRowId(wallet.name, wallet.code)
  const rowIn = (screen: HierarchyNode): HierarchyNode | undefined =>
    findInHierarchy(screen, { id })
  const underMenu = `A wallet's menu stayed open over the row ${id}`
  let wrong = ''
  const passed = await readScreen(
    device,
    async screen => {
      const elements = elementsIn(screen)
      if (menuIn(elements)) {
        wrong = underMenu
        return undefined
      }
      if (listRows(elements).length === 0) {
        wrong = showsList(elements)
          ? 'The wallet list has no wallet at all'
          : NO_LIST
        return undefined
      }
      let row = rowIn(screen)
      if (ctx.platform(role) === 'android') {
        let seenWhole = true
        if (row == null) {
          seenWhole = await sweepList(device, screen, screen => {
            row ??= rowIn(screen)
          })
        }
        if (row == null && !seenWhole) {
          wrong = `The wallet list has not been seen whole, and what was seen has no ${id}`
          return undefined
        }
        if (row != null) {
          const clear = await scrollClear(
            device,
            `the row ${id} with nothing over it`,
            elements => elements.find(element => element.id === id)
          )
          if (clear == null) {
            wrong = underMenu
            return undefined
          }
          row = rowIn(clear)
        }
      }
      if (row == null) {
        wrong = `The wallet list has no ${id}`
        return undefined
      }
      const texts = hierarchyTexts(row)
      wrong = `The row ${id} ${
        paused ? 'never said' : 'still says'
      } "${PAUSED_LABEL}"; it said: ${saidBy(texts)}`
      const says = texts.some(text => text.includes(PAUSED_LABEL))
      return says === paused ? true : undefined
    },
    { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (passed == null) throw new CheckpointFailure(wrong)
}

/** Pauses a wallet, or starts it again, and waits until its row says so. */
export async function togglePause(
  ctx: EdgeE2eContext,
  wallet: NamedWallet,
  paused: boolean,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  await openWalletMenu(ctx, wallet.name, wallet.code, role, timing)
  await chooseInMenu(ctx, 'togglePause', role)
  await waitForPaused(ctx, wallet, paused, role, timing)
}

/** What the archive modal asks, up to the wallet's name and a question mark. */
const ARCHIVE_QUESTION = 'Are you sure you want to archive '

/**
 * Archives a wallet, once the modal has asked about that wallet and no other,
 * and waits until its row is gone from the whole list, which is as `rows` says.
 */
export async function archiveWallet(
  ctx: EdgeE2eContext,
  wallet: NamedWallet,
  rows: ListedRows = {},
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const device = ctx.device(role)
  await openWalletMenu(ctx, wallet.name, wallet.code, role, timing)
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

const LIST_SEARCH = `${WALLET_LIST_SEARCH}.textInput`
const LIST_CLEAR = `${WALLET_LIST_SEARCH}.clearIcon`

/** The ids of the wallet rows of one read, from the top, each once. */
const idsFromTop = (elements: ReadElement[]): string[] => [
  ...new Set(
    listRows(elements)
      .sort((a, b) => (a.bounds?.y ?? 0) - (b.bounds?.y ?? 0))
      .flatMap(({ id }) => (id == null ? [] : [id]))
  )
]

/** How many of the whole list's first rows are looked for in a filtered one. */
const HEAD_ROWS = 4

/**
 * Searches the wallet list for each wallet, and fails for the first one whose
 * row the filtered list does not show. As in `selectAssets`, a
 * search is one read, and the bounds it gave place the tap that clears it.
 *
 * The field holds the search before the app has filtered the list, and an
 * iPhone's read has every row of the old one. So a read counts only once one
 * of the first rows of the whole list has gone.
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
      const rows = idsFromTop(elements)
      return field && rows.length > 0 ? rows : undefined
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
    const head = arrived.slice(0, HEAD_ROWS).filter(other => other !== id)
    let held: string | undefined
    let rows: string[] = []
    const isFiltered = (): boolean =>
      head.length === 0 || head.some(other => !rows.includes(other))
    const clear = await readScreen(
      device,
      screen => {
        const elements = elementsIn(screen)
        const field = elements.find(({ id }) => id === LIST_SEARCH)
        held = field == null ? undefined : field.text ?? ''
        rows = idsFromTop(elements)
        const bounds = elements.find(({ id }) => id === LIST_CLEAR)?.bounds
        return isTyped(held, search) &&
          isFiltered() &&
          rows.includes(id) &&
          bounds != null
          ? { bounds }
          : undefined
      },
      { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
    )
    if (clear == null) {
      const state = isFiltered() ? '' : ', as before the search'
      throw new CheckpointFailure(
        `The wallet list, searched for "${search}", did not come to show ${id} among fewer wallets; it had ${
          rows.length
        } rows${state}; ${fieldSaid(held, search)}`
      )
    }
    await tapCenter(device, clear)
  }
}

/**
 * How many rows from the top must be on an Android phone's screen for an order
 * to be judged: it lists only what is there, and a short phone may cut the
 * fourth. An iPhone lists every row.
 */
const ORDER_ROWS = 3

/**
 * Waits until the wallet list's rows are these wallets in this order, from the
 * top: all of them on an iPhone, and on Android those on the screen, once it
 * shows `ORDER_ROWS`. A row out of its place never passes.
 */
export async function waitForOrder(
  ctx: EdgeE2eContext,
  wallets: NamedWallet[],
  role?: string
): Promise<void> {
  const wanted = wallets.map(({ name, code }) => walletRowId(name, code))
  const least =
    ctx.platform(role) === 'ios'
      ? wanted.length
      : Math.min(ORDER_ROWS, wanted.length)
  let rows: string[] = []
  const passed = await readScreen(
    ctx.device(role),
    screen => {
      rows = idsFromTop(elementsIn(screen))
      return rows.length >= least && rows.every((id, i) => id === wanted[i])
        ? true
        : undefined
    },
    { limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (passed == null) {
    throw new CheckpointFailure(
      `The wallet list has the rows ${rows.join(', ')}, not ${wanted.join(
        ', '
      )}`
    )
  }
}

/**
 * Types a search over the wallet list and waits until its rows are these
 * wallets in this order, or none at all, then empties the field. The assets a
 * search offers to create have rows of their own, which do not count.
 */
export async function searchWalletList(
  ctx: EdgeE2eContext,
  search: string,
  wallets: NamedWallet[],
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const wanted = wallets.map(({ name, code }) => walletRowId(name, code))
  await tapFirm(device, { id: LIST_SEARCH })
  await device.inputText({ text: search })
  let held: string | undefined
  let rows: string[] = []
  const clear = await readScreen(
    device,
    screen => {
      const elements = elementsIn(screen)
      const field = elements.find(({ id }) => id === LIST_SEARCH)
      held = field == null ? undefined : field.text ?? ''
      rows = idsFromTop(elements)
      const bounds = elements.find(({ id }) => id === LIST_CLEAR)?.bounds
      return isTyped(held, search) &&
        rows.length === wanted.length &&
        rows.every((id, i) => id === wanted[i]) &&
        bounds != null
        ? { bounds }
        : undefined
    },
    { limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (clear == null) {
    const list = (ids: string[]): string =>
      ids.length === 0 ? 'no wallet' : ids.join(', ')
    throw new CheckpointFailure(
      `The wallet list, searched for "${search}", has ${list(rows)}, not ${list(
        wanted
      )}; ${fieldSaid(held, search)}`
    )
  }
  await tapCenter(device, clear)
}

/**
 * Leaves a search by the field's own button, whose name differs by phone: a
 * word beside the field on an iPhone, a chevron in it on Android.
 */
export async function closeSearch(
  ctx: EdgeE2eContext,
  field: string,
  role?: string
): Promise<void> {
  const button = ctx.platform(role) === 'ios' ? 'cancelButton' : 'doneButton'
  await tapUnquoted(
    ctx.device(role),
    { id: `${field}.${button}` },
    'the button that closes the search'
  )
  await ctx.device(role).waitForAnimationToEnd({})
}

const CLOSE_BUTTON = 'modal-close-button'
/** What the password question says after a refusal, until something is typed. */
const REFUSED_PASSWORD = 'Invalid Password'

/** Of some elements, the one whose middle is nearest to the middle of a mark. */
function nearestTo(marks: Bounds[], bounds: Bounds[]): Bounds | undefined {
  let nearest: { at: Bounds; away: number } | undefined
  for (const at of bounds) {
    for (const mark of marks) {
      const away = Math.abs(middle(at) - middle(mark))
      if (nearest == null || away < nearest.away) nearest = { at, away }
    }
  }
  return nearest?.at
}

/** Where the elements of a read that pass are. */
const boundsWhere = (
  elements: ReadElement[],
  passes: (element: ReadElement) => boolean
): Bounds[] =>
  elements
    .filter(passes)
    .flatMap(({ bounds }) => (bounds == null ? [] : [bounds]))

/**
 * The close button on the line of a modal's title. What opened the modal stays
 * open behind it, with a close button of its own and perhaps a row with the
 * title's words, so the button is the one whose middle is nearest to the
 * middle of such a text: a modal's own two are level.
 */
function closeButtonOf(
  elements: ReadElement[],
  title: string
): { bounds: Bounds } | undefined {
  const bounds = nearestTo(
    boundsWhere(elements, ({ text }) => text === title),
    boundsWhere(elements, ({ id }) => id === CLOSE_BUTTON)
  )
  return bounds == null ? undefined : { bounds }
}

/** Waits until `find` has an element in one place twice, and taps its middle. */
async function tapOnceStill(
  ctx: EdgeE2eContext,
  what: string,
  find: (elements: ReadElement[]) => Bounds | undefined,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  let last: Bounds | undefined
  const bounds = await readScreen(
    device,
    screen => {
      const before = last
      last = find(elementsIn(screen))
      return before != null && last != null && samePlace(before, last)
        ? last
        : undefined
    },
    { limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (bounds == null) {
    throw new CheckpointFailure(
      `${what} ${last == null ? 'did not show' : 'never held still'}`
    )
  }
  await tapCenter(device, { bounds })
}

/** Closes the modal with this title by its own button, whatever is open behind it. */
export async function closeModal(
  ctx: EdgeE2eContext,
  title: string,
  role?: string
): Promise<void> {
  await tapOnceStill(
    ctx,
    `The close button beside "${title}"`,
    elements => closeButtonOf(elements, title)?.bounds,
    role
  )
  await waitGone(ctx, { text: title }, role)
  await ctx.device(role).waitForAnimationToEnd({})
}

/** The question a wallet menu's Resync asks, and its two buttons. */
const RESYNC_TITLE = 'Resync Wallet'
const RESYNC = 'Resync'
const CANCEL = 'Cancel'

/**
 * Answers yes to the question whether to resync a wallet. The menu stays open
 * behind it, and its own row says "Resync" too, so the button is the one next
 * to "Cancel", which the menu does not have.
 */
export async function confirmResync(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  // An iPhone joins an icon to the label after it:
  const named = (elements: ReadElement[], label: string): Bounds[] =>
    boundsWhere(elements, ({ text }) => text?.split(', ').pop() === label)
  await tapOnceStill(
    ctx,
    `The "${RESYNC}" button of "${RESYNC_TITLE}"`,
    elements =>
      elements.some(({ text }) => text?.includes(RESYNC_TITLE) === true)
        ? nearestTo(named(elements, CANCEL), named(elements, RESYNC))
        : undefined,
    role
  )
  await waitGone(ctx, { text: RESYNC_TITLE }, role)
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
