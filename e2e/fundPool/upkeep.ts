// The jobs that run by themselves, each at start and then every five minutes.
// Only a job's own last run can hold it back, never another job's, and a job
// that fails is logged and runs again at its next time.

import type { Clock, EngineClient } from './engineClient'

const EVERY_MS = 5 * 60 * 1000

export class Upkeep {
  private readonly cancels = new Set<() => void>()
  private stopped = false

  constructor(
    private readonly clock: Clock,
    private readonly log: (line: string) => void
  ) {}

  /** Runs a job now and at each of its times that finds it not running. */
  start(name: string, job: () => Promise<void>): void {
    let running = false
    const tick = (): void => {
      if (this.stopped) return
      const cancel = this.clock.after(EVERY_MS, () => {
        this.cancels.delete(cancel)
        tick()
      })
      this.cancels.add(cancel)
      if (running) return
      running = true
      job()
        .catch((error: unknown) => {
          this.log(
            `${name} failed: ${
              error instanceof Error ? error.message : 'unknown'
            }`
          )
        })
        .finally(() => {
          running = false
        })
    }
    tick()
  }

  /** Starts no more runs. One that is under way ends by itself. */
  stop(): void {
    this.stopped = true
    for (const cancel of this.cancels) cancel()
    this.cancels.clear()
  }
}

/**
 * Keeps the engine's session, which core ends after an hour with no call. A
 * failure stops nothing else: every spend finds out for itself.
 */
export class SessionKeeper {
  /** For `budget`: when it was last tried, and whether it worked. */
  lastTouch: { at: string; ok: boolean } | undefined

  constructor(
    private readonly engine: EngineClient,
    private readonly clock: Clock
  ) {}

  async touch(): Promise<void> {
    const at = this.clock.now().toISOString()
    try {
      await this.engine.touch()
      this.lastTouch = { at, ok: true }
    } catch (error) {
      this.lastTouch = { at, ok: false }
      throw error
    }
  }
}
