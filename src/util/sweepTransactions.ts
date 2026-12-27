import {
  type EdgeMemoryWallet,
  type EdgeSpendInfo,
  type EdgeTokenId,
  type EdgeTransaction,
  type EdgeTxAmount,
  InsufficientFundsError
} from 'edge-core-js'

import {
  addMigrationFee,
  checkMigrationFees,
  emptyTransaction,
  subtractPaidFees
} from './migrationFees'
import { getTxFeesByAsset } from './utils'

export interface SweepTransaction {
  transaction: EdgeTransaction
  /** The fee this send adds to the sweep */
  rowFee: EdgeTxAmount
}

/**
 * Builds one max send per asset, tokens first, without broadcasting any.
 *
 * The wallet's balances never change along the way, so each amount has to leave
 * out the fees that the earlier transactions will take from the same asset.
 */
export const makeSweepTransactions = async (params: {
  onError: (tokenId: EdgeTokenId, error: unknown) => void
  onTransaction: (tokenId: EdgeTokenId, result: SweepTransaction) => void
  publicAddress: string
  tokenIds: EdgeTokenId[]
  wallet: Pick<EdgeMemoryWallet, 'balanceMap' | 'getMaxSpendable' | 'makeSpend'>
}): Promise<void> => {
  const { onError, onTransaction, publicAddress, tokenIds, wallet } = params

  let feeTotals: ReadonlyMap<EdgeTokenId, string> = new Map()
  const pendingTxs: EdgeTransaction[] = []

  const makeSpendInfo = (tokenId: EdgeTokenId): EdgeSpendInfo => ({
    tokenId,
    spendTargets: [{ publicAddress }],
    networkFeeOption: 'standard',
    pendingTxs: [...pendingTxs]
  })

  // Only `makeSpend` needs the running totals, so look up the tokens together:
  const tokenMaxAmounts = new Map<EdgeTokenId, Promise<string>>()
  for (const tokenId of tokenIds) {
    if (tokenId == null) continue
    const maxAmount = wallet.getMaxSpendable(makeSpendInfo(tokenId))
    // The loop below reports any failure once it reaches this token:
    maxAmount.catch(() => {})
    tokenMaxAmounts.set(tokenId, maxAmount)
  }

  const makeSweepTransaction = async (
    tokenId: EdgeTokenId
  ): Promise<EdgeTransaction> => {
    const spendInfo = makeSpendInfo(tokenId)
    const makeSpend = async (nativeAmount: string): Promise<EdgeTransaction> =>
      await wallet.makeSpend({
        ...spendInfo,
        spendTargets: [{ publicAddress, nativeAmount }]
      })

    const maxAmount = await (tokenMaxAmounts.get(tokenId) ??
      wallet.getMaxSpendable(spendInfo))
    if (maxAmount === '0') throw new InsufficientFundsError({ tokenId })
    if (tokenId == null) {
      return await makeSpend(subtractPaidFees(feeTotals, tokenId, maxAmount))
    }

    const transaction = await makeSpend(maxAmount)
    // If this send also quotes its fee in its own token, then the max amount
    // already leaves room for the one-time fee:
    if (!feeTotals.has(tokenId) || getTxFeesByAsset(transaction).has(tokenId)) {
      return transaction
    }
    return await makeSpend(subtractPaidFees(feeTotals, tokenId, maxAmount))
  }

  const sortedTokenIds = [
    ...tokenIds.filter(tokenId => tokenId != null),
    ...tokenIds.filter(tokenId => tokenId == null)
  ]
  for (const tokenId of sortedTokenIds) {
    try {
      const transaction = await makeSweepTransaction(tokenId)
      const { rowFee, totals } = addMigrationFee(feeTotals, transaction)
      checkMigrationFees(wallet.balanceMap, totals)
      feeTotals = totals
      pendingTxs.push(emptyTransaction)
      onTransaction(tokenId, { transaction, rowFee })
    } catch (error: unknown) {
      onError(tokenId, error)
    }
  }
}
