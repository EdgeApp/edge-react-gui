import type {
  EdgeCurrencyWallet,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'
import * as React from 'react'

import { showError } from '../components/services/AirshipInstance'
import { makeBurstRunner } from '../util/burstRunner'
import { useHandler } from './useHandler'

interface Output {
  atEnd: boolean
  transactions: EdgeTransaction[]
  requestMore: () => void
}

interface TransactionListOptions {
  searchString?: string
  spamThreshold?: string
}

/**
 * Streams transactions from a wallet.
 *
 * Changing the wallet, tokenId, or search term will reset
 * the transaction list and start the stream from the beginning.
 * The list will not go all the way to the end at first,
 * so call the `requestMore` method to request more transactions,
 * until `atEnd` becomes true.
 */
export function useTransactionList(
  wallet: EdgeCurrencyWallet,
  tokenId: EdgeTokenId,
  opts: TransactionListOptions = {}
): Output {
  const { searchString = '', spamThreshold = '0' } = opts

  const requestMore = React.useRef(() => {})

  // Ignore changes to the spamThreshold unless it's changing to or from 0
  // This prevents starting the stream over when the exchange rate changes
  const spamThresholdRef = React.useRef(spamThreshold)
  if (
    spamThreshold !== spamThresholdRef.current &&
    (spamThreshold === '0' || spamThresholdRef.current === '0')
  ) {
    spamThresholdRef.current = spamThreshold
  }

  // The effect maintains internal mutable state,
  // and then calls `setOutput` to expose it atomically.
  const [output, setOutput] = React.useState<Omit<Output, 'requestMore'>>({
    atEnd: false,
    transactions: []
  })

  // This effect runs when the wallet or search term change.
  // It resets the stream to the beginning each time it runs,
  // so we don't want it to self-trigger.
  React.useEffect(() => {
    // Reset our mutable state to an empty list:
    let atEnd = false
    const changedTxs = new Map<string, EdgeTransaction>()
    const streamedTxs: EdgeTransaction[] = []

    // Sends the mutable state to React,
    // merging the two transaction lists together:
    function requestRender(): void {
      const mergedTxs = streamedTxs.filter(tx => !changedTxs.has(tx.txid))
      mergedTxs.push(...changedTxs.values())
      mergedTxs.sort((a, b) => b.date - a.date)

      setOutput({
        atEnd,
        transactions: mergedTxs
      })
    }
    requestRender()

    // Each restart reads every loaded row again, and a large batch of
    // transactions arrives as many events, so those share their restarts:
    const restarter = makeBurstRunner(restartStream)

    // If the transaction list changes, we should restart the stream,
    // but don't delete the transactions we have so far.
    // Instead, just start re-writing the mutable array until
    // we get to the end.
    const cleanupNew = wallet.on('newTransactions', txs => {
      let relevant = false
      for (const tx of txs) {
        if (tx.tokenId === tokenId) {
          relevant = true
        }
      }
      if (relevant) restarter.run()
    })

    // Don't restart the stream if a transaction changes,
    // but just overlay the new transactions over the old ones:
    const cleanupChanged = wallet.on('transactionsChanged', txs => {
      // Make a set of existing transactions:
      const existingTxidsSet = new Set<string>()
      streamedTxs.forEach(tx => existingTxidsSet.add(tx.txid))
      const oldestTx = streamedTxs[streamedTxs.length - 1]

      // Figure out what type of change this is:
      let resync = false
      let relevant = false
      for (const tx of txs) {
        // Another asset's transaction can never be in this list:
        if (tx.tokenId !== tokenId) continue
        if (!existingTxidsSet.has(tx.txid)) {
          // If we don't have this transaction,
          // but it's above the bottom of our list,
          // then we have problem and need a refresh.
          if (oldestTx == null || tx.date >= oldestTx.date) {
            resync = true
          }
        } else {
          // Stomp our existing transaction with the same id:
          relevant = true
          changedTxs.set(tx.txid, tx)
        }
      }

      // The restart may have to wait, so show what we have either way:
      if (relevant) requestRender()
      if (resync) restarter.run()
    })

    const cleanupRemoved = wallet.on('transactionsRemoved', () => {
      restarter.run()
    })

    // Constructs a new stream, then updates `cleanupStream` and `requestMore`:
    let cleanupStream = (): void => {}
    function restartStream(): void {
      // If this gets set to `true`, the current stream is closed,
      // so we shouldn't do any more state updates,
      // even if a lingering promise resolves:
      let closed = false

      // Keep track of how many transactions we have read,
      // so we can insert them at the right place:
      let offset = 0

      // We have a pending promise if this is true, so don't call `next`:
      let busy = false

      const stream = wallet.streamTransactions({
        batchSize: 30,
        firstBatchSize: 10,
        searchString,
        spamThreshold: spamThresholdRef.current,
        tokenId
      })

      cleanupStream()
      cleanupStream = () => {
        closed = true
        if (stream.return != null)
          stream.return().catch((err: unknown) => {
            showError(err)
          })
      }

      requestMore.current = () => {
        if (busy) return
        busy = true
        stream.next().then(
          result => {
            busy = false
            if (closed) return
            if (result.done === true) {
              atEnd = true
              streamedTxs.splice(offset, Infinity) // Trim stragglers
              requestRender()
            } else {
              const { value } = result
              streamedTxs.splice(offset, value.length, ...value)
              offset += value.length
              requestRender()
              if (offset < streamedTxs.length) requestMore.current()
            }
          },
          (error: unknown) => {
            busy = false
            showError(error)
          }
        )
      }

      // Do the first loop:
      requestMore.current()
    }

    // Start the first stream:
    restartStream()

    return () => {
      cleanupNew()
      cleanupChanged()
      cleanupRemoved()
      restarter.stop()
      cleanupStream()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchString, spamThresholdRef.current, tokenId, wallet])

  return {
    ...output,
    requestMore: useHandler(() => {
      requestMore.current()
    })
  }
}
