/** Runs an async task after every earlier task in the same queue has settled. */
export type SerialQueue = <T>(task: () => Promise<T>) => Promise<T>

/**
 * Makes a queue that runs its tasks one at a time. Read-modify-write cycles on
 * one file need this, since two interleaved cycles would each write back a copy
 * missing the other's change.
 *
 * A task must not wait on another task in its own queue, which would never
 * start.
 */
export const makeSerialQueue = (): SerialQueue => {
  let lastTask: Promise<unknown> = Promise.resolve()

  return async <T>(task: () => Promise<T>): Promise<T> => {
    const result = lastTask.then(task)
    // The caller receives the failure through `result`:
    lastTask = result.catch(() => undefined)
    return await result
  }
}
