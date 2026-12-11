import * as React from 'react'

import { getSpecialCurrencyInfo } from '../constants/WalletAndCurrencyConstants'
import { logActivity } from '../util/logger'
import { useUnmount } from './useUnmount'

/** How long to wait before asking a wallet that refused to spend again. */
export const PENDING_FUNDS_RETRY_MS = 5000
/** Stop asking after a minute, and leave the refusal up. */
export const PENDING_FUNDS_RETRY_MAX = 12

interface PendingFundsRetry {
  /** Changes on each retry. List it in the dependencies of the effect. */
  nonce: number
  /**
   * Call first in the effect. Cancels a scheduled retry, and returns whether
   * this run is a retry. Any other run starts the count over.
   */
  begin: () => boolean
  /** Cancels a scheduled retry. */
  cancel: () => void
  /** Runs the effect again after a delay, up to the limit. */
  schedule: () => void
}

/**
 * Runs an effect again on a timer after a wallet refuses to spend with a
 * `PendingFundsError`. A wallet that holds sends while it syncs can still
 * refuse for a short while after the sync completes, so only the chains
 * flagged with `isSpendBlockedWhileSyncing` retry. `action` names the effect in
 * the log line written once the retries run out.
 */
export function usePendingFundsRetry(
  pluginId: string,
  action: string
): PendingFundsRetry {
  const [nonce, setNonce] = React.useState<number>(0)
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  )
  const retries = React.useRef<number>(0)
  const isRetry = React.useRef<boolean>(false)

  const cancel = (): void => {
    clearTimeout(timer.current)
  }

  const begin = (): boolean => {
    cancel()
    const wasRetry = isRetry.current
    isRetry.current = false
    if (!wasRetry) retries.current = 0
    return wasRetry
  }

  const schedule = (): void => {
    if (getSpecialCurrencyInfo(pluginId).isSpendBlockedWhileSyncing !== true) {
      return
    }
    if (retries.current >= PENDING_FUNDS_RETRY_MAX) {
      logActivity(
        `Gave up on a ${action} after ${retries.current} retries: ${pluginId} funds are still not spendable`
      )
      return
    }
    retries.current++
    cancel()
    timer.current = setTimeout(() => {
      isRetry.current = true
      setNonce(value => value + 1)
    }, PENDING_FUNDS_RETRY_MS)
  }

  useUnmount(cancel)

  return { nonce, begin, cancel, schedule }
}
