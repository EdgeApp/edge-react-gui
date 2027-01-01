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
import {
  type Bounds,
  middle,
  nodesWhere,
  type PlacedNode,
  screenOf,
  switchOn
} from './readHierarchy'
import { readUntil } from './readUntil'
import { tapCenter, tapFirm } from './tap'
import { type NamedWallet, walletRowId } from './walletList'

/**
 * How long a scene is read and scrolled for a row. One read of a long scene
 * takes an iPhone about 13 s.
 */
const ROW_WAIT_MS = 120000
/** How long an element of another scene may take to show. */
const ELEMENT_WAIT_MS = 2 * ELEMENT_TIMEOUT_MS
/**
 * How long a row may take to show its change, which it does only once the
 * app has saved it, and the pause between looks.
 */
const SAVE_WAIT_MS = 60000
const SAVE_RETRY_MS = 1000
/** How long a saved turn of the unit's wheel may take to show, before it counts as one that moved nothing. */
const TURN_WAIT_MS = 20000
/** How long a scroll's drag takes. */
const SCROLL_MS = 600
/** How far a list goes for such a drag, over the finger's own way: it coasts on. */
const SCROLL_COAST = 1.2
/**
 * How much of the list's part of the screen one drag crosses. With the coast
 * the list then goes just less than that part, so no row is scrolled past
 * between two reads.
 */
const SCROLL_SHARE = 0.8
/**
 * Where Edge's header ends, in chevron heights from the top of its chevron:
 * the chevron, as much again below it, and half of one as a margin.
 */
const HEADER_CHEVRONS = 2.5
/**
 * Where a tap is still clear of the phone's own bar, as a share of the
 * screen's height. Android's three buttons start at 0.94 of a screen 2340
 * pixels high, and what is between is more than a row.
 */
const FOOT = 0.85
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
/** How much of the wheels' height `dragWheel` crosses unless it is told: a few rows. */
const WHEEL_SHARE = 1 / 4

/** The row of Settings that opens the modal and shows the time. */
export const AUTO_LOGOUT_ROW = 'Auto Log Off After'
/** The units of the right wheel, from its top, as the row words them. */
export const LOGOUT_UNITS = {
  seconds: 'Second(s)',
  minutes: 'Minute(s)',
  hours: 'Hour(s)',
  days: 'Day(s)'
}
const UNIT_ROWS = Object.values(LOGOUT_UNITS)
/** Which row of the unit's wheel a time is in, or -1 for a text that is no time. */
const unitRowOf = (text: string | undefined): number =>
  UNIT_ROWS.findIndex(unit => text?.endsWith(` ${unit}`) === true)
/** Whether a text is an auto-logout time, and not what an iPhone names a spinner. */
export const isLogoutTime = (text: string): boolean => unitRowOf(text) >= 0
/**
 * How many times the unit's wheel is turned at most, how far the first turn
 * goes, and what a turn that moved nothing, or went too far, makes of the next.
 */
const UNIT_TURNS = 8
const UNIT_SHARE = 1 / 7
const LONGER_TURN = 1.4
const SHORTER_TURN = 0.6

/** The bounds of every element that passes, depth first. */
function boundsOf(
  node: HierarchyNode,
  passes: (node: PlacedNode) => boolean
): Bounds[] {
  return nodesWhere(node, passes).map(({ bounds }) => bounds)
}

/**
 * Reads the hierarchy until it holds something: one read, where waiting for
 * the element and then reading the hierarchy would be two, of 7 s or more
 * each on an iPhone.
 */
