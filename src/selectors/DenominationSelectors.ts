import type {
  EdgeCurrencyConfig,
  EdgeDenomination,
  EdgeTokenId
} from 'edge-core-js'

import type { RootState } from '../types/reduxTypes'

export const emptyEdgeDenomination: EdgeDenomination = Object.freeze({
  name: '',
  multiplier: '1',
  symbol: ''
})

type DenominationSettings = RootState['ui']['settings']['denominationSettings']

export const selectDisplayDenom = (
  state: RootState,
  currencyConfig: EdgeCurrencyConfig,
  tokenId: EdgeTokenId
): EdgeDenomination =>
  getDisplayDenom(
    state.ui.settings.denominationSettings,
    currencyConfig,
    tokenId
  )

/**
 * Looks up the denomination the user picked for an asset,
 * for callers that already have the settings.
 */
export const getDisplayDenom = (
  denominationSettings: DenominationSettings,
  currencyConfig: EdgeCurrencyConfig,
  tokenId: EdgeTokenId
): EdgeDenomination => {
  const exchangeDenomination = getExchangeDenom(currencyConfig, tokenId)

  let { currencyCode } = currencyConfig.currencyInfo
  if (tokenId != null) {
    const token = currencyConfig.allTokens[tokenId]
    if (token == null) return exchangeDenomination
    currencyCode = token.currencyCode
  }

  const { pluginId } = currencyConfig.currencyInfo
  const pluginSettings = denominationSettings[pluginId]
  if (pluginSettings?.[currencyCode] != null) {
    return pluginSettings[currencyCode] ?? emptyEdgeDenomination
  }
  return exchangeDenomination
}

/**
 * Looks up the denomination for a tokenId.
 * Pass either `account.currencyConfig[pluginId]` or `wallet.currencyConfig`,
 * whichever you have.
 */
export function getExchangeDenom(
  currencyConfig: EdgeCurrencyConfig,
  tokenId: EdgeTokenId
): EdgeDenomination {
  if (tokenId == null) return currencyConfig.currencyInfo.denominations[0]

  const token = currencyConfig.allTokens[tokenId]
  if (token != null) return token.denominations[0]

  return emptyEdgeDenomination
}
