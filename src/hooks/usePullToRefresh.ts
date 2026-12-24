import type { EdgeCurrencyWallet } from 'edge-core-js'
import * as React from 'react'

import { useHandler } from './useHandler'

/** Keeps a quick refresh from flashing the spinner. */
const MIN_REFRESH_MS = 1000
/** Lets go of the spinner when a refresh hangs. */
const MAX_REFRESH_MS = 10000

interface PullToRefresh {
  refreshing: boolean
  handleRefresh: () => void
}

interface RefreshRun {
  walletId: string
  /** Clears the run's timers. */
  cancel: () => void
}

/**
 * Refreshes the wallet for a pull-to-refresh gesture, and holds `refreshing`
 * for at least 1 second and at most 10. Pulls while `refreshing` do nothing.
 *
 * A scene can swap its wallet without remounting, so a run belongs to the
 * wallet it was started for: another wallet neither shows nor waits for it.
 */
export function usePullToRefresh(
  wallet: Pick<EdgeCurrencyWallet, 'id' | 'refresh'>
): PullToRefresh {
  const [refreshingId, setRefreshingId] = React.useState<string | undefined>()

  // A run that is no longer in this ref has ended, so its late results are
  // ignored:
  const runRef = React.useRef<RefreshRun | undefined>(undefined)

  const handleRefresh = useHandler(() => {
    if (runRef.current?.walletId === wallet.id) return
    runRef.current?.cancel()

    let minimumPassed = false
    let refreshDone = false

    const finish = (): void => {
      if (runRef.current !== run) return
      run.cancel()
      runRef.current = undefined
      setRefreshingId(undefined)
    }

    const minimumTimer = setTimeout(() => {
      minimumPassed = true
      if (refreshDone) finish()
    }, MIN_REFRESH_MS)
    const maximumTimer = setTimeout(finish, MAX_REFRESH_MS)
    const run: RefreshRun = {
      walletId: wallet.id,
      cancel: () => {
        clearTimeout(minimumTimer)
        clearTimeout(maximumTimer)
      }
    }
    runRef.current = run
    setRefreshingId(wallet.id)

    wallet
      .refresh()
      .catch((error: unknown) => {
        console.warn('Pull to refresh failed:', error)
      })
      .finally(() => {
        refreshDone = true
        if (minimumPassed) finish()
      })
  })

  React.useEffect(
    () => () => {
      runRef.current?.cancel()
      runRef.current = undefined
    },
    []
  )

  return { refreshing: refreshingId === wallet.id, handleRefresh }
}
