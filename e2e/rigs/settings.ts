import type { EdgeE2eContext } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  type HierarchyNode,
  hierarchyTexts
} from '../core/device'
import { CheckpointFailure, HarnessError } from '../core/result'
import { goBack } from './navigation'
import { tapFirm } from './tap'
import { walletRowId } from './walletList'

type Bounds = NonNullable<HierarchyNode['bounds']>

/**
 * How long a scene is read and scrolled for a row. One read of a long scene
 * takes an iPhone about 13 s.
 */
const ROW_WAIT_MS = 120000
/** How long an element of another scene may take to show. */
const ELEMENT_WAIT_MS = 2 * ELEMENT_TIMEOUT_MS
/** How long a switch may take to show its change: its row spins while the change is saved. */
const SWITCH_WAIT_MS = 60000
const SWITCH_RETRY_MS = 1000
/** How long a scroll's drag takes. */
const SCROLL_MS = 600
/** How far a list goes for such a drag, over the finger's own way: it coasts on. */
const SCROLL_COAST = 1.2
/**
 * How long a scene may take to come to rest. Android never sees the
 * auto-logout modal at rest, and would wait 15 s for it each time.
 */
const SETTLE_MS = 4000
/** How long the wheel's drag takes: slow enough not to set it spinning. */
const WHEEL_DRAG_MS = 1000

/** The title of the auto-logout modal, above its two wheels. */
const WHEEL_TITLE = 'Set Auto Logoff time'
/** Its button, under them. */
const WHEEL_SAVE = 'Save'

const middle = (bounds: Bounds): number => bounds.y + bounds.height / 2

/** The bounds of every element that passes, depth first. */
function boundsOf(
  node: HierarchyNode,
  passes: (node: HierarchyNode) => boolean
): Bounds[] {
  return [
    ...(node.bounds != null && passes(node) ? [node.bounds] : []),
    ...(node.children ?? []).flatMap(child => boundsOf(child, passes))
  ]
}

async function screenOf(
  device: EdgeDevice
): Promise<{ width: number; height: number }> {
  const screen = await device.screenSize()
  if (screen == null) {
    throw new HarnessError('The phone did not say how large its screen is')
  }
  return screen
}

/**
 * Reads the hierarchy until it holds something: one read, where waiting for
 * the element and then reading the hierarchy would be two, of 7 s or more
 * each on an iPhone.
 */
async function hierarchyWith(
  device: EdgeDevice,
  what: string,
  holds: (tree: HierarchyNode) => unknown
): Promise<HierarchyNode> {
  const deadline = Date.now() + ELEMENT_WAIT_MS
  while (Date.now() < deadline) {
    const tree = await device.hierarchy()
    if (holds(tree) != null) return tree
  }
  throw new CheckpointFailure(
    `"${what}" did not show within ${ELEMENT_WAIT_MS / 1000} s`
  )
}

/**
 * Where a row's label is, by its whole text. An iPhone lists the closed side
 * menu too, whose items repeat some labels, to the right of the screen, so a
 * label there is not the row's. It also lists the rows above and below the
 * screen, so the answer may lie outside it.
 */
const labelIn = (
  tree: HierarchyNode,
  label: string,
  width: number
): Bounds | undefined =>
  boundsOf(tree, node => node.text === label).find(({ x }) => x < width)

/**
 * The last read of the scene in front, which steps that follow each other on
 * one scene share: each starts from it, where a read of its own would take an
 * iPhone 7 s to 15 s more, and leaves its own last read there. A tap or a
 * scroll empties it, since what it says is then no longer so.
 */
export interface SceneRead {
  tree?: HierarchyNode
}

export interface RowOptions {
  /** Which way to scroll for a row the hierarchy does not list; down by default. */
  direction?: 'DOWN' | 'UP'
  /**
   * The row is an asset or an exchange, which the build's configuration
   * turns on, so a scene without it is the setup's fault and not the app's.
   */
  fromBuild?: boolean
  /** Scroll the row clear of what can cover it before reading it, for a checkpoint of it. */
  clear?: boolean
  /** The read this step shares with those before and after it on the scene. */
  last?: SceneRead
}

/** A row's label, as one read of the hierarchy has it. */
interface FoundRow {
  label: Bounds
  /** Whether a tap on the label reaches it, with nothing of Edge's or the phone's over it. */
  clear: boolean
  tree: HierarchyNode
  width: number
}