async function hierarchyWith(
  device: EdgeDevice,
  what: string,
  holds: (tree: HierarchyNode) => boolean
): Promise<HierarchyNode> {
  const found = await readUntil(device, ELEMENT_WAIT_MS, tree =>
    holds(tree) ? tree : undefined
  )
  if (found != null) return found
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
 * one visit to a scene share: each starts from it, where a read of its own
 * would take an iPhone 7 s to 15 s more, and leaves its own last read there.
 *
 * A step of this file that is handed it empties it when it taps or scrolls,
 * since what it says is then no longer so. Nothing else does: not `tapFirm`,
 * not `goBack`, and not a step that is not handed it. So make a new one for
 * each visit to a scene.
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
   * This is another text of the scene, which every build has: only a read
   * that showed it proves that the scene opened at all.
   */
  fromBuild?: string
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
 * read says how far to scroll. Android does not, and a read of a scene still
 * being drawn can miss a row, so at the list's end the search turns round.
 */
async function findRow<T>(
  device: EdgeDevice,
  text: string,
  { direction = 'DOWN', fromBuild, clear: mustClear, last = {} }: RowOptions,
  read: (row: FoundRow) => T | undefined
): Promise<T> {
  const { width, height } = await screenOf(device)
  const deadline = Date.now() + ROW_WAIT_MS
  const foot = height * FOOT
  let down = direction === 'DOWN'
  let opened = false
  let sceneShown = fromBuild == null
  // What the list showed before the last scroll for a row it does not list:
  let before: string | undefined
  for (let tree = last.tree; ; tree = undefined) {
    // As in `readUntil`, the last read starts after the time is up:
    const late = Date.now() >= deadline
    tree ??= await device.hierarchy()
    last.tree = tree
    const back = findInHierarchy(tree, { id: 'chevronBack' })?.bounds
    if (back == null) {
      // Every settings scene has one, so this one is still opening:
      last.tree = undefined
      if (late) break
      continue
    }
    opened = true
    if (fromBuild != null && labelIn(tree, fromBuild, width) != null) {
      sceneShown = true
    }
    const top = back.y + back.height * HEADER_CHEVRONS
    const label = labelIn(tree, text, width)
    if (label != null) {
      const clear = middle(label) > top && middle(label) < foot
      if (clear || mustClear !== true) {
        const answer = read({ label, clear, tree, width })
        if (answer != null) return answer
      }
      before = undefined
    } else {
      const shown = textsBetween(tree, top, foot)
      if (shown === before) down = !down
      before = shown
    }
    if (late) break

    const room = (foot - top) * SCROLL_SHARE
    const center = (top + foot) / 2
    const away = label != null ? middle(label) - center : down ? room : -room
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
  const waited = `within ${ROW_WAIT_MS / 1000} s`
  if (!opened) {
    throw new CheckpointFailure(
      `No settings scene opened ${waited}, so no row "${text}" was looked for`
    )
  }
  if (fromBuild != null && !sceneShown) {
    throw new CheckpointFailure(
      `The scene with "${fromBuild}" did not open ${waited}, so its row "${text}" was not found`
    )
  }
  const message = `No row "${text}" on the scene ${waited}`
  throw fromBuild == null
    ? new CheckpointFailure(message)
    : new HarnessError(
        `${message}: the build's configuration leaves it out, or the scroll never reached it`
      )
}

/** The texts a read has between two heights, and where: the same again when a scroll moved nothing. */
function textsBetween(tree: HierarchyNode, top: number, foot: number): string {
  const between = nodesWhere(
    tree,
    ({ bounds, text }) =>
      text != null && middle(bounds) > top && middle(bounds) < foot
  )
  return JSON.stringify(between.flatMap(({ bounds, text }) => [text, bounds.y]))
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
  await tapCenter(device, { bounds })
  if (options.last != null) options.last.tree = undefined
}

/**
 * `switchOn` for a row that must have a switch: one that cannot be read is
 * never taken as off. A row that is not clear may be cut by the screen's
 * foot, where Android lists the row, whose label is its text, and not its
 * switch, so it answers undefined there, for `findRow` to scroll the row
 * clear and read it again. A clear row without a switch fails.
 */
function requireSwitch(
  text: string,
  { label, clear, tree }: FoundRow
): boolean | undefined {
  const on = switchOn(text, label, tree)
  if (on == null && !clear) return undefined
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
    if (was == null) return undefined
    if (was === on) return { was, bounds: undefined }
    return row.clear ? { was, bounds: row.label } : undefined
  })
  if (bounds != null) {
    await tapCenter(device, { bounds })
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
  last.tree = await readUntil(
    device,
    SAVE_WAIT_MS,
    tree => {
      const label = labelIn(tree, text, width)
      // An iPhone may leave the switch out while its row spins:
      return label != null && switchOn(text, label, tree) === on
        ? tree
        : undefined
    },
    SAVE_RETRY_MS
  )
  if (last.tree == null) {
    throw new CheckpointFailure(
      `"${text}" did not turn ${on ? 'on' : 'off'} within ${
        SAVE_WAIT_MS / 1000
      } s of a tap`
    )
  }
}

/** The texts to the right of a row's label: one, such as the currency's code, at rest. */
function valuesOf({
  label,
  tree,
  width
}: Pick<FoundRow, 'label' | 'tree' | 'width'>): string[] {
  // Between the label's end and the screen's, where an iPhone lists the
  // closed side menu, and no taller than a row, as its scroll bars are:
  const values = nodesWhere(
    tree,
    ({ bounds, text }) =>
      text != null &&
      text !== '' &&
      bounds.x >= label.x + label.width &&
      bounds.x < width &&
      bounds.height < 2 * label.height &&
      middle(bounds) > label.y &&
      middle(bounds) < label.y + label.height
  )
  return [...new Set(values.map(({ text }) => String(text)))]
}

/** Whether the switch on the row with this label is on. */
export async function readSwitch(
  device: EdgeDevice,
  label: string,
  options: RowOptions = {}
): Promise<boolean> {
  return await findRow(device, label, options, row => requireSwitch(label, row))
}

/** The text the row with this label shows beside it. */
export async function readValue(
  device: EdgeDevice,
  label: string,
  options: RowOptions = {}
): Promise<string> {
  return await findRow(device, label, options, row => {
    const values = valuesOf(row)
    if (values.length !== 1) {
      throw new HarnessError(
        `The row "${label}" shows ${values.length} values, not one`
      )
    }
    return values[0]
  })
}

/**
 * Reads the row with this label until its value passes, for a change the row
 * shows only once the app has saved it, for `waitMs` or for as long as a save
 * may take. Answers the last value it showed, for the caller to judge, or
 * undefined while it showed none, or more than one.
 */
export async function waitForValue(
  device: EdgeDevice,
  label: string,
  passes: (value: string) => boolean,
  { waitMs = SAVE_WAIT_MS, ...options }: RowOptions & { waitMs?: number } = {}
): Promise<string | undefined> {
  const last = options.last ?? {}
  const valueIn = (row: Parameters<typeof valuesOf>[0]): string | undefined => {
    const values = valuesOf(row)
    return values.length === 1 ? values[0] : undefined
  }
  let { value, width } = await findRow(
    device,
    label,
    { ...options, last },
    row => ({ value: valueIn(row), width: row.width })
  )
  if (value != null && passes(value)) return value
  last.tree = await readUntil(
    device,
    waitMs,
    tree => {
      const bounds = labelIn(tree, label, width)
      value =
        bounds == null ? undefined : valueIn({ label: bounds, tree, width })
      return value != null && passes(value) ? tree : undefined
    },
    SAVE_RETRY_MS
  )
  return value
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
  last.tree = await readUntil(device, ELEMENT_WAIT_MS, tree => {
    const label = labelIn(tree, text, width)
    return label != null &&
      middle(label) > 0 &&
      middle(label) < height &&
      (gone == null || labelIn(tree, gone, width) == null)
      ? tree
      : undefined
  })
  return last.tree != null
}

export interface WheelTurn {
  /** The number's wheel, on the left, or the unit's, on the right. */
  wheel?: 'number' | 'unit'
  /** Which way the finger goes: `UP` turns to the rows further down. */
  direction?: 'UP' | 'DOWN'
  /** How much of the wheels' height the finger crosses. */
  share?: number
}

/**
 * Turns a wheel of the auto-logout modal, the number's a few rows on unless it
 * is told otherwise, by a drag along its middle. The wheels are drawn, with no
 * text on Android, so the drag is placed by what is around them: the left or
 * the right half of the modal, between its title and its Save button.
 */
export async function dragWheel(
  device: EdgeDevice,
  { wheel = 'number', direction = 'UP', share = WHEEL_SHARE }: WheelTurn = {}
): Promise<void> {
  const { width } = await screenOf(device)
  const tree = await hierarchyWith(
    device,
    WHEEL_SAVE,
    node => findInHierarchy(node, { text: WHEEL_SAVE }) != null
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
  const half = ((save.y - top) * share * (direction === 'UP' ? 1 : -1)) / 2
  const x = Math.round(wheel === 'number' ? width / 4 : (3 * width) / 4)
  await device.swipe({
    start: `${x}, ${Math.round(center + half)}`,
    end: `${x}, ${Math.round(center - half)}`,
    duration: WHEEL_DRAG_MS
  })
  await device.waitForAnimationToEnd({ timeout: SETTLE_MS })
}

/**
 * On Settings, chooses the unit of the auto-logout time, its number staying as
 * it is, and answers the row's text. No phone says how high a wheel's row is,
 * and Android's wheels say nothing at all, so each turn is saved and read from
 * the row, and the next one goes the way that is left, further after a turn
 * that moved nothing and less far after one that went past. The row keeps the
 * old time until the new one is saved, and takes no tap before then.
 */
export async function chooseLogoutUnit(
  device: EdgeDevice,
  unit: keyof typeof LOGOUT_UNITS
): Promise<string> {
  const wanted = UNIT_ROWS.indexOf(LOGOUT_UNITS[unit])
  let shown = await waitForValue(device, AUTO_LOGOUT_ROW, isLogoutTime)
  let share = UNIT_SHARE
  let turns = 0
  for (; turns < UNIT_TURNS; ++turns) {
    const place = unitRowOf(shown)
    if (shown == null || place < 0) break
    if (place === wanted) return shown
    await openSettingsRow(device, AUTO_LOGOUT_ROW)
    await dragWheel(device, {
      wheel: 'unit',
      direction: place < wanted ? 'UP' : 'DOWN',
      share
    })
    await tapFirm(device, { text: `^${WHEEL_SAVE}$` })
    await device.waitForAnimationToEnd({ timeout: SETTLE_MS })
    const before = shown
    shown = await waitForValue(
      device,
      AUTO_LOGOUT_ROW,
      value => isLogoutTime(value) && value !== before,
      { waitMs: TURN_WAIT_MS }
    )
    // A row that is still saving may show no time at all:
    if (shown == null || !isLogoutTime(shown)) {
      shown = await waitForValue(device, AUTO_LOGOUT_ROW, isLogoutTime)
    }
    const now = unitRowOf(shown)
    if (now === place) share *= LONGER_TURN
    else if (now < wanted !== place < wanted) share *= SHORTER_TURN
  }
  if (shown != null && unitRowOf(shown) === wanted) return shown
  throw new CheckpointFailure(
    `${AUTO_LOGOUT_ROW} shows ${
      shown == null ? 'no time' : `"${shown}"`
    } after ${turns} turns of its wheel, not a time in "${LOGOUT_UNITS[unit]}"`
  )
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
  await openSettingsRow(device, asset, { fromBuild: 'Detect & Enable Tokens' })
  await tapFirm(device, { text: ` - ${denomination}` })
  await device.waitForAnimationToEnd({ timeout: SETTLE_MS })
  await goBack(ctx, role)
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
  const tree = await hierarchyWith(
    device,
    ids.join('" or "'),
    tree => rowsIn(tree).length === ids.length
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
