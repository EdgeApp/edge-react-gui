import type { EdgeCurrencyConfig, EdgeTokenId } from 'edge-core-js'

import { infoServerData } from './network'

interface FioAsset {
  chainCode: string
  tokenCodes?: Record<string, string>
}

/**
 * Special mapping that defines `chain_codes` and `token_codes` for FIO tx's
 * that do not fit the typical pattern of using currency codes
 */
const FIO_ASSET_MAP: Record<string, FioAsset> = {
  algorand: {
    chainCode: 'ALGO'
  },
  arbitrum: {
    chainCode: 'ARB'
  },
  avalanche: {
    chainCode: 'AVAX'
  },
  base: {
    chainCode: 'BASE'
  },
  binance: {
    chainCode: 'BNB'
  },
  binancesmartchain: {
    chainCode: 'BSC'
  },
  bitcoin: {
    chainCode: 'BTC'
  },
  bitcoincash: {
    chainCode: 'BCH'
  },
  bobevm: {
    chainCode: 'BOBNETWORK'
  },
  cardano: {
    chainCode: 'ADA'
  },
  celo: {
    chainCode: 'CELO'
  },
  dash: {
    chainCode: 'DASH'
  },
  dogecoin: {
    chainCode: 'DOGE'
  },
  eos: {
    chainCode: 'EOS'
  },
  ethereum: {
    chainCode: 'ETH'
  },
  fantom: {
    chainCode: 'FTM'
  },
  filecoin: {
    chainCode: 'FIL'
  },
  fio: {
    chainCode: 'FIO'
  },
  hedera: {
    chainCode: 'HBAR'
  },
  liberland: {
    chainCode: 'LLD'
  },
  litecoin: {
    chainCode: 'LTC'
  },
  optimism: {
    chainCode: 'OPT'
  },
  polkadot: {
    chainCode: 'DOT'
  },
  polygon: {
    chainCode: 'POL'
  },
  ripple: {
    chainCode: 'XRP'
  },
  solana: {
    chainCode: 'SOL'
  },
  stellar: {
    chainCode: 'XLM'
  },
  tezos: {
    chainCode: 'XTZ'
  },
  tron: {
    chainCode: 'TRX'
  },
  zcash: {
    chainCode: 'ZEC'
  }
}

/** The FIO codes in use, by `pluginId`: the info server's, or the built-in. */
export const getFioAssets = (): Record<string, FioAsset> =>
  infoServerData.rollup?.fioAssets ?? FIO_ASSET_MAP

/** The plugin the FIO table gives a chain code to, if it lists the code. */
export const fioChainCodeToPluginId = (
  fioChainCode: string
): string | undefined => {
  const fioAssets = getFioAssets()
  return Object.keys(fioAssets).find(
    pluginId => fioAssets[pluginId].chainCode === fioChainCode
  )
}

export const tokenIdToFioCode = (
  currencyConfig: EdgeCurrencyConfig,
  tokenId: EdgeTokenId
): { fioChainCode: string; fioTokenCode: string } => {
  const fioAssets = getFioAssets()

  const { pluginId } = currencyConfig.currencyInfo
  const fioChainCode =
    fioAssets[pluginId]?.chainCode ?? currencyConfig.currencyInfo.currencyCode

  // We want the main asset:
  if (tokenId == null) return { fioChainCode, fioTokenCode: fioChainCode }

  const fioTokenCode =
    // Check the special token mappings for this chain:
    fioAssets[pluginId]?.tokenCodes?.[tokenId] ??
    // Otherwise, do a normal token lookup:
    currencyConfig.allTokens[tokenId]?.currencyCode

  if (fioTokenCode == null) {
    throw new Error(`Cannot find ${tokenId} on ${pluginId}`)
  }

  return { fioChainCode, fioTokenCode }
}
