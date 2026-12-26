import type { EdgeDevice, HierarchyNode } from '../core/device'

/** What a caller may change in how `readUntil` waits. */
export interface ReadUntilOptions {
  /** The fewest reads before it gives up, however long each takes. */
  leastReads?: number
  /** The clock and the wait, for the unit tests. */
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/**
 * Reads the hierarchy until `read` answers about one, and answers that, or
 * undefined once the time is up. The last read starts after the time is up:
 * one read can stall an iPhone for a minute, longer than most waits, and the
 * screen would otherwise be judged by a single look at its old state.
 *
 * No read is a step, so Mason saves no screenshot or hierarchy for one that
 * finds nothing.
 */
export async function readUntil<T>(
  device: EdgeDevice,
  waitMs: number,
  read: (tree: HierarchyNode) => Promise<T | undefined> | T | undefined,
  pauseMs: number = 0,
  opts: ReadUntilOptions = {}
): Promise<T | undefined> {
  const {
    leastReads = 1,
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = opts
  const deadline = now() + waitMs
  for (let reads = 1; ; ++reads) {
    const startedAt = now()
    const answer = await read(await device.hierarchy())
    if (answer != null) return answer
    if (reads >= leastReads && startedAt >= deadline) return undefined
    await sleep(pauseMs)
  }
}
