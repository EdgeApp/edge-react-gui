import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  type HierarchyNode
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import {
  type Bounds,
  elementsIn,
  middle,
  MISTYPED,
  readScreen,
  type ReadTiming
} from './readHierarchy'
import { tapFirm } from './tap'
import type { NamedWallet } from './walletList'
import { buttonNamed, literal, namedRow } from './walletMenu'

/** A transaction row's id, by the payee it shows (`TransactionListRow`). */
export const txRowId = (payee: string): string => `txListRow_${payee}`

/** The start every transaction row's id has. */
const TX_ROW = txRowId('')

/** The titles of the details scene's category and notes tiles. */
const CATEGORY_TITLE = 'Category'
const NOTES_TITLE = 'Notes'
/**
 * The titles of the details scene's first tile, one per direction
 * (`transaction_details_person_name`), which it lists the moment it shows.
 */
const PERSON_TITLES = ['Sender Name', 'Recipient Name']

/** The notes modal's field and the button that saves it (`TextInputModal`). */
const NOTES_FIELD = 'textInputModal.textInput'
const NOTES_CLEAR = 'textInputModal.clearIcon'
const SAVE = 'Save'

/** What the details scene shows of a transaction's metadata. */
export interface TxDetails {
  category?: string
  notes?: string
  /**
   * What the read saw around both tiles, for a failure's message: the
   * titles, and a value only when it is one the caller may quote
   * (`textsNearTiles`).
   */
  near?: string
}

/**
 * Opens a wallet's transaction list from the wallet list, by a tap on the
 * wallet's own row.
 */
export async function openWalletTransactions(
  ctx: EdgeE2eContext,
  wallet: NamedWallet,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, namedRow(wallet.name, wallet.code))
  await device.waitForAnimationToEnd({})
}

/** The transaction rows a read lists, by their ids. */
const txRowsIn = (screen: HierarchyNode): string[] =>
  elementsIn(screen).flatMap(({ id }) =>
    id?.startsWith(TX_ROW) === true ? [id] : []
  )

/**
 * Waits until the transaction list shows the row of a payee, or with no
 * payee any row at all, for up to `limitMs`. A failure counts the rows it
 * saw and quotes none of them: a standing wallet's rows name its real
 * counterparties.
 */
export async function waitForTxRow(
  ctx: EdgeE2eContext,
  payee: string | undefined,
  role: string | undefined,
  limitMs: number,
  timing: ReadTiming = {}
): Promise<void> {
  let rows = 0
  const found = await readScreen(
    ctx.device(role),
    screen => {
      const ids = txRowsIn(screen)
      rows = ids.length
      return payee == null ? ids[0] : ids.find(id => id === txRowId(payee))
    },
    { ...timing, limitMs }
  )
  if (found != null) return
  const seconds = Math.round(limitMs / 1000)
  throw new CheckpointFailure(
    payee == null
      ? `The transaction list showed no transaction within ${seconds} s`
      : `The transaction list showed no row for "${payee}" within ${seconds} s; it showed ${rows} other rows`
  )
}

/** A text of one read, with its place when the read gives one. */
interface ShownText {
  text: string
  bounds?: Bounds
}

/** The texts of a read, depth first. */
const shownTexts = (screen: HierarchyNode): ShownText[] =>
  elementsIn(screen).flatMap(({ text, bounds }) =>
    text == null || text === '' ? [] : [{ text, bounds }]
  )

/** The part after a title in a joined label ("Notes, Peer note"). */
function joinedValue(text: string, title: string): string | undefined {
  const parts = text.split(', ')
  const at = parts.indexOf(title)
  if (at >= 0 && at + 1 < parts.length) return parts[at + 1]
}

/** Whether a text is an iPhone's joined label, which can hold another tile's title and value. */
const isJoined = (text: string): boolean => text.includes(', ')

/**
 * A value the details scene showed, for a failure: quoted only when it is
 * one of `quotable` (a value the scenario wrote). Any other is the standing
 * wallet's real data: notes or a category it already had, or, since the
 * tile's place can hold another tile's text, the real Transaction ID.
 * `textsNearTiles` quotes the values of `near` by this same rule.
 */
export function quotedShown(
  value: string | undefined,
  quotable: string[]
): string {
  if (value == null || value === '') return 'nothing'
  return quotable.includes(value) ? `"${value}"` : 'another text'
}

/** Whether a text is a tile's title, by itself or joined with others. */
const namesTitle = (text: string, title: string): boolean =>
  text === title || text.split(', ').includes(title)

/** Whether one place holds another whole, as a tile holds its title. */
const holds = (outer: Bounds, inner: Bounds): boolean =>
  outer.x <= inner.x &&
  outer.y <= inner.y &&
  outer.x + outer.width >= inner.x + inner.width &&
  outer.y + outer.height >= inner.y + inner.height

