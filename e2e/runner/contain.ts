// A scenario's stray errors: a
// rejection nothing awaited, or a throw from a timer or an event handler.
// Node's default ends the process on either, which would leave the run's
// leases and its stack up. While a Containment is installed the process
// survives them instead:
//
//   - each scenario runs `within` its own scope (an AsyncLocalStorage
//     store), so a stray error is the scope's whose code raised it;
//   - an error raised outside any scope goes to every scope still running;
//     with none running it is only logged;
//   - a faulted scope's `guard` rejects at once with the error, even when
//     the scenario it guards never settles, so the run reports
//     `harness-error` and still releases what it holds.

import { AsyncLocalStorage } from 'node:async_hooks'

export const STRAY_EVENTS = ['unhandledRejection', 'uncaughtException'] as const
type StrayEvent = (typeof STRAY_EVENTS)[number]

/** A stray error a scenario raised, as its run reports it. */
export class StrayError extends Error {
  event: StrayEvent
  constructor(event: StrayEvent, error: unknown) {
    const what =
      event === 'unhandledRejection'
        ? 'an unhandled rejection'
        : 'an uncaught exception'
    super(
      `${what} during the scenario: ${
        error instanceof Error ? error.message : String(error)
      }`
    )
    this.name = 'StrayError'
    this.event = event
  }
}

class Scope {
  label: string
  error?: Error
  faulted: Promise<never>
  private reject: (error: Error) => void = () => undefined
  constructor(label: string) {
    this.label = label
    this.faulted = new Promise<never>((resolve, reject) => {
      this.reject = reject
    })
    // Read through guard; never an unhandled rejection of its own.
    this.faulted.catch(() => undefined)
  }

  fault(error: Error): void {
    if (this.error != null) return
    this.error = error
    this.reject(error)
  }
}

export interface StrayTarget {
  on: (event: StrayEvent, listener: (error: unknown) => void) => unknown
  off: (event: StrayEvent, listener: (error: unknown) => void) => unknown
}

/** Whether a promise settles, either way, within `ms`. */
export async function settles(
  promise: Promise<unknown>,
  ms: number
): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<boolean>(resolve => {
    timer = setTimeout(() => {
      resolve(false)
    }, ms)
  })
  const settled = promise.then(
    () => true,
    () => true
  )
  try {
    return await Promise.race([settled, late])
  } finally {
    clearTimeout(timer)
  }
}

export class Containment {
  private readonly proc: StrayTarget
  private readonly say: (line: string) => void
  private readonly storage = new AsyncLocalStorage<Scope>()
  private readonly running = new Set<Scope>()
  private installs = 0
  private readonly listeners: Record<StrayEvent, (error: unknown) => void>

  constructor(
    options: { proc?: StrayTarget; say?: (line: string) => void } = {}
  ) {
    this.proc = options.proc ?? (process as unknown as StrayTarget)
    this.say = options.say ?? (() => undefined)
    this.listeners = {
      unhandledRejection: error => {
        this.stray('unhandledRejection', error)
      },
      uncaughtException: error => {
        this.stray('uncaughtException', error)
      }
    }
  }

  /** Listens for stray errors until the answer is called. */
  install(): () => void {
    if (this.installs++ === 0)
      for (const event of STRAY_EVENTS)
        this.proc.on(event, this.listeners[event])
    let done = false
    return () => {
      if (done) return
      done = true
      if (--this.installs === 0)
        for (const event of STRAY_EVENTS)
          this.proc.off(event, this.listeners[event])
    }
  }

  /** A stray error: to the scope that raised it, else to every running one. */
  stray(event: StrayEvent, error: unknown): void {
    const fault = new StrayError(event, error)
    const own = this.storage.getStore()
    if (own != null) {
      if (this.running.has(own)) own.fault(fault)
      else
        this.say(
          `${fault.message} (from ${own.label}, which has ended; ignored)`
        )
      return
    }
    if (this.running.size === 0) {
      this.say(
        fault.message.replace('during the scenario', 'with no scenario running')
      )
      return
    }
    for (const scope of this.running) scope.fault(fault)
  }

  /** Runs `work` in a scope of its own until it settles. */
  async within<T>(label: string, work: () => Promise<T>): Promise<T> {
    const scope = new Scope(label)
    this.running.add(scope)
    try {
      return await this.storage.run(scope, work)
    } finally {
      this.running.delete(scope)
    }
  }

  /** `promise`, unless the running scope faults first: then the fault, at once. */
  async guard<T>(promise: Promise<T>): Promise<T> {
    const scope = this.storage.getStore()
    if (scope == null) return await promise
    promise.catch(() => undefined)
    return await Promise.race([promise, scope.faulted])
  }
}
