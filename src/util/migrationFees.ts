import { lt, lte, sub } from 'biggystring'
import {
  type EdgeCurrencyConfig,
  type EdgeTokenId,
  type EdgeTransaction,
  type EdgeTxAmount,
  InsufficientFundsError
} from 'edge-core-js'

import type { GuiExchangeRates } from '../actions/ExchangeRateActions'
import { getExchangeDenom } from '../selectors/DenominationSelectors'
import type { RootState } from '../types/reduxTypes'
import { convertTransactionFeeToDisplayFee, truncateDecimals } from './utils'

/**
 * Throws if the fees a migration has added up exceed the balance of any asset
 * that pays them. This is imperfect, since the same balance also funds a send.
 */
export const checkMigrationFees = (
  balanceMap: ReadonlyMap<EdgeTokenId, string>,
  feeTotals: ReadonlyMap<EdgeTokenId, string>
): void => {
  for (const [tokenId, networkFee] of feeTotals) {
    if (lt(balanceMap.get(tokenId) ?? '0', networkFee)) {
      throw new InsufficientFundsError({ tokenId, networkFee })
    }
  }
}

/**
 * Takes the fees that earlier sends paid in an asset off its max send, for when
 * the wallet's balance does not show those fees yet.
 */
export const subtractPaidFees = (
  feeTotals: ReadonlyMap<EdgeTokenId, string>,
  tokenId: EdgeTokenId,
  maxAmount: string
): string => {
  const nativeAmount = sub(maxAmount, feeTotals.get(tokenId) ?? '0')
  if (lte(nativeAmount, '0')) throw new InsufficientFundsError({ tokenId })
  return nativeAmount
}

/**
 * Formats the fee on a migrate or sweep row, in the asset that pays it.
 */
export const formatMigrationFee = (params: {
  currencyConfig: EdgeCurrencyConfig
  denominationSettings: RootState['ui']['settings']['denominationSettings']
  exchangeRates: GuiExchangeRates
  fee: EdgeTxAmount
  isoFiatCurrencyCode: string
}): string => {
  const {
    currencyConfig,
    denominationSettings,
    exchangeRates,
    fee,
    isoFiatCurrencyCode
  } = params
  const { currencyInfo, allTokens } = currencyConfig
  const { currencyCode, pluginId } = currencyInfo
  const feeCurrencyCode =
    fee.tokenId == null
      ? currencyCode
      : allTokens[fee.tokenId]?.currencyCode ?? ''

  const feeTransaction: EdgeTransaction = {
    blockHeight: 0,
    currencyCode,
    date: 0,
    memos: [],
    isSend: true,
    nativeAmount: '0',
    networkFee: fee.tokenId == null ? fee.nativeAmount : '0',
    networkFees: [fee],
    ourReceiveAddresses: [],
    signedTx: '',
    tokenId: null,
    txid: '',
    walletId: ''
  }
  const exchangeDenom = getExchangeDenom(currencyConfig, fee.tokenId)
  const displayDenom =
    denominationSettings[pluginId]?.[feeCurrencyCode] ?? exchangeDenom

  const { cryptoAmount, cryptoSymbol, fiatAmount, fiatSymbol } =
    convertTransactionFeeToDisplayFee(
      pluginId,
      fee.tokenId,
      isoFiatCurrencyCode,
      exchangeRates,
      feeTransaction,
      displayDenom,
      exchangeDenom
    )
  const cryptoText = `${cryptoSymbol ?? displayDenom.name} ${truncateDecimals(
    cryptoAmount
  )}`
  const fiatText = fiatAmount === '0' ? '0' : ` ${fiatAmount}`
  return `${cryptoText} (${fiatSymbol ?? ''}${fiatText})`
}
