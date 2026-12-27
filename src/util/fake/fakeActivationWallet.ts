import { add, gte, lt, sub } from 'biggystring'
import {
  type EdgeCurrencyWallet,
  type EdgeSpendInfo,
  type EdgeTokenId,
  type EdgeTransaction,
  InsufficientFundsError
} from 'edge-core-js'

/** What it costs to activate the receiving account. */
export const FAKE_ACTIVATION_FEE = '100'

export type FakeActivationWallet = Pick<
  EdgeCurrencyWallet,
  | 'balanceMap'
  | 'broadcastTx'
  | 'getMaxSpendable'
  | 'makeSpend'
  | 'saveTx'
  | 'signTx'
>

/**
 * A wallet on a chain like HyperCore, where sends are free except for one
 * dollar-token fee on the first send to a new account. The real engine polls for
 * balances, so by default they do not change after a broadcast.
 */
export const makeFakeActivationWallet = (opts: {
  balances: Array<[EdgeTokenId, string]>
  /** The tokens that can pay the fee, in the order the chain picks them */
  dollarTokenIds: string[]
  /** True to act as if a balance poll follows each broadcast */
  refreshBalances?: boolean
}): { broadcasts: EdgeTransaction[]; wallet: FakeActivationWallet } => {
  const { dollarTokenIds, refreshBalances = false } = opts
  const balanceMap = new Map(opts.balances)
  const broadcasts: EdgeTransaction[] = []

  const getBalance = (tokenId: EdgeTokenId): string =>
    balanceMap.get(tokenId) ?? '0'

  const wallet: FakeActivationWallet = {
    balanceMap,

    async getMaxSpendable(spendInfo: EdgeSpendInfo) {
      const { tokenId } = spendInfo
      const balance = getBalance(tokenId)
      const mustPay =
        broadcasts.length === 0 &&
        !dollarTokenIds.some(
          id => id !== tokenId && gte(getBalance(id), FAKE_ACTIVATION_FEE)
        )
      const maxAmount = mustPay ? sub(balance, FAKE_ACTIVATION_FEE) : balance
      if (!gte(maxAmount, '1')) throw new InsufficientFundsError({ tokenId })
      return maxAmount
    },

    async makeSpend(spendInfo: EdgeSpendInfo) {
      const { spendTargets, tokenId } = spendInfo
      const nativeAmount = spendTargets[0].nativeAmount ?? '0'
      if (lt(getBalance(tokenId), nativeAmount)) {
        throw new InsufficientFundsError({ tokenId })
      }

      const networkFees: EdgeTransaction['networkFees'] = []
      if (broadcasts.length === 0) {
        const feeTokenId = dollarTokenIds.find(id =>
          gte(
            getBalance(id),
            add(FAKE_ACTIVATION_FEE, id === tokenId ? nativeAmount : '0')
          )
        )
        if (feeTokenId == null) {
          throw new InsufficientFundsError({ tokenId: dollarTokenIds[0] })
        }
        networkFees.push({
          tokenId: feeTokenId,
          nativeAmount: FAKE_ACTIVATION_FEE
        })
      }
      return {
        blockHeight: 0,
        currencyCode: '',
        date: 0,
        isSend: true,
        memos: [],
        nativeAmount: `-${nativeAmount}`,
        networkFee: '0',
        networkFees,
        ourReceiveAddresses: [],
        signedTx: '',
        tokenId,
        txid: '',
        walletId: ''
      }
    },

    async signTx(transaction: EdgeTransaction) {
      return transaction
    },

    async broadcastTx(transaction: EdgeTransaction) {
      broadcasts.push(transaction)
      if (refreshBalances) {
        const { nativeAmount, networkFees, tokenId } = transaction
        balanceMap.set(tokenId, add(getBalance(tokenId), nativeAmount))
        for (const fee of networkFees) {
          balanceMap.set(
            fee.tokenId,
            sub(getBalance(fee.tokenId), fee.nativeAmount)
          )
        }
      }
      return transaction
    },

    async saveTx() {}
  }
  return { broadcasts, wallet }
}
