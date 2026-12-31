/**
 * How long the events must be quiet before a burst is over. The core sends a
 * large batch of transactions as several events, 100 ms apart, and they can
 * arrive further apart than that while the app is busy.
 */
const BURST_QUIET_MS = 500

export interface BurstRunner {
  /** Asks for the task to run, now or at the end of the current burst. */
  run: () => void

  /** Drops a run that is waiting. No task starts after this. */
  stop: () => void
}

/**
 * Runs a task for events that can come in bursts.
 *
 * The first event runs the task at once. The events that follow it closely, or
 * arrive while the task is busy, share one more run after they have gone
 * quiet, so a burst costs two runs however many events it has. The task never
 * overlaps itself, and a failure only reaches the console.
 */
export function makeBurstRunner(task: () => Promise<void> | void): BurstRunner {
  let again = false
  let busy = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function waitForQuiet(): void {
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      runAgain()
    }, BURST_QUIET_MS)
  }

  function runAgain(): void {
    if (again && !busy && !stopped && timer == null) start()
  }

  function start(): void {
    again = false
    busy = true
    waitForQuiet()
    const runTask = async (): Promise<void> => {
      await task()
    }
    runTask()
      .catch((error: unknown) => {
        console.warn('Burst task failed:', error)
      })
      .finally(() => {
        busy = false
        runAgain()
      })
  }

  return {
    run() {
      if (stopped) return
      if (busy || timer != null) {
        again = true
        waitForQuiet()
      } else {
        start()
      }
    },

    stop() {
      stopped = true
      clearTimeout(timer)
    }
  }
}
