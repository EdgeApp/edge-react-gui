import type { EdgeDevice, HierarchyNode } from '../core/device'
import { readUntil, type ReadUntilOptions } from './readUntil'

/** The pause after a read that did not pass. */
export const READ_PAUSE_MS = 500
/** The fewest reads before `readScreen` gives up, however long each takes. */
export const LEAST_READS = 3

/** The clock and the wait, for the unit tests. */
export type ReadTiming = Pick<ReadUntilOptions, 'now' | 'sleep'>

/**
 * `readUntil` with a pause between reads, and at least two more reads after
 * the first: one read of a long list can take an iPhone longer than the whole
 * limit, and two reads in a row must agree before a modal counts as still.
 */
export async function readScreen<T>(
  device: EdgeDevice,
  passes: (screen: HierarchyNode) => T | undefined,
  opts: ReadTiming & { limitMs: number }
): Promise<T | undefined> {
  const { limitMs, ...timing } = opts
  return await readUntil(device, limitMs, passes, READ_PAUSE_MS, {
    ...timing,
    leastReads: LEAST_READS
  })
}

export type Bounds = NonNullable<HierarchyNode['bounds']>

/** An element of one read, without its children. */
export interface ReadElement {
  id?: string
  text?: string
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
  const { id, text, bounds } = node
  return [
    { id, text, bounds, enabled },
    ...(node.children ?? []).flatMap(child => elementsIn(child, enabled))
  ]
}
