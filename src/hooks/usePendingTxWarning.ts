import type {
  EdgeCurrencyWallet,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'
import * as React from 'react'

import { showDevError } from '../components/services/AirshipInstance'
import { isEvmWallet } from '../util/CurrencyInfoHelpers'
import {
  hasPendingTransaction,
  isPendingTransaction
} from '../util/pendingTransactions'
import { useHandler } from './useHandler'

export interface PendingTxWarning {
  /** True while a pending transaction blocks the selected wallet */
  hasPendingTx: boolean
  /** Goes up when a blocked wallet settles, so the send can be built again */
  settledNonce: number
  /** Call this when a wallet refuses to spend because of a pending one */
  onSpendRefused: (refusingWallet: EdgeCurrencyWallet) => void
}

interface Watcher {
  wallet: EdgeCurrencyWallet
  handleRefusal: () => void
}

/**
 * Watches whether a pending transaction blocks sends from a wallet. A pending
 * send of the selected asset raises the warning on an EVM wallet, and a
 * refused spend raises it on any wallet. It clears once no asset of the wallet
 * has a pending transaction.
 */
export function usePendingTxWarning(
  wallet: EdgeCurrencyWallet | undefined,
  tokenId: EdgeTokenId,
  isSendingRef: React.RefObject<boolean>
): PendingTxWarning {
  const [blockedWallet, setBlockedWallet] = React.useState<
    EdgeCurrencyWallet | undefined
  >()
  const [settledNonce, setSettledNonce] = React.useState<number>(0)
  // The checks read this one, since they can run again before a render:
  const blockedWalletRef = React.useRef<EdgeCurrencyWallet | undefined>(
    undefined
  )
  const watcherRef = React.useRef<Watcher | undefined>(undefined)

  const onSpendRefused = useHandler((refusingWallet: EdgeCurrencyWallet) => {
    // A refusal can arrive after the user has picked another wallet:
    if (watcherRef.current?.wallet !== refusingWallet) return
    watcherRef.current.handleRefusal()
  })

  React.useEffect(() => {
    if (wallet == null) return

    let isMounted = true
    let isChecking = false
    let needsCheck = false
    let hasCheckedRefusal = false

    const setIsBlocked = (isBlocked: boolean): void => {
      blockedWalletRef.current = isBlocked ? wallet : undefined
      setBlockedWallet(blockedWalletRef.current)
    }

    const isBlockingSend = (tx: EdgeTransaction): boolean =>
      tx.tokenId === tokenId && tx.isSend && isPendingTransaction(tx)

    const checkWallet = async (): Promise<void> => {
      if (!isMounted) return
      if (blockedWalletRef.current === wallet) {
        const isPending = await hasPendingTransaction(wallet, tokenId)
        // Whatever asked for another check is newer than this answer:
        if (!isMounted || needsCheck || isPending) return
        setIsBlocked(false)
        setSettledNonce(nonce => nonce + 1)
      } else if (isEvmWallet(wallet)) {
        const txs = await wallet.getTransactions({ tokenId })
        if (!isMounted || needsCheck) return
        if (txs.some(isBlockingSend)) setIsBlocked(true)
      }
    }

    // Requests that arrive during a check fold into one more check after it:
    const runChecks = async (): Promise<void> => {
      needsCheck = true
      if (isChecking) return
      isChecking = true
      while (needsCheck) {
        needsCheck = false
        // The warning keeps its state when a history cannot be read:
        await checkWallet().catch((error: unknown) => {
          showDevError(error)
        })
      }
      isChecking = false
    }

    const requestCheck = (): void => {
      runChecks().catch((error: unknown) => {
        showDevError(error)
      })
    }

    const handleTxUpdate = (txs: EdgeTransaction[]): void => {
      hasCheckedRefusal = false
      if (isSendingRef.current) return
      if (isEvmWallet(wallet) && txs.some(isBlockingSend)) setIsBlocked(true)
      requestCheck()
    }

    const handleTxRemoved = (): void => {
      hasCheckedRefusal = false
      requestCheck()
    }

    // The blocking transaction may have settled while the spend was running.
    // One check per wallet event is enough to notice, and more would build the
    // send forever if the blocking transaction is in no history:
    const handleRefusal = (): void => {
      setIsBlocked(true)
      if (hasCheckedRefusal) return
      hasCheckedRefusal = true
      requestCheck()
    }

    watcherRef.current = { wallet, handleRefusal }
    requestCheck()

    const cleanups = [
      wallet.on('newTransactions', handleTxUpdate),
      wallet.on('transactionsChanged', handleTxUpdate),
      wallet.on('transactionsRemoved', handleTxRemoved)
    ]

    return () => {
      isMounted = false
      watcherRef.current = undefined
      for (const cleanup of cleanups) cleanup()
    }
  }, [isSendingRef, tokenId, wallet])

  return {
    hasPendingTx: wallet != null && blockedWallet === wallet,
    settledNonce,
    onSpendRefused
  }
}
