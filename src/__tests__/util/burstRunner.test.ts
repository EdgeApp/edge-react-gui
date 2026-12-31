import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import { makeBurstRunner } from '../../util/burstRunner'

const flushPromises = async (): Promise<void> => {
  for (let i = 0; i < 10; ++i) await Promise.resolve()
}

describe('makeBurstRunner', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it('runs twice for a burst, at its start and after its end', async () => {
    const task = jest.fn<() => void>()
    const runner = makeBurstRunner(task)
    for (let i = 0; i < 40; ++i) {
      runner.run()
      expect(task).toHaveBeenCalledTimes(1)
      await flushPromises()
      jest.advanceTimersByTime(100)
    }
    jest.advanceTimersByTime(1000)
    expect(task).toHaveBeenCalledTimes(2)
  })

  it('runs once for one event, and at once for a later one', async () => {
    const task = jest.fn<() => void>()
    const runner = makeBurstRunner(task)
    runner.run()
    await flushPromises()
    jest.advanceTimersByTime(5000)
    expect(task).toHaveBeenCalledTimes(1)
    runner.run()
    expect(task).toHaveBeenCalledTimes(2)
  })

  it('waits for a slow task, even one that fails', async () => {
    let fail = (): void => {}
    const task = jest.fn(async () => {
      await new Promise<void>((resolve, reject) => {
        fail = () => {
          reject(new Error('test'))
        }
      })
    })
    const runner = makeBurstRunner(task)
    runner.run()
    runner.run()
    jest.advanceTimersByTime(5000)
    await flushPromises()
    expect(task).toHaveBeenCalledTimes(1)

    fail()
    await flushPromises()
    expect(task).toHaveBeenCalledTimes(2)
  })

  it('runs nothing after it stops', async () => {
    const task = jest.fn<() => void>()
    const runner = makeBurstRunner(task)
    runner.run()
    runner.run()
    runner.stop()
    await flushPromises()
    jest.advanceTimersByTime(5000)
    runner.run()
    expect(task).toHaveBeenCalledTimes(1)
  })
})
