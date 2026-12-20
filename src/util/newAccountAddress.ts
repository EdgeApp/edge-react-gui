import type { EdgeCurrencyWallet } from 'edge-core-js'
import { ethers } from 'ethers'

/** Chains where a transfer that creates an account costs extra (EIP-2780). */
const NEW_ACCOUNT_GAS_PLUGIN_IDS = ['ethereum', 'sepolia']

/**
 * Returns an address with no account, for pricing a spend whose real recipient
 * is not known yet and may be new. Returns undefined on chains where a new
 * recipient costs the same as an existing one.
 */
export const getNewAccountAddress = async (
  wallet: EdgeCurrencyWallet
): Promise<string | undefined> => {
  if (!NEW_ACCOUNT_GAS_PLUGIN_IDS.includes(wallet.currencyInfo.pluginId)) return

  // The last 20 bytes of a hash, so nobody holds a key for this address. Each
  // wallet gets its own, so funding one cannot skew the fee for everybody:
  const addresses = await wallet.getAddresses({ tokenId: null })
  if (addresses.length === 0) return
  return ethers.utils.hexDataSlice(
    ethers.utils.id(addresses[0].publicAddress),
    12
  )
}
