import type { EdgeAsset } from '../types/types'
import type { CurrencyConfigMap } from './utils'

/**
 * The chain a code means when several chains use it for their own coin.
 * A code that is not here means the first loaded chain that has it, in the order
 * the plugin packages export them. So a shared code needs an entry when its
 * first chain is not the one meant. `FIL` is undecided: with no entry, it gives
 * Filecoin FEVM ahead of Filecoin when both are loaded.
 */
export const CHAIN_CODE_PLUGIN_IDS: Record<string, string> = {
  // Already the first; the entry keeps it so if the packages' order changes:
  BNB: 'binancesmartchain',
  BTC: 'bitcoin',
  ETH: 'ethereum',
  POL: 'polygon'
}

/**
 * The assets a scoped code names: `tokenCode` on the chain `parentCode`.
 * Empty when that chain is not loaded, even if another chain has its code.
 */
export function lookupScopedCode(
  lookup: (currencyCode: string) => EdgeAsset[],
  parentCode: string,
  tokenCode: string
): EdgeAsset[] {
  const chainPluginId = CHAIN_CODE_PLUGIN_IDS[parentCode.toUpperCase()]
  const parent = lookup(parentCode).find(
    match =>
      match.tokenId == null &&
      (chainPluginId == null || match.pluginId === chainPluginId)
  )
  if (parent == null) return []
  return lookup(tokenCode).filter(match => match.pluginId === parent.pluginId)
}

/**
 * Precisely identify the assets named by a currency-code array.
 * Accepts plain currency codes, such as "ETH" or "REP",
 * but also scoped currency codes like "ETH-REP".
 *
 * The goal is to delete this once the wallet stops using this legacy format
 * internally.
 */
export function upgradeCurrencyCodes(
  lookup: (currencyCode: string) => EdgeAsset[],
  currencyCodes?: string[]
): EdgeAsset[] | undefined {
  if (currencyCodes == null || currencyCodes.length === 0) return

  const out: EdgeAsset[] = []
  for (const currencyCode of currencyCodes) {
    const [parentCode, tokenCode] = currencyCode.split('-')

    if (tokenCode == null) {
      // It's a plain code, like "REP", so add all matches:
      out.push(...lookup(parentCode))
    } else {
      // It's a scoped code, like "ETH-REP", so filter using the parent:
      out.push(...lookupScopedCode(lookup, parentCode, tokenCode))
    }
  }
  return out
}

/**
 * Creates a function that returns all matching tokenId's for a currency code.
 */
export function makeCurrencyCodeTable(
  currencyConfigMap: CurrencyConfigMap
): (currencyCode: string) => EdgeAsset[] {
  const map = new Map<string, EdgeAsset[]>()

  function addMatch(currencyCode: string, location: EdgeAsset): void {
    const key = currencyCode.toLowerCase()
    const list = map.get(key)
    if (list != null) list.push(location)
    else map.set(key, [location])
  }

  for (const pluginId of Object.keys(currencyConfigMap)) {
    const currencyConfig = currencyConfigMap[pluginId]
    const { allTokens, currencyInfo } = currencyConfig

    addMatch(currencyInfo.currencyCode, { pluginId, tokenId: null })

    for (const tokenId of Object.keys(allTokens)) {
      const token = allTokens[tokenId]
      addMatch(token.currencyCode, { pluginId, tokenId })
    }
  }

  return currencyCode => map.get(currencyCode.toLowerCase()) ?? []
}
