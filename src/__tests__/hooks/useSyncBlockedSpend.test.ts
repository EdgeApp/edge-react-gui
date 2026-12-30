import { describe, expect, it } from '@jest/globals'
import { act, renderHook } from '@testing-library/react-native'
import type { EdgeCurrencyWallet, EdgeSyncStatus } from 'edge-core-js'

import {
  isSpendBlockedBySync,
  useSyncBlockedSpend
} from '../../hooks/useSyncBlockedSpend'

/**
 * A wallet whose sync status can be pushed from the test, with the same
 * `watch` contract core wallets have.
 */
const makeWallet = (
  pluginId: string,
  totalRatio: number
): {
  wallet: EdgeCurrencyWallet
  setRatio: (ratio: number) => void
  watchCount: () => number
} => {
  const callbacks: Array<(status: EdgeSyncStatus) => void> = []
  const fake = {
    currencyInfo: { pluginId },
    syncStatus: { totalRatio },
    watch: (name: string, callback: (status: EdgeSyncStatus) => void) => {
      if (name === 'syncStatus') callbacks.push(callback)
      return () => {}
    }
  }
  const setRatio = (ratio: number): void => {
    fake.syncStatus = { totalRatio: ratio }
    for (const callback of callbacks) callback(fake.syncStatus)
  }
  return {
    wallet: fake as unknown as EdgeCurrencyWallet,
    setRatio,
    watchCount: () => callbacks.length
  }
}

describe('isSpendBlockedBySync', () => {
  it('blocks a flagged chain until the sync completes', () => {
    expect(isSpendBlockedBySync('zcash', 0.5)).toBe(true)
    expect(isSpendBlockedBySync('zcash', 0.9995)).toBe(true)
    expect(isSpendBlockedBySync('piratechain', 0.9995)).toBe(true)
    expect(isSpendBlockedBySync('zcash', 1)).toBe(false)
  })

  it('never blocks a chain without the flag', () => {
    expect(isSpendBlockedBySync('bitcoin', 0)).toBe(false)
    expect(isSpendBlockedBySync('ethereum', 0.5)).toBe(false)
  })
})

describe('useSyncBlockedSpend', () => {
  it('returns false without a wallet', () => {
    const rendered = renderHook(() => useSyncBlockedSpend(undefined))
    expect(rendered.result.current).toBe(false)
  })

  it('re-arms once the wallet finishes syncing', () => {
    const { wallet, setRatio } = makeWallet('zcash', 0.4)
    const rendered = renderHook(() => useSyncBlockedSpend(wallet))
    expect(rendered.result.current).toBe(true)

    act(() => {
      setRatio(0.9995)
    })
    expect(rendered.result.current).toBe(true)

    act(() => {
      setRatio(1)
    })
    expect(rendered.result.current).toBe(false)
  })

  it('stays false for a syncing wallet on an unflagged chain', () => {
    const { wallet, watchCount } = makeWallet('bitcoin', 0.2)
    const rendered = renderHook(() => useSyncBlockedSpend(wallet))
    expect(rendered.result.current).toBe(false)
    // Its sync updates would only re-render the scene for nothing:
    expect(watchCount()).toBe(0)
  })
})
