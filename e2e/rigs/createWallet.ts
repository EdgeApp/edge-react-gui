import type { EdgeE2eContext } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  type HierarchyNode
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

/**
 * The input and the clear icon of a field the app gives no `testID`: the
 * create list's search, and both fields of the import scene.
 */
const FIELD_INPUT = 'undefined.textInput'
const FIELD_CLEAR = 'undefined.clearIcon'

/** What every row of the create list has its id start with. */
const ROW_PREFIX = 'createWalletRow.'

/** A button the completion scene shows after an import, and after nothing else. */
const MIGRATE = 'Migrate'
/** How the import scene's text starts, which no tap of it does anything to. */
const IMPORT_TEXT = 'Enter your private seed'
/** The title of the import scene's modal for a key some chain refused. */
const IMPORT_FAILED = 'Import Key Failed'

/** Exactly "Next": a phone finds a text inside a longer one, such as a seed. */
export const NEXT_BUTTON = { text: '^Next$' }

/** What one search of the create list is to pick. */
export interface AssetGroup {
  /** A name a user would type, which puts the group's rows on top. */
  search: string
  /** The rows' create keys, from the top; at most three stay clear of the keyboard. */
  rows: string[]
}

type Placed = ReadElement & { bounds: Bounds }

const isPlaced = (element: ReadElement | undefined): element is Placed =>
  element?.bounds != null

const middle = (element: Placed): number =>
  element.bounds.y + element.bounds.height / 2

/**
 * Whether Next, which floats over the list, takes a tap on the middle of a
 * row. The app has it take touches across the whole screen, and from a sixth
 * of its height above it.
 */
const isCovered = (row: Placed, next: ReadElement | undefined): boolean =>
  isPlaced(next) && middle(row) >= next.bounds.y - next.bounds.height / 6

/** From Assets, opens the list of wallets to create. */
export async function openCreateList(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: 'addButton' })
  // Assets has a search with the same hint, so the field's id says which:
  await device.assertVisible({ id: FIELD_INPUT, timeout: ELEMENT_TIMEOUT_MS })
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
  return [...byId.values()].sort((a, b) => middle(a) - middle(b))
}

/**
 * Picks rows of the create list by searching for them. The field is found
 * once; each search after that is one read, whose bounds every tap uses, as
 * finding an element takes an iPhone a read of its own. A read counts only
 * when the field holds the search and the group's rows are on top, so no tap
 * lands on a row of the list as it was before. A choice outlasts its search.
 *
 * With the keyboard up, a short phone has Next over the third row, so a row
 * that is covered is tapped once the keyboard is away and Next is lower.
 */
