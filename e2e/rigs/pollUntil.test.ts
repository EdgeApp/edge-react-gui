import { afterEach, describe, expect, it, jest } from '@jest/globals'

import { CheckpointFailure } from '../core/result'
import { inTurn, makeFakeClock } from '../test/fakeClock'
import { pollUntil } from './pollUntil'

const isNew = (seen: string): string | undefined =>
  seen === 'new' ? seen : undefined
const opts = {
  timeoutMs: 10000,
  intervalMs: 2000,
  failure: (last: string) => `it last showed ${last}`
}

describe('pollUntil', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  it('answers the first look that has it', async () => {
    const { clock, sleeps } = makeFakeClock()
    const next = inTurn(['old', 'old', 'new'])
    expect(await pollUntil(async () => next(), isNew, { ...opts, clock })).toBe(
      'new'
    )
    expect(sleeps).toEqual([2000, 2000])
  })

  it('fails at its deadline, saying what it saw last', async () => {
    const { clock, sleeps } = makeFakeClock()
    const next = inTurn(['old', 'older'])
    const error = await pollUntil(async () => next(), isNew, {
      ...opts,
      clock
    }).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect((error as Error).message).toBe('it last showed older')
    expect(sleeps).toHaveLength(5)
  })

  it('counts the time its looks take toward the deadline', async () => {
    const { clock } = makeFakeClock()
    const look = jest.fn(async () => {
      await clock.sleep(6000)
      return 'old'
    })
    await expect(
      pollUntil(look, isNew, { ...opts, clock })
    ).rejects.toBeInstanceOf(CheckpointFailure)
    expect(look).toHaveBeenCalledTimes(2)
  })

  it('pauses between two looks when no test hands it a clock', async () => {
    jest.useFakeTimers()
    const next = inTurn(['old', 'new'])
    const look = jest.fn(async () => next())
    const found = pollUntil(look, isNew, opts)
    await jest.advanceTimersByTimeAsync(1999)
    expect(look).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(1)
    expect(await found).toBe('new')
    expect(look).toHaveBeenCalledTimes(2)
  })
})
