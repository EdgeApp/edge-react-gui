import type { EdgeDevice, HierarchyNode } from '../core/device'
import { HarnessError } from '../core/result'
import { readUntil, type ReadUntilOptions } from './readUntil'

/** The pause after a read that did not pass. */
export const READ_PAUSE_MS = 500
/** The fewest reads before `readScreen` gives up, however long each takes. */
const LEAST_READS = 3

/** The clock and the wait, for the unit tests. */
export type ReadTiming = Pick<ReadUntilOptions, 'now' | 'sleep'>

/**
 * `readUntil` with a pause between reads, and at least two more reads after
 * the first: one read of a long list can take an iPhone longer than the whole
 * limit, and two reads in a row must agree before a modal counts as still.
 */
export async function readScreen<T>(
  device: EdgeDevice,
  passes: (screen: HierarchyNode) => Promise<T | undefined> | T | undefined,
  opts: ReadTiming & { limitMs: number }
): Promise<T | undefined> {
  const { limitMs, ...timing } = opts
  return await readUntil(device, limitMs, passes, READ_PAUSE_MS, {
    ...timing,
    leastReads: LEAST_READS
  })
}

export type Bounds = NonNullable<HierarchyNode['bounds']>

/** The height of an element's middle. */
export const middle = (bounds: Bounds): number => bounds.y + bounds.height / 2

/** Whether an element is where it was, so that what it is on has stopped moving. */
export const samePlace = (a: Bounds, b: Bounds): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

/** The screen's size, without which no swipe can be placed. */
export async function screenOf(
  device: EdgeDevice
): Promise<{ width: number; height: number }> {
  const screen = await device.screenSize()
  if (screen == null) {
    throw new HarnessError('The phone did not say how large its screen is')
  }
  return screen
}

/** An element that has its place on the screen. */
export type PlacedNode = HierarchyNode & { bounds: Bounds }

/** Every element with bounds that passes, depth first. */
export function nodesWhere(
  node: HierarchyNode,
  passes: (node: PlacedNode) => boolean
): PlacedNode[] {
  const placed = node.bounds != null ? (node as PlacedNode) : undefined
  return [
    ...(placed != null && passes(placed) ? [placed] : []),
    ...(node.children ?? []).flatMap(child => nodesWhere(child, passes))
  ]
}

/**
 * Whether the switch on a row is on; undefined when the row shows none.
 * Android's has `checked`. An iPhone's has the text `1` or `0`, and no
 * `checked`.
 */
export function switchOn(
  text: string,
  label: Bounds,
  tree: HierarchyNode
): boolean | undefined {
  const switches = nodesWhere(
    tree,
    ({ bounds, type }) =>
      type === 'Switch' &&
      bounds.y < label.y + label.height &&
      label.y < bounds.y + bounds.height
  )
  if (switches.length === 0) return undefined
  const [{ checked, text: shown }] = switches
  const state =
    checked ?? (shown === '1' ? true : shown === '0' ? false : undefined)
  if (state == null) {
    throw new HarnessError(
      `The switch of "${text}" says neither that it is on nor that it is off`
    )
  }
  return state
}

const mistyped = (issue: string): string =>
  `the phone dropped typed text or the app wrote over it${issue}, which cannot be told apart here`

/**
 * Why a field may hold other text than was typed. An iPhone can drop
 * characters, and the app's text inputs write text back into their field as it
 * changes, so an older one can land on newer text. What the field holds looks
 * the same after either, so a failure names both and blames neither.
 */
export const MISTYPED = mistyped('')

/** The same for a search field (`SimpleTextInput`), which has an issue open. */
const MISTYPED_SEARCH = mistyped(' (EdgeApp/edge-react-gui#6396)')

/** What a search field held, for a failure's message; undefined when no field showed. */
export function fieldSaid(held: string | undefined, search: string): string {
  if (held == null) return 'the search field was not on the screen'
  const said = `the field held "${held}"`
  return isTyped(held, search) ? said : `${said}: ${MISTYPED_SEARCH}`
}

/** Whether a search field holds the search. The keyboard may start a word with a capital. */
export const isTyped = (held: string | undefined, search: string): boolean =>
  held?.toLowerCase() === search.toLowerCase()

/** An element of one read, without its children. */
export interface ReadElement {
  id?: string
  text?: string
  type?: string
  bounds?: Bounds
  /** False for a disabled element and for everything inside one. */
  enabled: boolean
}

/** Every element of a read, depth first. */
export function elementsIn(
  node: HierarchyNode,
  parentEnabled: boolean = true
): ReadElement[] {
  const enabled = parentEnabled && node.enabled !== false
  const { id, text, type, bounds } = node
  return [
    { id, text, type, bounds, enabled },
    ...(node.children ?? []).flatMap(child => elementsIn(child, enabled))
  ]
}
