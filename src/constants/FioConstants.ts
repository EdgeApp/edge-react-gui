import type { EdgeAccount, EdgeCurrencyConfig, EdgeTokenId } from 'edge-core-js'

import type { EdgeAsset } from '../types/types'
import { getTokenId } from '../util/CurrencyInfoHelpers'
import { fioChainCodeToPluginId, getFioAssets } from '../util/fioCodes'

export { tokenIdToFioCode } from '../util/fioCodes'

export interface FioValidationResult {
  isValid: boolean
  error?: string
  fioChainCode?: string
  fioTokenCode?: string
}

export const fioCodeToEdgeAsset = (
  account: EdgeAccount,
  fioChainCode: string,
  fioTokenCode: string
): EdgeAsset | undefined => {
  const fioAssets = getFioAssets()

  const pluginId =
    // Check the table first:
    fioChainCodeToPluginId(fioChainCode) ??
    // Otherwise, just match the main currency code:
    Object.keys(account.currencyConfig).find(
      pluginId =>
        account.currencyConfig[pluginId].currencyInfo.currencyCode ===
        fioChainCode
    )

  // Bail out if we don't know about this chain:
  if (pluginId == null) return

  // If the token code matches the chain code, we want the main asset:
  if (fioTokenCode === fioChainCode) return { pluginId, tokenId: null }

  // Find the token being asked for:
  const fioTokens = fioAssets[pluginId]?.tokenCodes ?? {}
  const tokenId =
    // Check the special token mappings for this chain:
    Object.keys(fioTokens).find(
      tokenId => fioTokens[tokenId] === fioTokenCode
    ) ??
    // Otherwise, do a normal token lookup:
    getTokenId(account.currencyConfig[pluginId], fioTokenCode)

  // Bail out if we couldn't find a matching token:
  if (tokenId === undefined) return

  return { pluginId, tokenId }
}

/**
 * Validate if an Edge asset can be converted to FIO codes using the whitelist
 * TODO: Integrate into the rest of FIO utils
 */
export const validateFioAsset = (
  currencyConfig: EdgeCurrencyConfig,
  tokenId: EdgeTokenId
): FioValidationResult => {
  const fioAssets = getFioAssets()
  const { pluginId } = currencyConfig.currencyInfo

  // Check if this plugin is supported
  const fioAsset = fioAssets[pluginId]
  if (fioAsset == null) {
    return {
      isValid: false,
      error: `${currencyConfig.currencyInfo.displayName} is not supported by FIO Protocol`
    }
  }

  const fioChainCode = fioAsset.chainCode

  // For native assets (tokenId is null)
  if (tokenId == null) {
    return {
      isValid: true,
      fioChainCode,
      fioTokenCode: fioChainCode
    }
  }

  // For tokens, check if the token is in the whitelist
  const fioTokenCode = fioAsset.tokenCodes?.[tokenId]
  if (fioTokenCode == null) {
    const tokenInfo = currencyConfig.allTokens[tokenId]
    const tokenName =
      tokenInfo?.displayName ?? tokenInfo?.currencyCode ?? tokenId
    return {
      isValid: false,
      error: `${tokenName} is not supported by FIO Protocol`
    }
  }

  return {
    isValid: true,
    fioChainCode,
    fioTokenCode
  }
}
