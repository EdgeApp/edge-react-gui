import { asMaybe, asObject, asString } from 'cleaners'
import type {
  EdgeCurrencyWallet,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'

export interface PendingSearch {
  /** The pending transaction that has to settle first */
  blocking?: EdgeTransaction
  /** Set when some asset's history could not be read */
  loadError?: unknown
}

const asNonceParams = asMaybe(asObject({ nonceUsed: asString }))

/**
 * Whether a transaction can still be mined. A dropped or failed one is
 * settled, even though it never confirms.
 */
export function isPendingTransaction(tx: EdgeTransaction): boolean {
  return tx.confirmations === 'unconfirmed' || tx.confirmations === 0
}

/** Whether the engine refused to spend because of a pending transaction */
export function isPendingTransactionError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message === 'Unexpected pending transactions'
  )
}

/**
 * Finds the pending transaction that blocks an EVM wallet, on any asset.
 */
export async function findPendingTransaction(
  wallet: EdgeCurrencyWallet
): Promise<PendingSearch> {
  const { pending, loadError } = await readPendingTransactions(
    wallet,
    listNonceAssets(wallet)
  )
  return { blocking: pickBlocking(pending), loadError }
}

/**
 * Whether any asset of a wallet has a pending transaction. Looks at the given
 * asset first and stops at the first match. Throws when it finds none but
 * could not read every asset.
 */
export async function hasPendingTransaction(
  wallet: EdgeCurrencyWallet,
  firstTokenId: EdgeTokenId
): Promise<boolean> {
  const { pending, loadError } = await readPendingTransactions(
    wallet,
    new Set([firstTokenId, ...listNonceAssets(wallet)]),
    { stopAtFirst: true }
  )
  if (pending.length > 0) return true
  if (loadError != null) throw loadError
  return false
}

/**
 * Reads one asset at a time, since the first pass loads the metadata files
 * that the later ones reuse. An unreadable asset does not stop the search.
 */
async function readPendingTransactions(
  wallet: EdgeCurrencyWallet,
  tokenIds: Set<EdgeTokenId>,
  opts: { stopAtFirst?: boolean } = {}
): Promise<{ pending: EdgeTransaction[]; loadError?: Error }> {
  const { stopAtFirst = false } = opts
  const pending: EdgeTransaction[] = []
  let loadError: Error | undefined
  for (const tokenId of tokenIds) {
    try {
      const txs = await wallet.getTransactions({ tokenId })
      pending.push(...txs.filter(isPendingTransaction))
    } catch (error: unknown) {
      loadError = error instanceof Error ? error : new Error(String(error))
    }
    if (stopAtFirst && pending.length > 0) break
  }
  return { pending, loadError }
}

/**
 * All assets of an EVM wallet share one nonce sequence. A transaction on a
 * token the user has since disabled still holds its place in it.
 */
function listNonceAssets(wallet: EdgeCurrencyWallet): Set<EdgeTokenId> {
  const { allTokens } = wallet.currencyConfig
  return new Set<EdgeTokenId>([
    null,
    ...wallet.enabledTokenIds,
    ...[...wallet.balanceMap.keys()].filter(
      tokenId => tokenId != null && allTokens[tokenId] != null
    )
  ])
}

/**
 * The lowest nonce blocks the rest. Dates cannot decide this alone, since an
 * accelerated transaction keeps its nonce and gets a new date.
 */
function pickBlocking(txs: EdgeTransaction[]): EdgeTransaction | undefined {
  const rows = txs.map(tx => ({
    tx,
    nonce: Number(asNonceParams(tx.otherParams)?.nonceUsed ?? Infinity)
  }))
  rows.sort((a, b) =>
    a.nonce === b.nonce ? a.tx.date - b.tx.date : a.nonce - b.nonce
  )
  return rows[0]?.tx
}
