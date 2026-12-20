import type { EdgeDevice, HierarchyNode } from '../core/device'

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
  pauseMs: number = 0
): Promise<T | undefined> {
  const deadline = Date.now() + waitMs
  for (;;) {
    const startedAt = Date.now()
    const answer = await read(await device.hierarchy())
    if (answer != null) return answer
    if (startedAt >= deadline) return undefined
    await new Promise(resolve => setTimeout(resolve, pauseMs))
  }
}
