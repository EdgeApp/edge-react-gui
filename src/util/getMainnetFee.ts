import type { EdgeTransaction } from 'edge-core-js'

/** The part of a transaction's fee that its wallet's mainnet balance pays. */
export function getMainnetFee(transaction: EdgeTransaction): string {
  const { networkFees } = transaction
  if (networkFees.length > 0) {
    return networkFees.find(fee => fee.tokenId == null)?.nativeAmount ?? '0'
  }
  // The core fills in `networkFees` for normal wallets but not memory wallets,
  // where most engines only give the older fields:
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  return transaction.parentNetworkFee ?? transaction.networkFee
}
