import { afterEach, describe, expect, it, jest } from '@jest/globals'

import {
  Airship,
  showToast,
  showToastAsync
} from '../components/services/AirshipInstance'

/** Lets settled promises run their callbacks, without using timers. */
const flushPromises = async (): Promise<void> => {
  for (let i = 0; i < 10; ++i) await Promise.resolve()
}

describe('showToastAsync', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('resolves when the toast closes', async () => {
    let closeToast = (): void => {}
    jest.spyOn(Airship, 'show').mockImplementation(async () => {
      await new Promise<undefined>(resolve => {
        closeToast = () => {
          resolve(undefined)
        }
      })
    })
    const onClosed = jest.fn()
    const promise = showToastAsync('Hello', 5000).then(onClosed)
    await flushPromises()
    expect(onClosed).not.toHaveBeenCalled()

    closeToast()
    await promise
    expect(onClosed).toHaveBeenCalledTimes(1)
  })

  it('reports failures only to callers that wait', async () => {
    const error = new Error('No provider')
    jest.spyOn(Airship, 'show').mockRejectedValue(error)
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    await expect(showToastAsync('Hello')).rejects.toBe(error)
    expect(log).not.toHaveBeenCalledWith(error)

    showToast('Hello')
    await flushPromises()
    expect(log).toHaveBeenCalledWith(error)
  })
})
