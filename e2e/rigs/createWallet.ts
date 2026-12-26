import type { EdgeE2eContext } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  type HierarchyNode,
  isCommandFailure
} from '../core/device'
import { CheckpointFailure, HarnessError } from '../core/result'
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
  switchOn
} from './readHierarchy'
import { tapCenter, tapFirm } from './tap'

/**
 * The input and the clear icon of a field the app gives no `testID`: the
 * create list's search, and both fields of the import scene.
 */
const FIELD_INPUT = 'undefined.textInput'
const FIELD_CLEAR = 'undefined.clearIcon'
/** What an iPhone's read calls a field of one line and one of more. */
const IOS_FIELDS = ['TextField', 'TextView']
const CREATE_LIST_TITLE = 'Choose Wallets to Add'

/**
 * Whether an element is one of those fields. An iPhone loses the id of a field
 * that had other lines the last time: React Native makes a new input in the
 * view it uses again, and names it only if its `testID` changed, which between
 * these two scenes it does not. So from the second list on, a field there may
 * have no id. Android keeps it, and calls every text a `TextView`.
 */
const isField =
  (platform: string) =>
  ({ id = '', type = '' }: ReadElement): boolean =>
    id === FIELD_INPUT ||
    (platform === 'ios' && id === '' && IOS_FIELDS.includes(type))

/** What every row of the create list has its id start with. */
const ROW_PREFIX = 'createWalletRow.'

/** A button the completion scene shows after an import, and after nothing else. */
const MIGRATE = 'Migrate'
/** How the import scene's text starts; a tap on it only puts the keyboard away. */
const IMPORT_TEXT = 'Enter your private seed'
/** The title of the app's modals for a chain that cannot be, or was not, imported. */
const IMPORT_FAILED = 'Import Key Failed'

/** Exactly "Next": a phone finds a text inside a longer one, such as a seed. */
export const NEXT_BUTTON = { text: '^Next$' }

/** What one search of the create list is to pick. */
export interface AssetGroup {
  /** A name a user would type, which puts the group's rows on top. */
  search: string
  /** The rows' create keys, from the top; at most three stay clear of the keyboard. */
  rows: string[]
  /**
   * Those of them the list has only when the build's configuration turns their
   * plugin on, and nothing before this checked that it does.
   */
  fromBuild?: string[]
}

type Placed = ReadElement & { bounds: Bounds }

const isPlaced = (element: ReadElement | undefined): element is Placed =>
  element?.bounds != null

/**
 * Whether Next, which floats over the list, takes a tap on the middle of a
 * row. The app has it take touches across the whole screen, and from a sixth
 * of its height above it.
 */
const isCovered = (row: Placed, next: ReadElement | undefined): boolean =>
  isPlaced(next) && middle(row.bounds) >= next.bounds.y - next.bounds.height / 6

/** From Assets, opens the list of wallets to create. */
export async function openCreateList(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: 'addButton' })
  // Not the search field, whose id an iPhone may lack (`isField`):
  await device.assertVisible({
    text: CREATE_LIST_TITLE,
    timeout: ELEMENT_TIMEOUT_MS
  })
}

/**
 * Puts the cursor in the create list's search. An iPhone's read has the field
 * while the list still slides in, so the tap waits until a read has it where
 * the last read that had it did.
 */
async function focusSearch(
  ctx: EdgeE2eContext,
  role: string | undefined,
  limits: ReadTiming & { limitMs: number }
): Promise<void> {
  const device = ctx.device(role)
  const platform = ctx.platform(role)
  if (platform === 'android') {
    await tapFirm(device, { id: FIELD_INPUT })
    return
  }
  let seen: Placed | undefined
  const field = await readScreen(
    device,
    screen => {
      const before = seen
      const shown = elementsIn(screen).filter(isPlaced).find(isField(platform))
      if (shown == null) return undefined
      seen = shown
      return before != null && samePlace(before.bounds, shown.bounds)
        ? shown
        : undefined
    },
    limits
  )
  if (field == null) {
    throw new CheckpointFailure(
      seen == null
        ? 'The create list did not show its search field'
        : "The create list's search field never came to rest, so nothing was typed"
    )
  }
  await tapCenter(device, field)
}

