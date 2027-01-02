import { CheckpointFailure } from '../core/result'

/** The clock and the pause of a bounded wait, for a unit test to replace. */
export interface WaitClock {
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export interface PollUntilOptions<L> {
  timeoutMs: number
  /** The pause between two looks. */
  intervalMs: number
  /** What to say at the deadline, from what the last look saw. */
  failure: (last: L) => string
  clock?: WaitClock
}

/**
 * Looks until `find` picks something out of what it sees, and fails as the
 * product does at the deadline. The bound is the clock's and not a count of
 * looks, as `poll`'s in `core/serverChecks.ts` is: a look at what the CLI
 * lists takes anything from a moment to minutes.
 */
export async function pollUntil<L, T>(
  look: () => Promise<L>,
  find: (seen: L) => T | undefined,
  opts: PollUntilOptions<L>
): Promise<T> {
  const { timeoutMs, intervalMs, failure, clock = {} } = opts
  const {
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = clock
  const deadline = now() + timeoutMs
  for (;;) {
    const seen = await look()
    const found = find(seen)
    if (found != null) return found
    if (now() >= deadline) throw new CheckpointFailure(failure(seen))
    await sleep(intervalMs)
  }
}
