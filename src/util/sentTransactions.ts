import type {
  EdgeCurrencyWallet,
  EdgeMemoryWallet,
  EdgeTransaction
} from 'edge-core-js'

import { showError } from '../components/services/AirshipInstance'

/**
 * Saves a transaction that is already on the network. The funds have moved, so
 * a failure here is worth showing, but does not make the send a failure.
 */
export const saveSentTransaction = async (
  wallet: Pick<EdgeCurrencyWallet | EdgeMemoryWallet, 'saveTx'>,
  transaction: EdgeTransaction
): Promise<void> => {
  try {
    await wallet.saveTx(transaction)
  } catch (error: unknown) {
    showError(error)
  }
}
