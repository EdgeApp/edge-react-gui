import type { EdgeAccount, EdgeTokenId } from 'edge-core-js'

import type { EdgeAsset, StringMap } from '../../../types/types'
import { findTokenIdByNetworkLocation } from '../../../util/CurrencyInfoHelpers'
import type { ProviderToken } from '../../gui/fiatProviderTypes'
import { addTokenToArray } from '../../gui/util/providerUtils'
import { asMoonpayCurrency, type MoonpayCurrency } from './moonpayRampTypes'

/** MoonPay `metadata.networkCode` -> Edge currency pluginId. */
export const MOONPAY_NETWORK_CODE_PLUGINID_MAP: StringMap = {
  algorand: 'algorand',
  arbitrum: 'arbitrum',
  avalanche_c_chain: 'avalanche',
  base: 'base',
  binance_smart_chain: 'binancesmartchain',
  bitcoin: 'bitcoin',
  bitcoin_cash: 'bitcoincash',
  cardano: 'cardano',
  cosmos: 'cosmoshub',
  dogecoin: 'dogecoin',
  ethereum: 'ethereum',
  hedera: 'hedera',
  litecoin: 'litecoin',
  optimism: 'optimism',
  osmosis: 'osmosis',
  polygon: 'polygon',
  ripple: 'ripple',
  solana: 'solana',
  s_sonic: 'sonic',
  stellar: 'stellar',
  sui: 'sui',
  tezos: 'tezos',
  tron: 'tron',
  ton: 'ton',
  zksync: 'zksync'
}

// MoonPay reports some native assets with the burn address as their contract.
const MOONPAY_BURN_ADDRESS = '0x0000000000000000000000000000000000000000'

/**
 * Contracts MoonPay reports for a network's native asset, other than the burn
 * address. Keyed by MoonPay `networkCode`, lowercase.
 */
const MOONPAY_NATIVE_CONTRACTS: StringMap = {
  // Polygon's native-token precompile, used by `matic_polygon`:
  polygon: '0x0000000000000000000000000000000000001010'
}

export interface MoonpayCurrencyMetadata {
  contractAddress: string | null
  networkCode: string
}

/**
 * The token contract named by the `metadata` of a MoonPay crypto currency, or
 * null when it names its network's native asset.
 */
export const getMoonpayTokenContract = (
  metadata: MoonpayCurrencyMetadata
): string | null => {
  const { contractAddress, networkCode } = metadata
  if (contractAddress == null) return null
  const contract = contractAddress.toLowerCase()
  if (
    contract === MOONPAY_BURN_ADDRESS ||
    contract === MOONPAY_NATIVE_CONTRACTS[networkCode]
  ) {
    return null
  }
  return contractAddress
}

/**
 * Resolve the `metadata` of a MoonPay crypto currency to the one Edge asset it
 * names. Returns undefined when Edge has no plugin for the network or no token
 * with that contract, so callers never guess an asset from a ticker.
 */
export const resolveMoonpayAsset = (
  account: EdgeAccount,
  metadata: MoonpayCurrencyMetadata
): EdgeAsset | undefined => {
  const pluginId = MOONPAY_NETWORK_CODE_PLUGINID_MAP[metadata.networkCode]
  if (pluginId == null) return undefined

  // Native asset for this network:
  const contractAddress = getMoonpayTokenContract(metadata)
  if (contractAddress == null) return { pluginId, tokenId: null }

  const tokenId = findTokenIdByNetworkLocation({
    account,
    pluginId,
    networkLocation: { contractAddress }
  })
  if (tokenId === undefined) return undefined
  return { pluginId, tokenId }
}

/**
 * Add a MoonPay currency to the provider tokens for its network. Two MoonPay
 * codes can name the same Edge asset while MoonPay renames one, so a suspended
 * code never replaces a code that is still trading.
 */
export const addMoonpayToken = (
  tokenId: EdgeTokenId,
  currency: MoonpayCurrency,
  tokens: ProviderToken[]
): void => {
  const existing = tokens.find(token => token.tokenId === tokenId)
  if (
    existing != null &&
    currency.isSuspended === true &&
    asMoonpayCurrency(existing.otherInfo).isSuspended !== true
  ) {
    return
  }
  addTokenToArray({ tokenId, otherInfo: currency }, tokens)
}
