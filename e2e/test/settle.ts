import { jest } from '@jest/globals'

/** Runs a step to its end on Jest's fake clock, from one timer to the next. */
export async function settle<T>(step: Promise<T>): Promise<T> {
  const progress = { done: false }
  const finish = (): void => {
    progress.done = true
  }
  step.then(finish, finish)
  while (!progress.done) await jest.advanceTimersToNextTimerAsync()
  return await step
}
