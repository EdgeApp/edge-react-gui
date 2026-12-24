import type { EdgeCurrencyWallet } from 'edge-core-js'
import * as React from 'react'

import { ButtonsModal } from '../components/modals/ButtonsModal'
import { Airship } from '../components/services/AirshipInstance'
import { getSpecialCurrencyInfo } from '../constants/WalletAndCurrencyConstants'
import { lstrings } from '../locales/strings'
import type { ThunkAction } from '../types/reduxTypes'
import { getWalletName } from '../util/CurrencyWalletHelpers'

/**
 * The resync confirmation's message. A wallet on a chain that holds spends
 * until its sync completes also warns that sending, swapping and staking stop
 * for the length of the resync.
 */
export function getResyncWalletMessage(wallet: EdgeCurrencyWallet): string {
  const question = `${
    lstrings.fragment_wallets_resync_wallet_first_confirm_message_mobile
  }${getWalletName(wallet)}?`
  const { isSpendBlockedWhileSyncing } = getSpecialCurrencyInfo(
    wallet.currencyInfo.pluginId
  )
  if (isSpendBlockedWhileSyncing !== true) return question
  return `${question}\n\n${lstrings.fragment_wallets_resync_spend_blocked_message}`
}

export function showResyncWalletModal(
  walletId: string
): ThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    const state = getState()
    const { currencyWallets } = state.core.account
    const wallet = currencyWallets[walletId]

    const resolveValue = await Airship.show<'confirm' | 'cancel' | undefined>(
      bridge => (
        <ButtonsModal
          bridge={bridge}
          title={lstrings.fragment_wallets_resync_wallet}
          message={getResyncWalletMessage(wallet)}
          buttons={{
            confirm: { label: lstrings.string_resync },
            cancel: { label: lstrings.string_cancel_cap }
          }}
        />
      )
    )

    if (resolveValue === 'confirm') {
      await wallet.resyncBlockchain()
    }
  }
}