/**
 * A tile's value: an `EdgeRow` draws its title and, under it, its body,
 * two texts in one column with no id. Android lists them one after the
 * other. An iPhone may list each as an element by itself, a text more than
 * once (an element and its own child), or the whole tile as one joined label
 * ("Notes, Peer note"). So the value is the text nearest under the title's
 * own element, in the same column and not holding the title, when the read
 * gives places; else the next text in the read that is not the title; else
 * the part after the title in a joined label. The first two never take a
 * joined label: under a bare title whose body is no element of its own, the
 * next one can be another tile's, such as `Transaction ID, <txid>`.
 */
function tileValue(texts: ShownText[], title: string): string | undefined {
  const titles = texts.filter(({ text }) => text === title)
  for (const own of titles) {
    const { bounds } = own
    if (bounds == null) continue
    const under = texts
      .filter(
        (shown): shown is Required<ShownText> =>
          shown.bounds != null &&
          !namesTitle(shown.text, title) &&
          !isJoined(shown.text) &&
          !holds(shown.bounds, bounds) &&
          shown.bounds.y >= bounds.y + bounds.height / 2 &&
          shown.bounds.y <= bounds.y + bounds.height * 3 &&
          Math.abs(shown.bounds.x - bounds.x) <= bounds.height
      )
      .sort((a, b) => a.bounds.y - b.bounds.y)
    if (under.length > 0) return under[0].text
  }
  if (titles.length > 0) {
    const at = texts.indexOf(titles[0])
    const next = texts
      .slice(at + 1)
      .find(({ text }) => !namesTitle(text, title) && !isJoined(text))
    if (next != null) return next.text
  }
  for (const { text } of texts) {
    const value = joinedValue(text, title)
    if (value != null && value !== title) return value
  }
}

/**
 * What a read shows around the category and notes tiles, for a failure's
 * message. Each tile is its title and its value's place: after a title by
 * itself, the one text that follows it (unless that is a joined label,
 * which holds another tile's title and value); in an iPhone's joined label,
 * the part after the title, and a count of the parts after that. A value is
 * quoted only by `quotedShown`'s rule, when it is one of `quotable`: the
 * place can hold the wallet's own notes or category, or, past them, the
 * next tile's real Transaction ID. The rest of the scene is left out.
 */
function textsNearTiles(texts: ShownText[], quotable: string[]): string {
  const near: string[] = []
  // A text listed twice (an element and its own child) is said once; a
  // value that is not quoted is said for each tile:
  const say = (text: string): void => {
    if (!text.startsWith('"') || !near.includes(text)) near.push(text)
  }
  for (const title of [CATEGORY_TITLE, NOTES_TITLE]) {
    const at = texts.findIndex(({ text }) => namesTitle(text, title))
    if (at < 0) {
      near.push(`(no ${title} tile)`)
      continue
    }
    const own = texts[at].text
    if (own !== title) {
      const parts = own.split(', ')
      const after = parts.indexOf(title) + 1
      const more = parts.length - after - 1
      say(
        `"${title}" joined with ${quotedShown(parts[after], quotable)}${
          more > 0 ? ` and ${more} more texts` : ''
        }`
      )
      continue
    }
    say(`"${title}"`)
    const next = texts.slice(at + 1).find(({ text }) => text !== title)
    if (next != null && !isJoined(next.text)) {
      say(quotedShown(next.text, quotable))
    }
  }
  return near.join(', ')
}

/** What one read of the details scene shows, once both tiles are on it. */
function detailsIn(
  screen: HierarchyNode,
  quotable: string[]
): TxDetails | undefined {
  const texts = shownTexts(screen)
  const category = tileValue(texts, CATEGORY_TITLE)
  const notes = tileValue(texts, NOTES_TITLE)
  return category == null || notes == null
    ? undefined
    : { category, notes, near: textsNearTiles(texts, quotable) }
}

/** The values a caller wrote, which a failure may quote. */
const writtenBy = (want: TxDetails, quotable: string[]): string[] => [
  ...quotable,
  ...[want.category, want.notes].flatMap(value =>
    value == null ? [] : [value]
  )
]

/**
 * Reads the category and notes the details scene shows, once both tiles
 * are on it; with `want`, once they show what it says. Answers what the
 * last read showed, so a caller compares it and names what was there.
 * A scene that never shows both tiles fails. The answer's `near`, and the
 * failure, quote a value only when it is one of `want`'s or `quotable`
 * (values the scenario wrote).
 */