export async function selectAssets(
  ctx: EdgeE2eContext,
  groups: AssetGroup[],
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const { now = Date.now } = timing
  const device = ctx.device(role)
  const started = now()
  await tapFirm(device, { id: FIELD_INPUT })
  for (const { search, rows } of groups) {
    const ids = rows.map(key => `${ROW_PREFIX}${key}`)
    await device.inputText({ text: search })
    let held = ''
    let listed: Placed[] = []
    const found = await readScreen(
      device,
      screen => {
        const elements = elementsIn(screen)
        held = elements.find(({ id }) => id === FIELD_INPUT)?.text ?? ''
        listed = listedRows(elements)
        const clear = elements.find(({ id }) => id === FIELD_CLEAR)
        const onTop = ids.every((id, i) => listed[i]?.id === id)
        // The field has the keyboard start each word with a capital:
        const typed = held.toLowerCase() === search.toLowerCase()
        return typed && onTop && isPlaced(clear)
          ? {
              rows: listed.slice(0, ids.length),
              clear,
              next: elements.find(({ id }) => id === 'nextButton')
            }
          : undefined
      },
      { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
    )
    if (found == null) {
      const missing = ids.filter((id, i) => listed[i]?.id !== id)
      throw new CheckpointFailure(
        `The search "${search}" did not put ${
          missing.length === 0 ? 'its rows' : missing.join(', ')
        } on top of the create list; the field held "${held}"`
      )
    }
    const covered = found.rows.filter(row => isCovered(row, found.next))
    for (const row of found.rows) {
      if (!covered.includes(row)) await tapCenter(device, row)
    }
    if (covered.length > 0) {
      await device.hideKeyboard()
      const wanted = covered.map(({ id }) => id)
      const uncovered = await readScreen(
        device,
        screen => {
          const elements = elementsIn(screen)
          const next = elements.find(({ id }) => id === 'nextButton')
          const rows = listedRows(elements).filter(
            row => wanted.includes(row.id) && !isCovered(row, next)
          )
          return rows.length === wanted.length ? rows : undefined
        },
        { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
      )
      if (uncovered == null) {
        throw new CheckpointFailure(
          `The Next button stayed over ${wanted.join(', ')}`
        )
      }
      for (const row of uncovered) await tapCenter(device, row)
    }
    // It empties the field and leaves it the focus, if it has it:
    await tapCenter(device, found.clear)
    if (covered.length > 0) await tapFirm(device, { id: FIELD_INPUT })
  }
  const count = groups.reduce((sum, { rows }) => sum + rows.length, 0)
  ctx.log(
    `create list: ${count} rows picked by ${groups.length} searches in ${
      (now() - started) / 1000
    } s`
  )
}

/** Whether the completion scene's Next is there and enabled. */
const nextEnabled = (elements: ReadElement[]): boolean =>
  elements.some(
    // `nextButton` is the create list's own:
    ({ id, text, enabled }) => text === 'Next' && id !== 'nextButton' && enabled
  )

/**
 * Creates what `selectAssets` picked, and waits for the end: the wallet list
 * for one wallet, and for more the completion scene once every wallet has
 * finished, which its Next shows.
 */
export async function createSelected(
  ctx: EdgeE2eContext,
  opts: { waitMs: number } & ReadTiming,
  role?: string
): Promise<void> {
  const { waitMs, ...timing } = opts
  const { now = Date.now } = timing
  const device = ctx.device(role)
  await tapFirm(device, { id: 'nextButton' })
  await tapFirm(device, { text: 'Create Wallets' })
  const started = now()
  const done = await readScreen(
    device,
    screen => {
      const elements = elementsIn(screen)
      return elements.some(({ id }) => id === 'addButton') ||
        nextEnabled(elements)
        ? true
        : undefined
    },
    { ...timing, limitMs: waitMs }
  )
  if (done == null) {
    throw new CheckpointFailure(
      `The app did not finish creating the wallets within ${waitMs / 1000} s`
    )
  }
  ctx.log(`created in ${(now() - started) / 1000} s`)
}

export interface ImportOptions extends ReadTiming {
  /** Never fund it, and never quote it. */
  seed: string
  birthdayHeight: string
  /** How long every chain may take to try the seed and make its wallet. */
  waitMs: number
}

/**
 * Imports a seed into what `selectAssets` picked, one of which asks for a
 * birthday height, and waits on the completion scene until every wallet has
 * finished.
 *
 * The seed is on the screen from the moment it is typed until the import
 * scene goes. Mason keeps a screenshot of a step that fails, so between the
 * two only the steps that cannot be avoided run, and every wait is a read.
 */
export async function importSelected(
  ctx: EdgeE2eContext,
  opts: ImportOptions,
  role?: string
): Promise<void> {
  const { seed, birthdayHeight, waitMs, ...timing } = opts
  const { now = Date.now } = timing
  const device = ctx.device(role)
  await tapFirm(device, { id: 'nextButton' })
  await tapFirm(device, { text: 'Import Wallets' })

  await typeKeys(device, seed, birthdayHeight, timing)
  await tapFirm(device, NEXT_BUTTON)

  const started = now()
  const ended = await readScreen(
    device,
    screen => {
      const elements = elementsIn(screen)
      if (elements.some(({ text }) => text === MIGRATE)) return { failed: '' }
      const refused = refusalIn(elements, seed)
      return refused == null ? undefined : { failed: refused }
    },
    { ...timing, limitMs: waitMs }
  )
  if (ended == null) {
    throw new CheckpointFailure(
      `The import scene never ended within ${waitMs / 1000} s`
    )
  }
  if (ended.failed !== '') throw new CheckpointFailure(ended.failed)

  const done = await readScreen(
    device,
    screen => (nextEnabled(elementsIn(screen)) ? true : undefined),
    { ...timing, limitMs: Math.max(0, waitMs - (now() - started)) }
  )
  if (done == null) {
    throw new CheckpointFailure(
      `The app did not finish importing the wallets within ${waitMs / 1000} s`
    )
  }
  ctx.log(`imported in ${(now() - started) / 1000} s`)
}

/** The import scene's fields, from the top. */
const fieldsIn = (screen: HierarchyNode): Placed[] =>
  elementsIn(screen)
    .filter(({ id }) => id === FIELD_INPUT)
    .filter(isPlaced)
    .sort((a, b) => middle(a) - middle(b))

/** Types the birthday height and then the seed, and reads both back. */
async function typeKeys(
  device: EdgeDevice,
  seed: string,
  birthdayHeight: string,
  timing: ReadTiming
): Promise<void> {
  const limits = { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  const typeIn = async (at: number, texts: string[]): Promise<void> => {
    const field = await readScreen(
      device,
      screen => {
        const fields = fieldsIn(screen)
        return fields.length === 2 ? fields[at] : undefined
      },
      limits
    )
    if (field == null) {
      throw new CheckpointFailure(
        'The import scene did not show a field for the key and one for the birthday height'
      )
    }
    await tapCenter(device, field)
    for (const text of texts) await device.inputText({ text })
  }
  // The seed last, so that the fewest steps run while it shows. An iPhone
  // drops digits from a number field when they come in one step:
  await typeIn(1, Array.from(birthdayHeight))
  await typeIn(0, [seed])

  // The keyboard covers Next, and an iPhone's has no key that puts it away. A
  // tap on the scene's text does:
  const text = await readScreen(
    device,
    screen =>
      elementsIn(screen)
        .filter(isPlaced)
        .find(({ text }) => text?.startsWith(IMPORT_TEXT) === true),
    limits
  )
  if (text == null) {
    throw new HarnessError('The import scene does not show its text')
  }
  await tapCenter(device, text)

  let differs: string[] = []
  const typed = await readScreen(
    device,
    screen => {
      const [key, height] = fieldsIn(screen)
      differs = [
        ...(key?.text === seed ? [] : ['key']),
        ...(height?.text === birthdayHeight ? [] : ['birthday height'])
      ]
      return differs.length === 0 ? true : undefined
    },
    limits
  )
  if (typed == null) {
    throw new HarnessError(
      `The import scene's ${differs.join(
        ' and '
      )} field does not hold what was typed`
    )
  }
}

/**
 * What the "Import Key Failed" modal says, or undefined when it does not
 * show. Its message names the chains. The scene behind it still holds the
 * seed, which is left out.
 */
function refusalIn(elements: ReadElement[], seed: string): string | undefined {
  const texts = elements
    .map(({ text }) => text ?? '')
    .filter(text => text !== '' && !text.includes(seed))
  const at = texts.indexOf(IMPORT_FAILED)
  return at < 0 ? undefined : texts.slice(at, at + 2).join(': ')
}
