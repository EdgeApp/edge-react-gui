import type { WaitClock } from '../rigs/pollUntil'

/** A clock that only the waits move, and how long each of them was. */
export function makeFakeClock(): {
  clock: Required<WaitClock>
  sleeps: number[]
} {
  const sleeps: number[] = []
  let time = 1000
  const clock = {
    now: () => time,
    sleep: async (ms: number) => {
      sleeps.push(ms)
      time += ms
    }
  }
  return { clock, sleeps }
}

/** Answers each of `looks` in turn, then the last one again. */
export function inTurn<T>(looks: T[]): () => T {
  let next = 0
  return () => looks[Math.min(next++, looks.length - 1)]
}