/**
 * Reads a settings scene, scrolling it, until `read` answers about the row
 * with this label, and answers that.
 *
 * Not with `scrollUntilVisible`: it stops as soon as the row is on screen,
 * where Edge's header can lie over it and take the tap, and it reads the
 * whole scene after each short scroll, which took an iPhone 100 s for one
 * row of Privacy Settings. An iPhone lists the rows off the screen, so one
 * read says how far to scroll.
 */
async function findRow<T>(
  device: EdgeDevice,
  text: string,
  {
    direction = 'DOWN',
    fromBuild = false,
    clear: mustClear,
    last = {}
  }: RowOptions,
  read: (row: FoundRow) => T | undefined
): Promise<T> {
  const { width, height } = await screenOf(device)
  const deadline = Date.now() + ROW_WAIT_MS
  for (
    let tree = last.tree ?? (await device.hierarchy());
    Date.now() < deadline;
    tree = await device.hierarchy()
  ) {
    last.tree = tree
    const back = findInHierarchy(tree, { id: 'chevronBack' })?.bounds
    // Every settings scene has one, so a scene without it is still opening:
    if (back == null) continue
    // Edge's header reaches about a chevron's height below its chevron, and
    // the phone's own bar covers the foot of the screen:
    const top = back.y + back.height * 2.5
    const foot = height * 0.85
    const label = labelIn(tree, text, width)
    if (label != null) {
      const clear = middle(label) > top && middle(label) < foot
      if (clear || mustClear !== true) {
        const answer = read({ label, clear, tree, width })
        if (answer != null) return answer
      }
    }

    const room = (foot - top) * 0.8
    const center = (top + foot) / 2
    const away =
      label != null
        ? middle(label) - center
        : direction === 'DOWN'
        ? room
        : -room
    const x = Math.round(width / 2)
    last.tree = undefined
    for (let left = Math.abs(away); left > 0; left -= room * SCROLL_COAST) {
      const half = (Math.sign(away) * Math.min(left / SCROLL_COAST, room)) / 2
      await device.swipe({
        start: `${x}, ${Math.round(center + half)}`,
        end: `${x}, ${Math.round(center - half)}`,
        duration: SCROLL_MS
      })
    }
    await device.waitForAnimationToEnd({ timeout: SETTLE_MS })
  }
  const message = `No row "${text}" on the scene within ${ROW_WAIT_MS / 1000} s`
  throw fromBuild
    ? new HarnessError(
        `${message}: the build's configuration leaves it out, or the scroll never reached it`
      )
    : new CheckpointFailure(message)
}

/** On a settings scene, scrolls to the row with this label and taps it, and waits for what it opens. */
export async function openSettingsRow(
  device: EdgeDevice,
  label: string,
  options: RowOptions = {}
): Promise<void> {
  await tapSettingsRow(device, label, options)
  await device.waitForAnimationToEnd({ timeout: SETTLE_MS })
}

/**
 * The same, without the wait: for a row that opens something of the phone's
 * own, over or in front of the app. An iPhone takes 40 s to say that the app
 * behind its prompt is at rest, and the next step waits for its own element.
 */
export async function tapSettingsRow(
  device: EdgeDevice,
  label: string,
  options: RowOptions = {}
): Promise<void> {
  const { bounds } = await findRow(device, label, options, row =>
    row.clear ? { bounds: row.label } : undefined
  )
  await device.tapOn({
    point: `${Math.round(bounds.x + bounds.width / 2)}, ${Math.round(
      bounds.y + bounds.height / 2
    )}`
  })
  if (options.last != null) options.last.tree = undefined
}

/**
 * Whether the switch on a row is on; undefined when the row shows none.
 * Android's has `checked`. An iPhone's has the text `1` or `0`, and no
 * `checked`.
 */
function switchOn(
  text: string,
  label: Bounds,
  tree: HierarchyNode
): boolean | undefined {
  const states: Array<boolean | undefined> = []
  const walk = (node: HierarchyNode): void => {
    const { bounds } = node
    if (
      node.type === 'Switch' &&
      bounds != null &&
      bounds.y < label.y + label.height &&
      label.y < bounds.y + bounds.height
    ) {
      states.push(
        node.checked ??
          (node.text === '1' ? true : node.text === '0' ? false : undefined)
      )
    }
    for (const child of node.children ?? []) walk(child)
  }
  walk(tree)
  if (states.length === 0) return undefined
  const [state] = states
  if (state == null) {
    throw new HarnessError(
      `The switch of "${text}" says neither that it is on nor that it is off`
    )
  }
  return state
}

