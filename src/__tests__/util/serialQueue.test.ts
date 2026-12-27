import { describe, expect, it } from '@jest/globals'

import { flushPromises } from '../../util/fake/flushPromises'
import { makeSerialQueue } from '../../util/serialQueue'

describe('makeSerialQueue', () => {
  it('starts a task only after the one before it finishes', async () => {
    const queue = makeSerialQueue()
    const events: string[] = []
    let finishFirst = (): void => {}
    const first = queue(async () => {
      events.push('first started')
      await new Promise<void>(resolve => {
        finishFirst = resolve
      })
      events.push('first finished')
    })
    const second = queue(async () => {
      events.push('second started')
    })

    await flushPromises()
    expect(events).toEqual(['first started'])
    finishFirst()
    await Promise.all([first, second])
    expect(events).toEqual([
      'first started',
      'first finished',
      'second started'
    ])
  })

  it('runs the next task after one fails', async () => {
    const queue = makeSerialQueue()
    const failed = queue(async () => {
      throw new Error('disk full')
    })
    const next = queue(async () => 'saved')
    await expect(failed).rejects.toThrow('disk full')
    expect(await next).toBe('saved')
  })
})
