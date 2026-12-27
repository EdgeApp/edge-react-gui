import { gt, lt, lte, max, sub } from 'biggystring'
import {
  asMaybeInsufficientFundsError,
  type EdgeCurrencyConfig,
  type EdgeCurrencyWallet,
  type EdgeMemoryWallet,
  type EdgeSpendInfo,
  type EdgeTokenId,
  type EdgeTransaction,
  type EdgeTxAmount,
  InsufficientFundsError
} from 'edge-core-js'

import type { GuiExchangeRates } from '../actions/ExchangeRateActions'
import { showError } from '../components/services/AirshipInstance'
import { lstrings } from '../locales/strings'
import {
  getDisplayDenom,
  getExchangeDenom
} from '../selectors/DenominationSelectors'
import type { RootState } from '../types/reduxTypes'
import { convertTransactionFeeToDisplayFee, truncateDecimals } from './utils'

/** A placeholder for code that needs a transaction but only reads its fees. */
export const emptyTransaction: EdgeTransaction = {
  blockHeight: 0,
  currencyCode: '',
  date: 0,
  memos: [],
  isSend: true,
  nativeAmount: '0',
  networkFee: '0',
  networkFees: [],
  ourReceiveAddresses: [],
  signedTx: '',
  tokenId: null,
  txid: '',
  walletId: ''
}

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
 * Finds the most a wallet can send of one asset partway through a migration.
 *
 * The wallet's balances refresh on their own schedule, so they may or may not
 * show the fees that earlier sends paid. Any drop from the starting balance is
 * a fee the max amount already leaves out, and only the rest comes off here.
 */
export const getMigrationSendAmount = async (params: {
  feeTotals: ReadonlyMap<EdgeTokenId, string>
  spendInfo: EdgeSpendInfo
  /** The balances from before the first send */
  startBalances: ReadonlyMap<EdgeTokenId, string>
  wallet: Pick<EdgeCurrencyWallet, 'balanceMap' | 'getMaxSpendable'>
}): Promise<string> => {
  const { feeTotals, spendInfo, startBalances, wallet } = params
  const { tokenId } = spendInfo
  const getBalance = (): string => wallet.balanceMap.get(tokenId) ?? '0'

  // Look again if the balance changes along the way, since there is no telling
  // which balance the max amount used:
  let oldBalance = getBalance()
  let maxAmount = await wallet.getMaxSpendable(spendInfo)
  let newBalance = getBalance()
  for (let retries = 0; retries < 2 && newBalance !== oldBalance; ++retries) {
    oldBalance = newBalance
    maxAmount = await wallet.getMaxSpendable(spendInfo)
    newBalance = getBalance()
  }

  // Assuming the higher balance can leave a fee behind, but never overspends:
  const startBalance = startBalances.get(tokenId) ?? '0'
  const visibleFee = max(sub(startBalance, max(oldBalance, newBalance)), '0')
  const hiddenFee = sub(feeTotals.get(tokenId) ?? '0', visibleFee)
  return subtractPaidFees(
    new Map(gt(hiddenFee, '0') ? [[tokenId, hiddenFee]] : []),
    tokenId,
    maxAmount
  )
}

/**
 * Saves a transaction that is already on the network. The funds have moved, so
 * a failure here is worth showing, but does not make the send a failure.
 */
export const saveSentTransaction = async (
  wallet: Pick<EdgeCurrencyWallet | EdgeMemoryWallet, 'saveTx'>,
  transaction: EdgeTransaction
): Promise<void> => {
  try {
    await wallet.saveTx(transaction)
  } catch (error: unknown) {
    showError(error)
  }
}

/**
 * Picks the error to show on a migrate or sweep row. A row only has room for a
 * short message, so an unexpected error also goes to the error dropdown.
 */
export const getMigrationRowError = (error: unknown): Error => {
  const insufficientFundsError = asMaybeInsufficientFundsError(error)
  if (insufficientFundsError != null) return insufficientFundsError
  showError(error)
  return new Error(lstrings.migrate_unknown_error_fragment)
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
  const exchangeDenom = getExchangeDenom(currencyConfig, fee.tokenId)
  const displayDenom = getDisplayDenom(
    denominationSettings,
    currencyConfig,
    fee.tokenId
  )

  const { cryptoAmount, cryptoSymbol, fiatAmount, fiatSymbol } =
    convertTransactionFeeToDisplayFee(
      currencyConfig.currencyInfo.pluginId,
      fee,
      isoFiatCurrencyCode,
      exchangeRates,
      displayDenom,
      exchangeDenom
    )
  const cryptoText = `${cryptoSymbol ?? displayDenom.name} ${truncateDecimals(
    cryptoAmount
  )}`
  const fiatText = fiatAmount === '0' ? '0' : ` ${fiatAmount}`
  return `${cryptoText} (${fiatSymbol ?? ''}${fiatText})`
}
