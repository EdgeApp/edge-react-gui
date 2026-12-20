// A clock for lock and claim tests: it moves only when the code under test
// pauses, so a wait of minutes takes no time.

/** A clock from `at` that moves only when `pause` is called. */
export function fakeClock(at: string = '2026-12-13T16:00:00.000Z'): {
  now: () => Date
  pause: (ms: number) => Promise<void>
  pauses: () => number
  /** Milliseconds since the clock started. */
  elapsed: () => number
} {
  const start = Date.parse(at)
  let t = start
  let n = 0
  return {
    now: () => new Date(t),
    pause: async ms => {
      n++
      t += ms
    },
    pauses: () => n,
    elapsed: () => t - start
  }
}