/** The same, for a row that must have one: a switch that cannot be read is never taken as off. */
function requireSwitch(text: string, { label, tree }: FoundRow): boolean {
  const on = switchOn(text, label, tree)
  if (on == null) {
    throw new HarnessError(`The row "${text}" has no switch to read`)
  }
  return on
}

/**
 * Puts the switch of the row with this label on or off, or, without `on`,
 * over to its other state, and waits until it shows that, which it does once
 * the app has saved the change. It does not tap a switch that is right
 * already. Answers whether the switch was on before.
 */
export async function setSwitch(
  device: EdgeDevice,
  label: string,
  on?: boolean,
  options: RowOptions = {}
): Promise<boolean> {
  const { was, bounds } = await findRow(device, label, options, row => {
    const was = requireSwitch(label, row)
    if (was === on) return { was, bounds: undefined }
    return row.clear ? { was, bounds: row.label } : undefined
  })
  if (bounds != null) {
    await device.tapOn({
      point: `${Math.round(bounds.x + bounds.width / 2)}, ${Math.round(
        bounds.y + bounds.height / 2
      )}`
    })
    await waitForSwitch(device, label, !was, options.last)
  }
  return was
}

/**
 * Waits for a tapped switch, on screen, to show its new state, and leaves the
 * read that has it in `last`.
 */
export async function waitForSwitch(
  device: EdgeDevice,
  text: string,
  on: boolean,
  last: SceneRead = {}
): Promise<void> {
  const { width } = await screenOf(device)
  last.tree = undefined
  const deadline = Date.now() + SWITCH_WAIT_MS
  while (Date.now() < deadline) {
    const tree = await device.hierarchy()
    const label = labelIn(tree, text, width)
    // An iPhone may leave the switch out while its row spins:
    if (label != null && switchOn(text, label, tree) === on) {
      last.tree = tree
      return
    }
    await new Promise(resolve => setTimeout(resolve, SWITCH_RETRY_MS))
  }
  throw new CheckpointFailure(
    `"${text}" did not turn ${on ? 'on' : 'off'} within ${
      SWITCH_WAIT_MS / 1000
    } s of a tap`
  )
}

/** The text to the right of a row's label, such as the currency's code. */
function requireValue(text: string, { label, tree, width }: FoundRow): string {
  const values = new Set<string>()
  const walk = (node: HierarchyNode): void => {
    const { bounds } = node
    // Between the label's end and the screen's, where an iPhone lists the
    // closed side menu, and no taller than a row, as its scroll bars are:
    if (
      bounds != null &&
      node.text != null &&
      node.text !== '' &&
      bounds.x >= label.x + label.width &&
      bounds.x < width &&
      bounds.height < 2 * label.height &&
      middle(bounds) > label.y &&
      middle(bounds) < label.y + label.height
    ) {
      values.add(node.text)
    }
    for (const child of node.children ?? []) walk(child)
  }
  walk(tree)
  const [value] = values
  if (value == null || values.size > 1) {
    throw new HarnessError(
      `The row "${text}" shows ${values.size} values, not one`
    )
  }
  return value
}

/** What a row of a settings scene shows beside its label. */
export interface RowToRead {
  label: string
  shows: 'switch' | 'value'
}

/**
 * Reads several rows of one settings scene, in the scene's order: a switch
 * as whether it is on, a value as its text. An iPhone lists every row at
 * once but takes 7 s to 15 s to do it, so a read of the hierarchy answers
 * for every row it holds, and the next read is for a row it does not.
 */
export async function readRows(
  device: EdgeDevice,
  rows: RowToRead[],
  options: RowOptions = {}
): Promise<Array<boolean | string>> {
  const out: Array<boolean | string> = []
  const shared = { ...options, last: options.last ?? {} }
  for (const { label, shows } of rows) {
    out.push(
      await findRow(device, label, shared, row =>
        shows === 'switch'
          ? requireSwitch(label, row)
          : requireValue(label, row)
      )
    )
  }
  return out
}

/**
 * Whether the scene comes to show this text on the screen, with `gone`
 * nowhere: on a scene that a list was open over, `gone` is a text of the
 * list, so that the answer is the scene's own. Leaves the read that has it
 * in `last`.
 */