/** The create list's rows in one read, from the top. */
function listedRows(elements: ReadElement[]): Placed[] {
  const byId = new Map<string, Placed>()
  for (const element of elements) {
    const { id = '' } = element
    if (id.startsWith(ROW_PREFIX) && !byId.has(id) && isPlaced(element)) {
      byId.set(id, element)
    }
  }
  return [...byId.values()].sort((a, b) => middle(a.bounds) - middle(b.bounds))
}

/** Whose fault a row that was tapped and not picked is, which no read says. */
const LOST_TAP =
  "the phone lost the tap or the app's list did, which cannot be told apart here"

/** How many rows the first group may have, as the app shows no Next yet. */
const ROWS_BEFORE_NEXT = 2

/**
 * Picks rows of the create list by searching for them. The field is found
 * once. For a group with no covered row, each search after that is one read,
 * whose bounds every tap uses, as finding an element takes an iPhone a read of
 * its own. A read counts only when the field holds the search and the group's
 * rows are on top, so no tap lands on a row of the list as it was before. A
 * choice outlasts its search.
 *
 * With the keyboard up, a short phone has Next over the third row. A row that
 * is covered is tapped once the keyboard is away and Next is lower, which
 * takes one more read, and one more find of the field. The app shows Next only
 * once something is picked, so the first group must not have a third row.
 *
 * Android then shows each row's switch, and one more read, of half a second,
 * checks that every row was picked. An iPhone joins a row into one element
 * without its switch, and a read takes it ten seconds: there `createSelected`
 * and `importSelected` find the picked wallets in a read they make anyway, and
 * a caller that goes on without them calls `requirePicked`.
 */
