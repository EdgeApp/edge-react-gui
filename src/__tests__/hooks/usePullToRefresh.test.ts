import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { act, renderHook } from '@testing-library/react-native'

import { Airship } from '../../components/services/AirshipInstance'
import { usePullToRefresh } from '../../hooks/usePullToRefresh'

describe('usePullToRefresh', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  const advance = async (ms: number): Promise<void> => {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms)
    })
  }

  const snooze = async (ms: number): Promise<void> => {
    await new Promise<void>(resolve => setTimeout(resolve, ms))
  }

  it('spins for 1 second when the refresh is quick', async () => {
    const refresh = jest.fn(async () => {})
    const { result, unmount } = renderHook(() =>
      usePullToRefresh({ id: 'a', refresh })
    )
    expect(result.current.refreshing).toBe(false)

    act(() => {
      result.current.handleRefresh()
    })
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(result.current.refreshing).toBe(true)

    await advance(999)
    expect(result.current.refreshing).toBe(true)
    await advance(1)
    expect(result.current.refreshing).toBe(false)
    expect(jest.getTimerCount()).toBe(0)
    unmount()
  })

  it('spins until a 3 second refresh finishes', async () => {
    const { result, unmount } = renderHook(() =>
      usePullToRefresh({
        id: 'a',
        refresh: async () => {
          await snooze(3000)
        }
      })
    )
    act(() => {
      result.current.handleRefresh()
    })
    await advance(2999)
    expect(result.current.refreshing).toBe(true)
    await advance(1)
    expect(result.current.refreshing).toBe(false)
    unmount()
  })

  it('stops spinning after 10 seconds when the refresh hangs', async () => {
    const { result, unmount } = renderHook(() =>
      usePullToRefresh({
        id: 'a',
        refresh: async () => {
          await new Promise<void>(() => {})
        }
      })
    )
    act(() => {
      result.current.handleRefresh()
    })
    await advance(9999)
    expect(result.current.refreshing).toBe(true)
    await advance(1)
    expect(result.current.refreshing).toBe(false)
    unmount()
  })

  it('ignores a pull while refreshing, and accepts one afterwards', async () => {
    const refresh = jest.fn(async () => {})
    const { result, unmount } = renderHook(() =>
      usePullToRefresh({ id: 'a', refresh })
    )
    act(() => {
      result.current.handleRefresh()
      result.current.handleRefresh()
    })
    await advance(500)
    act(() => {
      result.current.handleRefresh()
    })
    expect(refresh).toHaveBeenCalledTimes(1)

    // The ignored pulls did not extend the spinner:
    await advance(500)
    expect(result.current.refreshing).toBe(false)

    act(() => {
      result.current.handleRefresh()
    })
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(result.current.refreshing).toBe(true)
    await advance(1000)
    expect(result.current.refreshing).toBe(false)
    unmount()
  })

  it('does not end a new pull when an abandoned refresh finishes late', async () => {
    const delays = [12000, 5000]
    const { result, unmount } = renderHook(() =>
      usePullToRefresh({
        id: 'a',
        refresh: async () => {
          await snooze(delays.shift() ?? 0)
        }
      })
    )
    act(() => {
      result.current.handleRefresh()
    })
    await advance(10000)
    expect(result.current.refreshing).toBe(false)

    act(() => {
      result.current.handleRefresh()
    })
    // The first refresh finishes 2 seconds into the second one:
    await advance(4999)
    expect(result.current.refreshing).toBe(true)
    await advance(1)
    expect(result.current.refreshing).toBe(false)
    unmount()
  })

  it('gives another wallet its own pull while the first one hangs', async () => {
    const hang = async (): Promise<void> => {
      await new Promise<void>(() => {})
    }
    const walletA = { id: 'a', refresh: jest.fn(hang) }
    const walletB = {
      id: 'b',
      refresh: jest.fn(async () => {
        await snooze(4000)
      })
    }
    const { result, rerender, unmount } = renderHook(usePullToRefresh, {
      initialProps: walletA
    })
    act(() => {
      result.current.handleRefresh()
    })
    await advance(8000)

    rerender(walletB)
    expect(result.current.refreshing).toBe(false)
    act(() => {
      result.current.handleRefresh()
    })
    expect(walletB.refresh).toHaveBeenCalledTimes(1)
    // Its two limits and its 4 seconds, and none of the first wallet's:
    expect(jest.getTimerCount()).toBe(3)

    // The first wallet's 10 seconds pass in between:
    await advance(3999)
    expect(result.current.refreshing).toBe(true)
    await advance(1)
    expect(result.current.refreshing).toBe(false)
    expect(jest.getTimerCount()).toBe(0)
    unmount()
  })

  it('keeps spinning when the same wallet gets a new object', async () => {
    const refresh = async (): Promise<void> => {}
    const { result, rerender, unmount } = renderHook(usePullToRefresh, {
      initialProps: { id: 'a', refresh }
    })
    act(() => {
      result.current.handleRefresh()
    })
    rerender({ id: 'a', refresh })
    expect(result.current.refreshing).toBe(true)
    await advance(1000)
    expect(result.current.refreshing).toBe(false)
    unmount()
  })

  it('ends the spinner without a toast when the refresh fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const show = jest.spyOn(Airship, 'show')
    const error = new Error('No network')
    const { result, unmount } = renderHook(() =>
      usePullToRefresh({
        id: 'a',
        refresh: async () => {
          throw error
        }
      })
    )
    act(() => {
      result.current.handleRefresh()
    })
    await advance(1000)
    expect(result.current.refreshing).toBe(false)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith('Pull to refresh failed:', error)
    expect(show).not.toHaveBeenCalled()
    unmount()
  })

  it('clears its timers and sets no state once unmounted', async () => {
    let finishRefresh = (): void => {}
    let renderCount = 0
    const { result, unmount } = renderHook(() => {
      ++renderCount
      return usePullToRefresh({
        id: 'a',
        refresh: async () => {
          await new Promise<void>(resolve => {
            finishRefresh = resolve
          })
        }
      })
    })
    act(() => {
      result.current.handleRefresh()
    })
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const rendersBefore = renderCount
    unmount()
    expect(jest.getTimerCount()).toBe(0)

    finishRefresh()
    await advance(20000)
    expect(renderCount).toBe(rendersBefore)
    expect(consoleError).not.toHaveBeenCalled()
  })
})