export async function showsText(
  device: EdgeDevice,
  text: string,
  { gone, last = {} }: { gone?: string; last?: SceneRead } = {}
): Promise<boolean> {
  const { width, height } = await screenOf(device)
  last.tree = undefined
  const deadline = Date.now() + ELEMENT_WAIT_MS
  while (Date.now() < deadline) {
    const tree = await device.hierarchy()
    const label = labelIn(tree, text, width)
    if (
      label != null &&
      middle(label) > 0 &&
      middle(label) < height &&
      (gone == null || labelIn(tree, gone, width) == null)
    ) {
      last.tree = tree
      return true
    }
  }
  return false
}

/**
 * Turns the number wheel of the auto-logout modal a few rows on, by a drag
 * up its middle. The wheel is drawn, with no text on Android, so the drag is
 * placed by what is around it: the left half of the modal, between its title
 * and its Save button.
 */
export async function dragWheel(device: EdgeDevice): Promise<void> {
  const { width } = await screenOf(device)
  const tree = await hierarchyWith(device, WHEEL_SAVE, node =>
    findInHierarchy(node, { text: WHEEL_SAVE })
  )
  const title = findInHierarchy(tree, { text: WHEEL_TITLE })?.bounds
  const save = findInHierarchy(tree, { text: WHEEL_SAVE })?.bounds
  if (title == null || save == null) {
    throw new HarnessError(
      'The hierarchy gives no bounds for the auto-logout modal'
    )
  }
  const top = title.y + title.height
  const center = (top + save.y) / 2
  const half = (save.y - top) / 8
  const x = Math.round(width / 4)
  await device.swipe({
    start: `${x}, ${Math.round(center + half)}`,
    end: `${x}, ${Math.round(center - half)}`,
    duration: WHEEL_DRAG_MS
  })
  await device.waitForAnimationToEnd({ timeout: SETTLE_MS })
}

/**
 * On Asset Settings, opens an asset's page, chooses the denomination with
 * this name there, and goes back. The page marks the chosen row by its icon
 * alone, so `readWalletSymbols` is what checks the choice.
 */
export async function chooseDenomination(
  ctx: EdgeE2eContext,
  asset: string,
  denomination: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await openSettingsRow(device, asset, { fromBuild: true })
  await tapFirm(device, { text: ` - ${denomination}` })
  await device.waitForAnimationToEnd({ timeout: SETTLE_MS })
  await goBack(ctx, role)
}

/** A wallet as the wallet list names it. */
export interface NamedWallet {
  name: string
  code: string
}

/**
 * On the wallet list, reads the symbol each wallet's row draws before its
 * crypto amount: `₿` of `₿ 0`. An iPhone's row is one label that joins its
 * texts, and Android's has each text by itself as well.
 */
export async function readWalletSymbols(
  device: EdgeDevice,
  wallets: NamedWallet[]
): Promise<string[]> {
  const ids = wallets.map(({ name, code }) => walletRowId(name, code))
  const rowsIn = (tree: HierarchyNode): HierarchyNode[] =>
    ids
      .map(id => findInHierarchy(tree, { id }))
      .filter((row): row is HierarchyNode => row != null)
  // A row has its asset's own name until the wallet's name is synced:
  const tree = await hierarchyWith(device, ids.join('" or "'), tree =>
    rowsIn(tree).length === ids.length ? tree : undefined
  )
  return rowsIn(tree).map((row, i) => {
    const symbols = new Set(
      hierarchyTexts(row)
        .flatMap(text => text.split(', '))
        .map(text => /^(\S+) [\d.,]+$/.exec(text)?.[1])
        .filter(symbol => symbol != null)
    )
    const [symbol] = symbols
    if (symbol == null || symbols.size > 1) {
      throw new HarnessError(
        `The row ${ids[i]} shows ${symbols.size} crypto amounts with a symbol, not one`
      )
    }
    return symbol
  })
}

/** From Settings, switches the account's currency, back to Settings. */
export async function chooseDefaultFiat(
  ctx: EdgeE2eContext,
  code: string,
  name: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await openSettingsRow(device, 'Default Currency', { direction: 'UP' })
  await tapFirm(device, { text: 'Choose a fiat currency' })
  // Typing the code and tapping the row's name keeps the tap off the search
  // field's own text. Choosing a row returns to Settings:
  await device.inputText({ text: code })
  await tapFirm(device, { text: name })
  await device.waitForAnimationToEnd({ timeout: SETTLE_MS })
}
