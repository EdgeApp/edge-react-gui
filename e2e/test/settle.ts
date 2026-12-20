import { jest } from '@jest/globals'

/** More timers than any step of a test sets: a step that needs more hangs. */
const MOST_TIMERS = 20000

/** Runs a step to its end on Jest's fake clock, from one timer to the next. */
export async function settle<T>(step: Promise<T>): Promise<T> {
  const progress = { done: false }
  const finish = (): void => {
    progress.done = true
  }
  step.then(finish, finish)
  for (let i = 0; !progress.done; ++i) {
    if (i >= MOST_TIMERS) throw new Error('The step never ends')
    await jest.advanceTimersToNextTimerAsync()
  }
  return await step
}
