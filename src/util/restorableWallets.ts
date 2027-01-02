import type { EdgeWalletInfoFull } from 'edge-core-js'

/**
 * Finds the archived and deleted wallets that the user can restore. These are
 * only currency wallets, since the app does not list any other kind.
 */
export function getRestorableWallets(
  allKeys: EdgeWalletInfoFull[]
): EdgeWalletInfoFull[] {
  return allKeys.filter(
    ({ archived, deleted, type }) =>
      (archived || deleted) && type.startsWith('wallet:')
  )
}
