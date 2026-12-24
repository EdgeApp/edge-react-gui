import type { EdgeCurrencyWallet } from 'edge-core-js'
import * as React from 'react'

import { getSpecialCurrencyInfo } from '../constants/WalletAndCurrencyConstants'

/**
 * Whether a wallet on this chain is still too early in its sync to spend.
 *
 * Only chains flagged with `isSpendBlockedWhileSyncing` are ever blocked.
 * The cutoff is a complete sync (a ratio of 1), not the `DONE_THRESHOLD` the
 * balance display uses, because these engines refuse a spend until their
 * scan finishes and a 99.9% ratio still covers thousands of unscanned blocks.
 */
export const isSpendBlockedBySync = (
  pluginId: string,
  totalRatio: number
): boolean =>
  getSpecialCurrencyInfo(pluginId).isSpendBlockedWhileSyncing === true &&
  totalRatio < 1

/**
 * Tracks whether spending from a wallet is blocked until it finishes syncing,
 * re-rendering as the sync progresses so a disabled confirmation re-arms in
 * place. Returns false while there is no wallet.
 */
export function useSyncBlockedSpend(
  wallet: EdgeCurrencyWallet | undefined
): boolean {
  // Re-render on every sync status change. Since [] !== [], an empty array
  // forces the update:
  const [, rerender] = React.useState([])

  React.useEffect(() => {
    if (wallet == null) return
    return wallet.watch('syncStatus', () => {
      rerender([])
    })
  }, [wallet])

  if (wallet == null) return false
  // Chains without the flag never read the sync status:
  const { pluginId } = wallet.currencyInfo
  if (getSpecialCurrencyInfo(pluginId).isSpendBlockedWhileSyncing !== true) {
    return false
  }
  return isSpendBlockedBySync(pluginId, wallet.syncStatus.totalRatio)
}
