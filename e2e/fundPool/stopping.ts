// How the service stops. Whatever may still end with nothing sent does so at
// once. What is past that point is left to end by itself.

import { OwnError } from './errors'

/** The service is stopping, and this was not begun or not finished. */
export class Stopped extends OwnError {
  readonly code = 'stopping'

  constructor() {
    super(
      'The service is stopping, and this is not finished. Send the same request again'
    )
  }
}

export class Stopping {
  private begunNow = false
  private readonly waiting = new Set<() => void>()

  get begun(): boolean {
    return this.begunNow
  }

  begin(): void {
    this.begunNow = true
    for (const tell of this.waiting) tell()
  }

  /** Comes right before a step that cannot be taken back. */
  check(): void {
    if (this.begunNow) throw new Stopped()
  }

  /**
   * Waits for work, or until the service stops and the work is not `past` the
   * step that cannot be taken back. The work itself goes on unseen after a
   * stop, so it must make its own `check` before that step.
   */
  async whileRunning<T>(
    work: () => Promise<T>,
    past: () => boolean = () => false
  ): Promise<T> {
    this.check()
    return await new Promise<T>((resolve, reject) => {
      const tell = (): void => {
        if (!past()) reject(new Stopped())
      }
      this.waiting.add(tell)
      work()
        .finally(() => {
          this.waiting.delete(tell)
        })
        .then(resolve, reject)
    })
  }
}
