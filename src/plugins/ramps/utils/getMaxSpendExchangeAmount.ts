import type {
  EdgeCurrencyWallet,
  EdgeDenomination,
  EdgeTokenId
} from 'edge-core-js'

import { getSpecialCurrencyInfo } from '../../../constants/WalletAndCurrencyConstants'
import { getNewAccountAddress } from '../../../util/newAccountAddress'
import { convertNativeToDenomination } from '../../../util/utils'

/** The most a wallet can sell, before the provider's deposit address is known. */
export async function getMaxSpendExchangeAmount(
  wallet: EdgeCurrencyWallet,
  tokenId: EdgeTokenId,
  denomination: EdgeDenomination
): Promise<string> {
  async function getDummyAddress(): Promise<string> {
    // The provider's deposit address may have no account yet:
    const newAccountAddress = await getNewAccountAddress(wallet)
    if (newAccountAddress != null) return newAccountAddress

    const pluginId = wallet.currencyInfo.pluginId
    const { dummyPublicAddress, maxSellAddressType } =
      getSpecialCurrencyInfo(pluginId)
    if (maxSellAddressType != null) {
      const addresses = await wallet.getAddresses({ tokenId: null })
      const address = addresses.find(
        address => address.addressType === maxSellAddressType
      )
      if (address != null) return address.publicAddress
    }
    if (dummyPublicAddress != null) {
      return dummyPublicAddress
    }
    const addresses = await wallet.getAddresses({ tokenId: null })
    if (addresses.length === 0) throw new Error('No address to price')
    return addresses[0].publicAddress
  }
  // Sell providers lock the deposit amount, and the send happens minutes
  // later at the standard fee. Pricing the max at the high fee leaves a
  // cushion so a fee refresh in between does not cause InsufficientFunds:
  const maxSpendNativeAmount = await wallet.getMaxSpendable({
    tokenId,
    networkFeeOption: 'high',
    spendTargets: [{ publicAddress: await getDummyAddress() }]
  })
  const maxSpendExchangeAmount = convertNativeToDenomination(
    denomination.multiplier
  )(maxSpendNativeAmount)
  return maxSpendExchangeAmount
}
