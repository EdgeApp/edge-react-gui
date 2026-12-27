import { add, gt, lt, lte, max, sub } from 'biggystring'
import {
  asMaybeInsufficientFundsError,
  type EdgeCurrencyConfig,
  type EdgeCurrencyWallet,
  type EdgeSpendInfo,
  type EdgeTokenId,
  type EdgeTransaction,
  type EdgeTxAmount,
  InsufficientFundsError
} from 'edge-core-js'
import { sprintf } from 'sprintf-js'

import type { GuiExchangeRates } from '../actions/ExchangeRateActions'
import { showError } from '../components/services/AirshipInstance'
import { lstrings } from '../locales/strings'
import {
  getDisplayDenom,
  getExchangeDenom
} from '../selectors/DenominationSelectors'
import type { RootState } from '../types/reduxTypes'
import {
  convertTransactionFeeToDisplayFee,
  getTxFeesByAsset,
  getTxNetworkFee,
  truncateDecimals
} from './utils'

/** The extra method of a wallet that can move all its assets at once. */
export interface MaxSpendMethods {
  makeMaxSpend: (params: {
    metadata?: EdgeSpendInfo['metadata']
    spendTargets: Array<{ publicAddress: string }>
    tokenIds?: EdgeTokenId[]
  }) => Promise<EdgeTransaction>
}

/**
 * A stand-in for a transaction, which takes up a place in the list of pending
 * transactions a wallet counts.
 */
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
 * Adds one transaction to the running fee totals of a wallet migration, and
 * returns the fee to show on that asset's row.
 *
 * A fee paid in a token is the one-time charge for activating the receiving
 * account (HyperCore takes 1 USDC). Each transaction is estimated on its own,
 * so they all quote it, possibly in different tokens, but only the first send
 * pays it.
 */
export const addMigrationFee = (
  totals: ReadonlyMap<EdgeTokenId, string>,
  transaction: EdgeTransaction
): { rowFee: EdgeTxAmount; totals: ReadonlyMap<EdgeTokenId, string> } => {
  const isActivated = [...totals.keys()].some(tokenId => tokenId != null)
  const newTotals = new Map(totals)
  for (const [tokenId, nativeAmount] of getTxFeesByAsset(transaction)) {
    if (tokenId == null) {
      newTotals.set(null, add(totals.get(null) ?? '0', nativeAmount))
    } else if (!isActivated) {
      newTotals.set(tokenId, nativeAmount)
    }
  }

  const fee = getTxNetworkFee(transaction)
  return {
    rowFee:
      isActivated && fee.tokenId != null
        ? { tokenId: null, nativeAmount: '0' }
        : fee,
    totals: newTotals
  }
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
 * Finds the text for an error on a migrate or sweep row. The core only knows the
 * id of the asset that ran short, which means nothing to the user.
 */
export const getMigrationErrorText = (
  currencyConfig: Pick<EdgeCurrencyConfig, 'allTokens' | 'currencyInfo'>,
  error: Error
): string => {
  const fundsError = asMaybeInsufficientFundsError(error)
  if (fundsError == null) return error.message
  const { allTokens, currencyInfo } = currencyConfig
  const currencyCode =
    fundsError.tokenId == null
      ? currencyInfo.currencyCode
      : allTokens[fundsError.tokenId]?.currencyCode
  return currencyCode == null
    ? error.message
    : sprintf(lstrings.stake_error_insufficient_s, currencyCode)
}

/**
 * Shows an error from sending an asset. The core's message for insufficient
 * funds holds a token id, so this names the asset instead.
 */
export const showMigrationError = (
  currencyConfig: Pick<EdgeCurrencyConfig, 'allTokens' | 'currencyInfo'>,
  error: unknown
): void => {
  const fundsError = asMaybeInsufficientFundsError(error)
  showError(
    fundsError == null
      ? error
      : new Error(getMigrationErrorText(currencyConfig, fundsError))
  )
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