export async function readTxDetails(
  ctx: EdgeE2eContext,
  role?: string,
  opts: ReadTiming & {
    want?: TxDetails
    quotable?: string[]
    limitMs?: number
  } = {}
): Promise<TxDetails> {
  const {
    want = {},
    quotable: also = [],
    limitMs = ELEMENT_TIMEOUT_MS,
    ...timing
  } = opts
  const quotable = writtenBy(want, also)
  let last: TxDetails | undefined
  let seen: ShownText[] = []
  const shown = await readScreen(
    ctx.device(role),
    screen => {
      seen = shownTexts(screen)
      last = detailsIn(screen, quotable) ?? last
      if (last == null) return undefined
      const wanted =
        (want.category == null || want.category === last.category) &&
        (want.notes == null || want.notes === last.notes)
      return wanted ? last : undefined
    },
    { ...timing, limitMs }
  )
  if (shown != null) return shown
  if (last == null) {
    throw new CheckpointFailure(
      `The transaction details did not show its ${CATEGORY_TITLE} and ${NOTES_TITLE} tiles; near them it saw ${textsNearTiles(
        seen,
        quotable
      )}`
    )
  }
  return last
}

/**
 * Opens the details of the transaction whose row shows this payee, and
 * waits until it shows its category and notes tiles. The Notes tile can be
 * below the fold, which Android does not list, so once the scene shows its
 * first tile (`PERSON_TITLES`) `notesInReach` brings it up before the read.
 * A scene that never shows its first tile is not dragged, since the drag
 * would move whatever is there instead, and the read fails as it would.
 */
export async function openTxRow(
  ctx: EdgeE2eContext,
  payee: string,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const tapRow = async (): Promise<void> => {
    await tapFirm(ctx.device(role), { id: literal(txRowId(payee)) })
  }
  await openTxDetails(ctx, tapRow, role, timing)
}

