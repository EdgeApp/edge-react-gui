import type { EdgeCurrencyWallet, EdgeTransaction } from 'edge-core-js'
import * as React from 'react'
import type { AirshipBridge } from 'react-native-airship'

import { useAsyncEffect } from '../../hooks/useAsyncEffect'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import {
  findPendingTransaction,
  isPendingTransaction
} from '../../util/pendingTransactions'
import { ButtonsView } from '../buttons/ButtonsView'
import {
  Airship,
  showDevError,
  showError,
  showToast
} from '../services/AirshipInstance'
import { Paragraph } from '../themed/EdgeText'
import { EdgeModal } from './EdgeModal'

let isModalShowing = false

interface PendingTxModalProps {
  bridge: AirshipBridge<EdgeTransaction | undefined>
  wallet: EdgeCurrencyWallet
}

export const PendingTxModal: React.FC<PendingTxModalProps> = props => {
  const { bridge, wallet } = props
  const [pendingTransaction, setPendingTransaction] =
    React.useState<EdgeTransaction | null>(null)

  const handleCancel = useHandler(() => {
    bridge.resolve(undefined)
  })

  const handleGoToTransaction = useHandler(async () => {
    // Check again, since transactions may have settled in the meantime:
    if (
      pendingTransaction != null &&
      (await isStillPending(wallet, pendingTransaction))
    ) {
      bridge.resolve(pendingTransaction)
      return
    }
    const { blocking, loadError } = await findPendingTransaction(wallet)
    if (blocking == null && loadError != null) {
      showError(loadError)
      return
    }
    if (blocking == null) showToast(lstrings.pending_transactions_settled)
    bridge.resolve(blocking)
  })

  useAsyncEffect(
    async () => {
      const { blocking, loadError } = await findPendingTransaction(wallet)
      if (loadError != null) showDevError(loadError)
      setPendingTransaction(blocking ?? null)
    },
    [wallet],
    'PendingTxModal'
  )

  return (
    <EdgeModal
      bridge={bridge}
      title={lstrings.pending_transaction_modal_title}
      onCancel={handleCancel}
    >
      <Paragraph>{lstrings.pending_transaction_modal_message}</Paragraph>

      <ButtonsView
        primary={{
          label: lstrings.pending_transaction_modal_go_to_transaction,
          onPress: handleGoToTransaction
        }}
        layout="column"
      />
    </EdgeModal>
  )
}

/**
 * Shows the pending transaction modal. Only an EVM wallet has one transaction
 * that blocks the rest, and callers handle other wallets themselves.
 * Uses a mutex to prevent multiple instances.
 * Returns the transaction the user asked to see, for the caller to open.
 */
export async function showPendingTxModal(
  wallet: EdgeCurrencyWallet
): Promise<EdgeTransaction | undefined> {
  // Bail if we are currently showing the modal:
  if (isModalShowing) return

  isModalShowing = true

  try {
    return await Airship.show<EdgeTransaction | undefined>(bridge => (
      <PendingTxModal bridge={bridge} wallet={wallet} />
    ))
  } catch (error) {
    showError(error)
  } finally {
    isModalShowing = false
  }
}

/** Assumes so when the asset's history cannot be read */
async function isStillPending(
  wallet: EdgeCurrencyWallet,
  transaction: EdgeTransaction
): Promise<boolean> {
  const { tokenId, txid } = transaction
  try {
    const txs = await wallet.getTransactions({ tokenId })
    return txs.some(tx => tx.txid === txid && isPendingTransaction(tx))
  } catch (error: unknown) {
    showDevError(error)
    return true
  }
}
