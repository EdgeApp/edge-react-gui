import type { EdgeDevice, HierarchyNode } from '../core/device'

/** The pause after a read that did not pass. */
export const READ_PAUSE_MS = 500
/** The fewest reads before `readUntil` gives up, however long each takes. */
export const LEAST_READS = 3

/** The clock and the wait, for the unit tests. */
export interface ReadTiming {
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/**
 * Reads the hierarchy until `passes` answers something about one, and
 * answers that, or undefined when it gives up. It gives up once `limitMs` is
 * over and two more reads have followed the first, since one read of a long
 * list can take an iPhone longer than the whole limit, and the screen would
 * then be judged by its old state.
 *
 * No read is a step, so Mason keeps no screenshot or hierarchy of a screen
 * that does not pass.
 */
export async function readUntil<T>(
  device: EdgeDevice,
  passes: (screen: HierarchyNode) => T | null | undefined,
  opts: ReadTiming & { limitMs: number }
): Promise<T | undefined> {
  const {
    limitMs,
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = opts
  const started = now()
  for (let reads = 1; ; ++reads) {
    const found = passes(await device.hierarchy())
    if (found != null) return found
    if (reads >= LEAST_READS && now() - started >= limitMs) return undefined
    await sleep(READ_PAUSE_MS)
  }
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

/** Taps the middle of an element that a read gave bounds for. */
export async function tapElement(
  device: EdgeDevice,
  element: { bounds: Bounds }
): Promise<void> {
  const { x, y, width, height } = element.bounds
  await device.tapOn({
    point: `${Math.round(x + width / 2)}, ${Math.round(y + height / 2)}`
  })
}
