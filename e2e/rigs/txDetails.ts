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
export const CATEGORY_TITLE = 'Category'
export const NOTES_TITLE = 'Notes'

/** The notes modal's field and the button that saves it (`TextInputModal`). */
const NOTES_FIELD = 'textInputModal.textInput'
const NOTES_CLEAR = 'textInputModal.clearIcon'
const SAVE = 'Save'

/** What the details scene shows of a transaction's metadata. */
export interface TxDetails {
  category?: string
  notes?: string
  /** The texts the read saw around both tiles, for a failure's message. */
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
 * the part after the title in a joined label.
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
      .find(({ text }) => !namesTitle(text, title))
    if (next != null) return next.text
  }
  for (const { text } of texts) {
    const value = joinedValue(text, title)
    if (value != null && value !== title) return value
  }
}

/** The most texts a failure quotes from around one tile. */
const NEAR_TEXTS = 3

/**
 * The texts a read shows around the category and notes tiles, for a
 * failure's message: from each title (or a label naming it) the next few
 * texts, each once. These tiles hold no address, and the rest of the scene
 * is left out.
 */
function textsNearTiles(texts: ShownText[]): string {
  const near: string[] = []
  for (const title of [CATEGORY_TITLE, NOTES_TITLE]) {
    const at = texts.findIndex(({ text }) => namesTitle(text, title))
    if (at < 0) {
      near.push(`(no ${title} tile)`)
      continue
    }
    for (const { text } of texts.slice(at, at + NEAR_TEXTS)) {
      const quoted = `"${text}"`
      if (!near.includes(quoted)) near.push(quoted)
    }
  }
  return near.join(', ')
}

/** What one read of the details scene shows, once both tiles are on it. */
function detailsIn(screen: HierarchyNode): TxDetails | undefined {
  const texts = shownTexts(screen)
  const category = tileValue(texts, CATEGORY_TITLE)
  const notes = tileValue(texts, NOTES_TITLE)
  return category == null || notes == null
    ? undefined
    : { category, notes, near: textsNearTiles(texts) }
}

/**
 * Reads the category and notes the details scene shows, once both tiles
 * are on it; with `want`, once they show what it says. Answers what the
 * last read showed, so a caller compares it and names what was there.
 * A scene that never shows both tiles fails.
 */
export async function readTxDetails(
  ctx: EdgeE2eContext,
  role?: string,
  opts: ReadTiming & { want?: TxDetails; limitMs?: number } = {}
): Promise<TxDetails> {
  const { want = {}, limitMs = ELEMENT_TIMEOUT_MS, ...timing } = opts
  let last: TxDetails | undefined
  let seen: ShownText[] = []
  const shown = await readScreen(
    ctx.device(role),
    screen => {
      seen = shownTexts(screen)
      last = detailsIn(screen) ?? last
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
        seen
      )}`
    )
  }
  return last
}

/** Opens the details of the transaction whose row shows this payee. */
export async function openTxRow(
  ctx: EdgeE2eContext,
  payee: string,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: literal(txRowId(payee)) })
  await device.waitForAnimationToEnd({})
  await readTxDetails(ctx, role, timing)
}

/**
 * Writes new notes on the details scene: the notes tile opens its text
 * modal, whose field is emptied and typed into, then Save, once the field
 * holds the notes. The modal's field is multiline, so Enter would add a
 * line: the keyboard is put away instead, since it can cover Save. Returns
 * once the scene shows the notes.
 */
export async function editTxNotes(
  ctx: EdgeE2eContext,
  notes: string,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, buttonNamed(ctx, NOTES_TITLE, role))
  await tapFirm(device, { id: NOTES_FIELD })
  await tapFirm(device, { id: NOTES_CLEAR })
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
  await device.hideKeyboard()
  await tapFirm(device, buttonNamed(ctx, SAVE, role))
  const shown = await readTxDetails(ctx, role, { ...timing, want: { notes } })
  if (shown.notes !== notes) {
    throw new CheckpointFailure(
      `The transaction details show the notes "${
        shown.notes ?? ''
      }" after "${notes}" was saved; near the tiles it saw ${
        shown.near ?? '(nothing)'
      }`
    )
  }
}
