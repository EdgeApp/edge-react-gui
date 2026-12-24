import { describe, expect, it } from '@jest/globals'
import type { EdgeCurrencyWallet } from 'edge-core-js'

import { getResyncWalletMessage } from '../../actions/ResyncWalletModalActions'
import { lstrings } from '../../locales/strings'

const makeWallet = (pluginId: string): EdgeCurrencyWallet =>
  ({
    currencyInfo: { pluginId, currencyCode: 'XXX', displayName: pluginId },
    name: 'My Wallet'
  } as unknown as EdgeCurrencyWallet)

const question = `${lstrings.fragment_wallets_resync_wallet_first_confirm_message_mobile}My Wallet?`

describe('getResyncWalletMessage', () => {
  it('warns that spending stops on a chain that holds spends while syncing', () => {
    expect(getResyncWalletMessage(makeWallet('zcash'))).toBe(
      `${question}\n\n${lstrings.fragment_wallets_resync_spend_blocked_message}`
    )
    expect(getResyncWalletMessage(makeWallet('piratechain'))).toBe(
      `${question}\n\n${lstrings.fragment_wallets_resync_spend_blocked_message}`
    )
  })

  it('asks only the question on other chains', () => {
    expect(getResyncWalletMessage(makeWallet('bitcoin'))).toBe(question)
  })
})