/** The same for a row the caller taps itself, having no payee to name. */
export async function openTxDetails(
  ctx: EdgeE2eContext,
  tapRow: () => Promise<void>,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const device = ctx.device(role)
  await tapRow()
  await device.waitForAnimationToEnd({})
  const shows = await readScreen(
    device,
    screen =>
      shownTexts(screen).some(({ text }) =>
        PERSON_TITLES.some(title => namesTitle(text, title))
      )
        ? true
        : undefined,
    { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (shows != null) await notesInReach(ctx, role)
  await readTxDetails(ctx, role, timing)
}

/** How many drags `notesInReach` takes, at most, to bring the tile up. */
const NOTES_DRAGS = 5
/**
 * Where a tap on the Notes title reaches its tile, as shares of the
 * screen's height: under the header, and above the toasts and the tab bar
 * at the foot (an "IP Validation Protection" card lies there after a new
 * login). A drag aims the title at `REACH_AIM`, and starts and ends inside
 * the band, clear of the card.
 */
const REACH_TOP = 0.15
const REACH_FOOT = 0.7
const REACH_AIM = 0.4
/** How far one drag moves the scene when the title is not listed (Android, below the fold). */
const BLIND_DRAG = 0.3
/** A slow drag, so the scene moves about as far as the finger. */
const DRAG_MS = 600

/** The Notes title's own element, where the read gives its place. */
const notesTitleIn = (screen: HierarchyNode): Bounds | undefined =>
  elementsIn(screen)
    .filter(
      (element): element is typeof element & { bounds: Bounds } =>
        element.text === NOTES_TITLE && element.bounds != null
    )
    .sort((a, b) => a.bounds.height - b.bounds.height)[0]?.bounds

/** Where the Notes title is, for a failure: its middle as a share of the screen. */
function placeOf(
  title: Bounds | undefined,
  listed: boolean,
  height?: number
): string {
  if (title != null && height != null) {
    return `the Notes title's middle was at ${Math.round(
      (100 * middle(title)) / height
    )}% of the screen's height`
  }
  return listed
    ? 'the Notes title was on the screen'
    : 'the screen did not list the Notes title'
}

/**
 * Drags the details scene until the Notes title is where a tap reaches its
 * tile, for at most `NOTES_DRAGS` drags, and says where it was last. The
 * tile is below the fold of a phone's details scene. An iPhone lists it
 * there too, with its place, so a drag moves it by as far as it is from
 * `REACH_AIM`, up or down. Android lists only what is on the screen, so
 * while the title is not listed the scene is dragged up by `BLIND_DRAG` and
 * read again. A long `scroll` would carry the title past the band, which
 * is why each drag is short and slow. A read with no places (a fake
 * phone's) is taken as in reach.
 */
async function notesInReach(
  ctx: EdgeE2eContext,
  role?: string
): Promise<string> {
  const device = ctx.device(role)
  const size = await device.screenSize()
  let place = ''
  for (let drags = 0; ; ++drags) {
    const screen = await device.hierarchy()
    const title = notesTitleIn(screen)
    const listed = findInHierarchy(screen, { text: NOTES_TITLE }) != null
    place = placeOf(title, listed, size?.height)
    if (size == null || (title == null && listed)) return place
    const { width, height } = size
    if (
      title != null &&
      middle(title) > height * REACH_TOP &&
      middle(title) < height * REACH_FOOT
    ) {
      return place
    }
    if (drags >= NOTES_DRAGS) return place
    const room = height * (REACH_FOOT - REACH_TOP)
    const away =
      title == null ? height * BLIND_DRAG : middle(title) - height * REACH_AIM
    const distance = Math.sign(away) * Math.min(Math.abs(away), room)
    const center = (height * (REACH_TOP + REACH_FOOT)) / 2
    const x = Math.round(width / 4)
    await device.swipe({
      start: `${x}, ${Math.round(center + distance / 2)}`,
      end: `${x}, ${Math.round(center - distance / 2)}`,
      duration: DRAG_MS
    })
    await device.waitForAnimationToEnd({})
  }
}

/**
 * Writes new notes on the details scene. The Notes tile is an `EdgeRow`
 * with an edit icon, whose whole face is one touchable with no id, over the
 * title and the notes: so the tap is on the title, once `notesInReach` has
 * brought it where a tap reaches it. That opens a `TextInputModal`, whose
 * field (`textInputModal.textInput`) is emptied by its clear icon
 * (`textInputModal.clearIcon`) and typed into, then its one button, Save,
 * once the field holds exactly the notes. The modal's field is multiline,
 * so the text is typed with no newline and never submitted by a key: Save
 * is tapped by its label. The modal rises above the keyboard, so an iPhone
 * leaves it up, since its `hideKeyboard` on a multiline field types a
 * newline into it. Android's is a back press that types nothing; the field
 * is read again after it all the same. Returns once the scene shows exactly
 * the notes. A tap that opens no modal
 * fails saying where the title was and what was around the tiles. A scene
 * that shows other notes once saved fails too. Either failure quotes a
 * value the scene shows, in its own words or in `near`, only when it is
 * `notes` or one of `quotable` (values the scenario wrote): the notes
 * slot can hold the wallet's own notes, or the real Transaction ID. Say
 * `startsEmpty` for a transaction with no notes: the clear button of an empty
 * field puts the keyboard away instead.
 */
export async function editTxNotes(
  ctx: EdgeE2eContext,
  notes: string,
  role?: string,
  opts: ReadTiming & { quotable?: string[]; startsEmpty?: boolean } = {}
): Promise<void> {
  const { quotable: also = [], startsEmpty = false, ...timing } = opts
  const quotable = [...also, notes]
  const device = ctx.device(role)
  const place = await notesInReach(ctx, role)
  await tapFirm(device, buttonNamed(ctx, NOTES_TITLE, role))
  let seen: ShownText[] = []
  const opened = await readScreen(
    device,
    screen => {
      seen = shownTexts(screen)
      return findInHierarchy(screen, { id: NOTES_FIELD }) != null
        ? true
        : undefined
    },
    { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (opened == null) {
    throw new CheckpointFailure(
      `A tap on the ${NOTES_TITLE} tile opened no notes modal (no ${NOTES_FIELD}): ${place}; near the tiles the screen showed ${textsNearTiles(
        seen,
        quotable
      )}`
    )
  }
  await tapFirm(device, { id: NOTES_FIELD })
  if (!startsEmpty) await tapFirm(device, { id: NOTES_CLEAR })
  await device.inputText({ text: notes })
  let held: string | undefined
  const typed = await readScreen(
    device,
    screen => {
      held = findInHierarchy(screen, { id: NOTES_FIELD })?.text
      return held === notes ? true : undefined
    },
    { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (typed == null) {
    throw new CheckpointFailure(
      held == null
        ? `The notes field was not on the screen once "${notes}" was typed`
        : `The notes field does not hold "${notes}": ${MISTYPED}`
    )
  }
  if (ctx.platform(role) === 'android') {
    await device.hideKeyboard()
    const after = findInHierarchy(await device.hierarchy(), {
      id: NOTES_FIELD
    })
    if (after?.text !== notes) {
      throw new CheckpointFailure(
        `The notes field holds ${JSON.stringify(
          after?.text ?? null
        )} once the keyboard is put away, not ${JSON.stringify(notes)}`
      )
    }
  }
  await tapFirm(device, buttonNamed(ctx, SAVE, role))
  const shown = await readTxDetails(ctx, role, {
    ...timing,
    want: { notes },
    quotable
  })
  if (shown.notes !== notes) {
    throw new CheckpointFailure(
      `The transaction details show the notes ${quotedShown(
        shown.notes,
        quotable
      )} after "${notes}" was saved; near the tiles it saw ${
        shown.near ?? '(nothing)'
      }`
    )
  }
}