export async function selectAssets(
  ctx: EdgeE2eContext,
  groups: AssetGroup[],
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const { now = Date.now } = timing
  const device = ctx.device(role)
  const limits = { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  const started = now()
  const isSearch = isField(ctx.platform(role))
  await focusSearch(ctx, role, limits)
  let tapped = 0
  for (const { search, rows, fromBuild = [] } of groups) {
    const ids = rows.map(key => `${ROW_PREFIX}${key}`)
    await device.inputText({ text: search })
    let held: string | undefined
    let listed: Placed[] = []
    const found = await readScreen(
      device,
      screen => {
        const elements = elementsIn(screen)
        const field = elements.find(isSearch)
        held = field == null ? undefined : field.text ?? ''
        listed = listedRows(elements)
        const clear = elements.find(({ id }) => id === FIELD_CLEAR)
        const onTop = ids.every((id, i) => listed[i]?.id === id)
        return isTyped(held, search) && onTop && isPlaced(clear)
          ? {
              rows: listed.slice(0, ids.length),
              clear,
              next: elements.find(({ id }) => id === 'nextButton')
            }
          : undefined
      },
      limits
    )
    if (found == null) {
      const absent = rows.filter(
        key => !listed.some(({ id }) => id === `${ROW_PREFIX}${key}`)
      )
      if (
        isTyped(held, search) &&
        absent.length > 0 &&
        absent.every(key => fromBuild.includes(key))
      ) {
        throw new HarnessError(
          `The search "${search}" shows no ${absent.join(
            ', '
          )}, whose plugin only the build's configuration turns on (corePlugins in config.json): turn it on there. If it is on, the app's list lost the row`
        )
      }
      const missing = ids.filter((id, i) => listed[i]?.id !== id)
      throw new CheckpointFailure(
        `The search "${search}" did not put ${
          missing.length === 0 ? 'its rows' : missing.join(', ')
        } on top of the create list; ${fieldSaid(held, search)}`
      )
    }
    if (tapped === 0 && rows.length > ROWS_BEFORE_NEXT) {
      throw new HarnessError(
        `The search "${search}" has ${rows.length} rows, and Next could come up over the last once the first is picked: pick a group of ${ROWS_BEFORE_NEXT} at most first`
      )
    }
    tapped += rows.length
    let { clear } = found
    const covered = found.rows.filter(row => isCovered(row, found.next))
    for (const row of found.rows) {
      if (!covered.includes(row)) await tapCenter(device, row)
    }
    if (covered.length > 0) {
      await device.hideKeyboard()
      const wanted = covered.map(({ id }) => id)
      let absent: typeof wanted = []
      let under: typeof wanted = []
      const uncovered = await readScreen(
        device,
        screen => {
          const elements = elementsIn(screen)
          const next = elements.find(({ id }) => id === 'nextButton')
          const rows = listedRows(elements).filter(({ id }) =>
            wanted.includes(id)
          )
          absent = wanted.filter(id => !rows.some(row => row.id === id))
          under = rows.filter(row => isCovered(row, next)).map(({ id }) => id)
          const clear = elements.find(({ id }) => id === FIELD_CLEAR)
          return absent.length === 0 && under.length === 0 && isPlaced(clear)
            ? { rows, clear }
            : undefined
        },
        limits
      )
      if (uncovered == null) {
        const wrong = [
          ...(absent.length === 0
            ? []
            : [
                `The create list no longer shows ${absent.join(
                  ', '
                )} once the keyboard was put away`
              ]),
          ...(under.length === 0
            ? []
            : [`The Next button stayed over ${under.join(', ')}`])
        ]
        throw new CheckpointFailure(
          wrong.length === 0
            ? `The search "${search}" lost its clear icon with the keyboard`
            : wrong.join('; ')
        )
      }
      for (const row of uncovered.rows) await tapCenter(device, row)
      // An iPhone's field has a Cancel button beside it only while it has the
      // focus, which went with the keyboard, so the icon has moved:
      clear = uncovered.clear
    }
    if (ctx.platform(role) === 'android') {
      await requireSwitchedOn(device, ids, limits)
    }
    // It empties the field and leaves it the focus, if it has it:
    await tapCenter(device, clear)
    if (covered.length > 0) await focusSearch(ctx, role, limits)
  }
  ctx.log(
    `create list: ${tapped} rows tapped by ${groups.length} searches in ${
      (now() - started) / 1000
    } s`
  )
}

/** Waits until the switch of each of these rows is on, as one read shows them. */
async function requireSwitchedOn(
  device: EdgeDevice,
  ids: string[],
  limits: ReadTiming & { limitMs: number }
): Promise<void> {
  let gone: string[] = []
  let off: string[] = []
  const picked = await readScreen(
    device,
    screen => {
      const rows = listedRows(elementsIn(screen))
      gone = ids.filter(id => !rows.some(row => row.id === id))
      off = ids.filter(id => {
        const row = rows.find(row => row.id === id)
        return row != null && switchOn(id, row.bounds, screen) !== true
      })
      return gone.length === 0 && off.length === 0 ? true : undefined
    },
    limits
  )
  if (picked == null) {
    // A row that is gone says nothing about its tap: the app may have left the
    // list, or crashed.
    throw new CheckpointFailure(
      [
        ...(gone.length === 0
          ? []
          : [`The create list no longer shows ${gone.join(', ')} after a tap`]),
        ...(off.length === 0
          ? []
          : [
              `The create list does not show ${off.join(
                ', '
              )} switched on after a tap: ${LOST_TAP}`
            ])
      ].join('; ')
    )
  }
}

/** How often an iPhone's list of wallets to create is read for one it lacks. */
const PICKED_LOOKS = 4

/**
 * How many rows of a list of wallets to create have a name. A row is an
 * element with the name among the texts it joins, or the element inside that
 * holds the name alone: both have the same place.
 */
function rowsNamed(elements: ReadElement[], name: string): number {
  const places = elements
    .filter(({ text }) => text?.split(', ').includes(name) === true)
    .filter(isPlaced)
    .map(({ bounds }) => bounds)
    .sort((a, b) => (a.y === b.y ? b.height - a.height : a.y - b.y))
  let rows = 0
  let foot = -Infinity
  for (const bounds of places) {
    if (middle(bounds) < foot) continue
    foot = bounds.y + bounds.height
    ++rows
  }
  return rows
}

/**
 * Checks, on an iPhone, that the app's list of wallets to create has every
 * name, which it has only for a row that was picked. `read` is a read of that
 * list that the caller has already made. An iPhone lists the rows off the
 * screen too, so it is the only one, unless a name is missing: then the list
 * is scrolled and read again before that is a failure. Android's
 * `selectAssets` has checked it by then.
 */
export async function requirePicked(
  ctx: EdgeE2eContext,
  names: string[],
  role?: string,
  read?: ReadElement[]
): Promise<void> {
  if (ctx.platform(role) !== 'ios') return
  const device = ctx.device(role)
  // The most rows any one read had of each name, since two may share one:
  const most = new Map<string, number>()
  let missing = names
  for (let look = 0; look < PICKED_LOOKS; ++look) {
    if (look > 0) await device.scroll({ direction: 'DOWN' })
    const elements =
      look === 0 && read != null ? read : elementsIn(await device.hierarchy())
    for (const name of new Set(names)) {
      most.set(name, Math.max(most.get(name) ?? 0, rowsNamed(elements, name)))
    }
    missing = names.filter((name, i) => {
      const before = names.slice(0, i).filter(other => other === name).length
      return before >= (most.get(name) ?? 0)
    })
    if (missing.length === 0) return
  }
  throw new CheckpointFailure(
    `Rows of the create list were tapped, and ${missing.join(
      ', '
    )} is not among the wallets to create: ${LOST_TAP}`
  )
}

/** Goes on from the create list, whose Next shows only once a row is picked. */
export async function leaveCreateList(device: EdgeDevice): Promise<void> {
  try {
    await tapFirm(device, { id: 'nextButton' })
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    throw new CheckpointFailure(
      `The create list's Next could not be tapped. If it did not show, no row was picked: ${LOST_TAP}`
    )
  }
}

/**
 * Whether the completion scene's Next is there and enabled. `nextButton` is
 * the create list's own, whose label Android lists as an element inside it, so
 * nothing in it counts.
 */
function nextEnabled({ children = [], ...node }: HierarchyNode): boolean {
  if (node.id === 'nextButton' || node.enabled === false) return false
  return node.text === 'Next' || children.some(nextEnabled)
}

export interface CreateOptions extends ReadTiming {
  /** What the app calls each wallet that was picked. */
  names: string[]
  /** How long creating them all may take. */
  waitMs: number
}

/**
 * Creates what `selectAssets` picked, and waits for the end: the wallet list
 * for one wallet, and for more the completion scene once every wallet has
 * finished, which its Next shows.
 *
 * A wallet that failed has finished too, as an error on its row. So the
 * wallets need not exist when this returns: the caller proves them, with its
 * checkpoint and the peer.
 */
export async function createSelected(
  ctx: EdgeE2eContext,
  opts: CreateOptions,
  role?: string
): Promise<void> {
  const { names, waitMs, ...timing } = opts
  const { now = Date.now } = timing
  const device = ctx.device(role)
  await leaveCreateList(device)
  await tapFirm(device, { text: 'Create Wallets' })
  const started = now()
  const done = await readScreen(
    device,
    screen => {
      const elements = elementsIn(screen)
      if (elements.some(({ id }) => id === 'addButton')) return { rows: [] }
      return nextEnabled(screen) ? { rows: elements } : undefined
    },
    { ...timing, limitMs: waitMs }
  )
  if (done == null) {
    throw new CheckpointFailure(
      `The app did not finish creating the wallets within ${waitMs / 1000} s`
    )
  }
  ctx.log(`creation ended after ${(now() - started) / 1000} s`)
  if (done.rows.length > 0) await requirePicked(ctx, names, role, done.rows)
  else if (names.length > 1) {
    throw new CheckpointFailure(
      `The app went back to the wallet list as after one wallet, with ${
        names.length
      } rows tapped (${names.join(', ')}): ${LOST_TAP}`
    )
  }
}

export interface ImportOptions extends CreateOptions {
  /** The seed or the private key. Never fund it, and never quote it. */
  importText: string
  /** Given when one of the picked assets asks for it, and only then. */
  birthdayHeight?: string
}

/**
 * Imports a seed or a private key into what `selectAssets` picked, and waits
 * on the completion scene until every wallet has finished. As in
 * `createSelected`, one that failed has finished too, so the caller proves
 * that the wallets exist.
 *
 * The text is on the screen from the moment it is typed until the import
 * scene goes. The spec declares `showsKeys: true`, without which Mason keeps
 * a screenshot and a hierarchy of a step that fails there. Between the two,
 * only the steps that cannot be avoided run, and every wait is a read.
 */
export async function importSelected(
  ctx: EdgeE2eContext,
  opts: ImportOptions,
  role?: string
): Promise<void> {
  const { names, importText, birthdayHeight, waitMs, ...timing } = opts
  const { now = Date.now } = timing
  const device = ctx.device(role)
  await leaveCreateList(device)
  await tapFirm(device, { text: 'Import Wallets' })

  const fieldsIn = fieldsOn(ctx.platform(role))
  await typeKeys(device, fieldsIn, importText, birthdayHeight, timing)
  await tapFirm(device, NEXT_BUTTON)

  const started = now()
  let onScene = true
  const ended = await readScreen(
    device,
    screen => {
      const elements = elementsIn(screen)
      onScene =
        fieldsIn(screen).length === fieldCount(birthdayHeight) ||
        elements.some(isImportText)
      if (elements.some(({ text }) => text === MIGRATE)) return { failed: '' }
      const refused = refusalIn(elements, importText)
      return refused == null ? undefined : { failed: refused }
    },
    { ...timing, limitMs: waitMs }
  )
  if (ended == null) {
    throw new CheckpointFailure(
      onScene
        ? `The import scene never ended within ${waitMs / 1000} s`
        : `The import scene went, and no completion scene with "${MIGRATE}" came within ${
            waitMs / 1000
          } s`
    )
  }
  if (ended.failed !== '') throw new CheckpointFailure(ended.failed)

  const done = await readScreen(
    device,
    screen => (nextEnabled(screen) ? elementsIn(screen) : undefined),
    { ...timing, limitMs: Math.max(0, waitMs - (now() - started)) }
  )
  if (done == null) {
    throw new CheckpointFailure(
      `The app did not finish importing the wallets within ${waitMs / 1000} s`
    )
  }
  ctx.log(`import ended after ${(now() - started) / 1000} s`)
  await requirePicked(ctx, names, role, done)
}

/** The import scene's fields, from the top. */
const fieldsOn =
  (platform: string) =>
  (screen: HierarchyNode): Placed[] =>
    elementsIn(screen)
      .filter(isField(platform))
      .filter(isPlaced)
      .sort((a, b) => middle(a.bounds) - middle(b.bounds))

/** How many it has: the key's, and the height's if an asset asks for one. */
const fieldCount = (birthdayHeight: string | undefined): number =>
  birthdayHeight == null ? 1 : 2

/** Whether an element is the import scene's own text. */
const isImportText = ({ text }: ReadElement): boolean =>
  text?.startsWith(IMPORT_TEXT) === true

/**
 * Types the birthday height, if the scene asks for one, and then the key, and
 * reads back what it typed. The app refuses a chain it cannot import before it
 * opens this scene, so the wait for the fields ends with what that modal says.
 *
 * The fields are in a read while the scene still slides in, so the first tap,
 * on the height's field or without one on the key's, waits until a read has its
 * field where the last read that had it did; a read without the field between
 * the two changes nothing. When the limit passes with one read that had it, or
 * with a last read that lacked it, as after a read that stalled, one more read
 * compares with the last that had it: only two reads that had the field in
 * different places mean it never came to rest. After the height, the key's
 * field needs one read, as the scene has come to rest by the time the height's
 * digits are typed.
 */
async function typeKeys(
  device: EdgeDevice,
  fieldsIn: (screen: HierarchyNode) => Placed[],
  importText: string,
  birthdayHeight: string | undefined,
  timing: ReadTiming
): Promise<void> {
  const limits = { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  const count = fieldCount(birthdayHeight)
  const firstField = birthdayHeight == null ? 'key' : 'birthday height'
  const typeIn = async (
    at: number,
    texts: string[],
    mustRest: boolean
  ): Promise<void> => {
    /** What a read says: the app's refusal, or the field when it has it. */
    const readOf = (
      screen: HierarchyNode
    ): { refused?: string; field?: Placed } => {
      const refused = refusalIn(elementsIn(screen), importText)
      if (refused != null) return { refused }
      const fields = fieldsIn(screen)
      return { field: fields.length === count ? fields[at] : undefined }
    }
    let last: Placed | undefined
    // The last read that had the field, and how many reads did:
    let seen: Placed | undefined
    let seenReads = 0
    let found = await readScreen(
      device,
      screen => {
        const read = readOf(screen)
        if (read.refused != null) return read
        const before = seen
        last = read.field
        if (last == null) return undefined
        seen = last
        ++seenReads
        const rests = before != null && samePlace(before.bounds, last.bounds)
        return rests || !mustRest ? read : undefined
      },
      limits
    )
    if (found == null && seen != null && (seenReads === 1 || last == null)) {
      // A read that outlasts the limit can leave one read with the field, or
      // end on a read without it, which shows no motion either way. One more
      // read tells:
      const read = readOf(await device.hierarchy())
      if (read.refused == null && read.field == null) {
        throw new CheckpointFailure(
          `The import scene's ${firstField} field was seen ${
            seenReads === 1 ? 'once ' : ''
          }and then not again, so nothing was typed`
        )
      }
      const rests =
        read.field != null && samePlace(seen.bounds, read.field.bounds)
      if (read.refused != null || rests) found = read
    }
    if (found?.refused != null) throw new CheckpointFailure(found.refused)
    if (found?.field == null) {
      throw new CheckpointFailure(
        seen == null
          ? birthdayHeight == null
            ? 'The import scene did not show one field, for the key'
            : 'The import scene did not show a field for the key and one for the birthday height'
          : `The import scene's ${firstField} field never came to rest: no read had it where the last read that had it did, so nothing was typed`
      )
    }
    await tapCenter(device, found.field)
    for (const text of texts) await device.inputText({ text })
  }
  // The key last, so that the fewest steps run while it shows. An iPhone
  // drops digits from a number field when they come in one step:
  if (birthdayHeight != null) {
    await typeIn(1, Array.from(birthdayHeight), true)
  }
  await typeIn(0, [importText], birthdayHeight == null)

  // The keyboard covers Next, and an iPhone's has no key that puts it away. A
  // tap on the scene's text does:
  const text = await readScreen(
    device,
    screen => elementsIn(screen).filter(isPlaced).find(isImportText),
    limits
  )
  if (text == null) {
    // It has just shown its fields, so the app left it or crashed:
    throw new CheckpointFailure(
      'The import scene no longer shows its text after the key was typed'
    )
  }
  await tapCenter(device, text)

  let wrong = ''
  const typed = await readScreen(
    device,
    screen => {
      const fields = fieldsIn(screen)
      if (fields.length !== count) {
        wrong = `The import scene no longer shows its ${
          count === 1 ? 'field' : 'two fields'
        } after the key was typed`
        return undefined
      }
      const [key, height] = fields
      const differs = [
        ...(key.text === importText ? [] : ['key']),
        ...(birthdayHeight == null || height.text === birthdayHeight
          ? []
          : ['birthday height'])
      ]
      wrong = `The import scene's ${differs.join(
        ' and '
      )} field does not hold what was typed: ${MISTYPED}`
      return differs.length === 0 ? true : undefined
    },
    limits
  )
  if (typed == null) throw new CheckpointFailure(wrong)
}

/**
 * What an "Import Key Failed" modal says, or undefined when none shows. Its
 * message names the chains, unless every one refused the key: then it asks for
 * another key and names none. The scene behind it may still hold the key,
 * which is left out.
 */
function refusalIn(
  elements: ReadElement[],
  importText: string
): string | undefined {
  const texts = elements
    .map(({ text }) => text ?? '')
    .filter(text => text !== '' && !text.includes(importText))
  const at = texts.indexOf(IMPORT_FAILED)
  return at < 0 ? undefined : texts.slice(at, at + 2).join(': ')
}
