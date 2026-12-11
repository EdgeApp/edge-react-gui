import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { act, renderHook } from '@testing-library/react-native'

import {
  PENDING_FUNDS_RETRY_MAX,
  PENDING_FUNDS_RETRY_MS,
  usePendingFundsRetry
} from '../../hooks/usePendingFundsRetry'
import * as logger from '../../util/logger'

describe('usePendingFundsRetry', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  /** Lets the scheduled retry fire, if there is one. */
  const waitForRetry = (): void => {
    act(() => {
      jest.advanceTimersByTime(PENDING_FUNDS_RETRY_MS)
    })
  }

  it('asks for a retry on a chain that holds sends while it syncs', () => {
    const { result } = renderHook(() =>
      usePendingFundsRetry('zcash', 'makeSpend')
    )
    expect(result.current.begin()).toBe(false)

    result.current.schedule()
    expect(result.current.nonce).toBe(0)
    waitForRetry()
    expect(result.current.nonce).toBe(1)
    expect(result.current.begin()).toBe(true)
  })

  it('never retries on any other chain', () => {
    const { result } = renderHook(() =>
      usePendingFundsRetry('ethereum', 'makeSpend')
    )
    result.current.schedule()
    waitForRetry()
    expect(result.current.nonce).toBe(0)
  })

  it('stops after the limit, and an edit starts the count over', () => {
    const logActivity = jest
      .spyOn(logger, 'logActivity')
      .mockImplementation(() => undefined)
    const { result } = renderHook(() =>
      usePendingFundsRetry('zcash', 'makeSpend')
    )
    for (let i = 0; i < PENDING_FUNDS_RETRY_MAX + 3; ++i) {
      result.current.schedule()
      waitForRetry()
      // Only a run the timer started counts as a retry:
      expect(result.current.begin()).toBe(i < PENDING_FUNDS_RETRY_MAX)
      if (i >= PENDING_FUNDS_RETRY_MAX) break
    }
    expect(result.current.nonce).toBe(PENDING_FUNDS_RETRY_MAX)
    expect(logActivity.mock.calls).toEqual([
      [
        'Gave up on a makeSpend after 12 retries: zcash funds are still not spendable'
      ]
    ])
    logActivity.mockRestore()

    // That last run was not a retry, so a new refusal is asked about again:
    result.current.schedule()
    waitForRetry()
    expect(result.current.nonce).toBe(PENDING_FUNDS_RETRY_MAX + 1)
  })

  it('drops a scheduled retry when something else runs the effect', () => {
    const { result } = renderHook(() =>
      usePendingFundsRetry('zcash', 'makeSpend')
    )
    result.current.schedule()
    expect(result.current.begin()).toBe(false)
    waitForRetry()
    expect(result.current.nonce).toBe(0)
  })

  it('drops a scheduled retry when canceled or unmounted', () => {
    const { result, unmount } = renderHook(() =>
      usePendingFundsRetry('zcash', 'makeSpend')
    )
    result.current.schedule()
    result.current.cancel()
    waitForRetry()
    expect(result.current.nonce).toBe(0)

    result.current.schedule()
    expect(jest.getTimerCount()).toBe(1)
    unmount()
    expect(jest.getTimerCount()).toBe(0)
  })
})
