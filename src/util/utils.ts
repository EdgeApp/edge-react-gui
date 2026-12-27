import { add, div, eq, gt, gte, lt, mul, toFixed } from 'biggystring'
import { asMaybe, asObject, asString } from 'cleaners'
import type {
  EdgeCurrencyConfig,
  EdgeCurrencyInfo,
  EdgeDenomination,
  EdgePluginMap,
  EdgeToken,
  EdgeTokenId,
  EdgeTokenMap,
  EdgeTransaction,
  EdgeTxAmount
} from 'edge-core-js'
import { Linking, Platform } from 'react-native'
import DeviceInfo from 'react-native-device-info'
import SafariView from 'react-native-safari-view'
import { sprintf } from 'sprintf-js'
import { v4 } from 'uuid'

import type { GuiExchangeRates } from '../actions/ExchangeRateActions'
import {
  FEE_ALERT_THRESHOLD,
  FEE_COLOR_THRESHOLD,
  FIAT_CODES_SYMBOLS,
  FIAT_PRECISION,
  getFiatSymbol
} from '../constants/WalletAndCurrencyConstants'
import {
  toLocaleDate,
  toLocaleDateTime,
  toLocaleTime,
  truncateDecimalsPeriod
} from '../locales/intl'
import { lstrings } from '../locales/strings'
import { convertCurrency, getExchangeRate } from '../selectors/WalletSelectors'
import type { RootState } from '../types/reduxTypes'
import type { GuiFiatType } from '../types/types'
import { getCurrencyCode } from './CurrencyInfoHelpers'
import { base58 } from './encoding'

export const DECIMAL_PRECISION = 18
export const DEFAULT_TRUNCATE_PRECISION = 6

export const normalizeForSearch = (
  str: string,
  delimiter: string = ''
): string => str.replace(/\s/g, delimiter).toLowerCase()

// Taken from pixkey.ts in edge-currency-accountbased
export const isEmail = (text: string): boolean =>
  /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/.test(
    text.toLowerCase()
  )

// Replaces extra chars with '...' either in the middle or end of the input string
export const truncateString = (
  input: string | number,
  maxLength: number,
  isMidTrunc: boolean = false
): string => {
  const inputStr = typeof input !== 'string' ? String(input) : input
  const strLen = inputStr.length
  if (strLen >= maxLength) {
    const delimStr = lstrings.util_truncate_delimeter
    if (isMidTrunc) {
      const segmentLen = Math.round(maxLength / 2)
      const seg1 = inputStr.slice(0, segmentLen)
      const seg2 = inputStr.slice(-1 * segmentLen)
      return seg1 + delimStr + seg2
    } else {
      return inputStr.slice(0, maxLength) + delimStr
    }
  } else {
    return inputStr
  }
}

// Used to reject non-numeric (expect '.') values in the FlipInput
export const isValidInput = (input: string): boolean =>
  // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Arithmetic_Operators#Unary_plus_()
  (!isNaN(+input) || input === '.') && input !== 'Infinity'

// Used to limit the decimals of a displayAmount
// TODO every function that calls this function needs to be flowed
export const truncateDecimals = (
  input: string,
  precision: number = DEFAULT_TRUNCATE_PRECISION,
  allowBlank: boolean = false
): string => {
  if (input === '') {
    if (allowBlank) {
      input = ''
    } else {
      input = '0'
    }
  }
  if (!input.includes('.')) {
    return input
  }
  const [integers, decimals] = input.split('.')

  return precision > 0
    ? `${integers}.${decimals.slice(0, precision)}`
    : integers
}

// Counts zeros after decimal place in number. '0.00036' => 3
export const zerosAfterDecimal = (input: string): number => {
  if (!input.includes('.')) return 0
  const decimals = input.split('.')[1]
  let numZeros = 0
  for (let i = 0; i <= decimals.length; i++) {
    if (eq(decimals[i], '0')) {
      numZeros++
    } else {
      break
    }
  }
  return numZeros
}

// Adds 1 to the least significant digit of a number. '12.00256' => '12.00257'
export const roundUpToLeastSignificant = (input: string): string => {
  if (!input.includes('.')) return input
  const precision = input.split('.')[1].length
  const oneExtra = `0.${'1'.padStart(precision, '0')}`
  return add(input, oneExtra)
}

export const zeroString = (input?: string): boolean =>
  input == null || input === '' || eq(input, '0')

export const decimalOrZero = (input: string, decimalPlaces: number): string => {
  if (gte(input, '1')) {
    // do nothing to numbers greater than one
    return input
  } else {
    const truncatedToDecimals = toFixed(input, decimalPlaces, decimalPlaces)
    if (eq(truncatedToDecimals, '0')) {
      // cut off to number of decimal places equivalent to zero?
      return '0' // then return zero
    } else {
      // if not equivalent to zero
      return truncatedToDecimals.replace(/0+$/, '') // then return the truncation
    }
  }
}

export const sanitizeDecimalAmount = (
  amount: string,
  maxEntryDecimals: number
): string => {
  // Replace all commas into periods
  amount = amount.replace(',', '.')

  // Remove characters except numbers and decimal separator
  amount = amount.replace(/[^0-9.]/g, '')

  // Trunctuate decimals to limited decimal entries, also remove additional periods
  return truncateDecimalsPeriod(amount, maxEntryDecimals)
}

export const removeHexPrefix = (s: string): string => s.replace(/^0x/, '')

export const isHex = (h: string): boolean => /^[0-9A-F]+$/i.test(h)

export const hexToDecimal = (num: string): string => {
  const numberString = num.toLowerCase().startsWith('0x') ? num : `0x${num}`
  return add(numberString, '0', 10)
}

export const roundedFee = (
  nativeAmount: string,
  decimalPlacesBeyondLeadingZeros: number,
  multiplier: string
): string => {
  if (nativeAmount === '') return nativeAmount
  const displayAmount = div(nativeAmount, multiplier, DECIMAL_PRECISION)
  const precision =
    zerosAfterDecimal(displayAmount) + decimalPlacesBeyondLeadingZeros
  const truncatedAmount = truncateDecimals(displayAmount, precision)
  if (gt(displayAmount, truncatedAmount))
    return `${roundUpToLeastSignificant(truncatedAmount)} `
  return `${truncatedAmount} `
}

// Used to convert outputs from core into other denominations (exchangeDenomination, displayDenomination)
export const convertNativeToDenomination =
  (nativeToTargetRatio: string) =>
  (nativeAmount: string): string =>
    div(nativeAmount, nativeToTargetRatio, DECIMAL_PRECISION)

// Alias for convertNativeToDenomination
// Used to convert outputs from core to amounts ready for display
export const convertNativeToDisplay = convertNativeToDenomination
// Alias for convertNativeToDenomination
// Used to convert outputs from core to amounts ready for display
export const convertNativeToExchange = convertNativeToDenomination

export const mulToPrecision = (multiplier: string): number =>
  multiplier.match(/0/g)?.length ?? DECIMAL_PRECISION

export const getNewArrayWithItem = (array: any[], item: any): any[] =>
  !array.includes(item) ? [...array, item] : array

const restrictedCurrencyCodes = ['BTC']

export function getDenomFromIsoCode(currencyCode: string): EdgeDenomination {
  if (restrictedCurrencyCodes.findIndex(item => item === currencyCode) !== -1) {
    return {
      name: '',
      symbol: '',
      multiplier: '0'
    }
  }
  const symbol = getFiatSymbol(currencyCode)
  const denom: EdgeDenomination = {
    name: currencyCode,
    symbol,
    multiplier: '100'
  }
  return denom
}

export const getSupportedFiats = (
  defaultCurrencyCode?: string
): GuiFiatType[] => {
  const out: GuiFiatType[] = []
  if (
    defaultCurrencyCode != null &&
    FIAT_CODES_SYMBOLS[defaultCurrencyCode] != null
  ) {
    out.push({
      label: `${defaultCurrencyCode} - ${FIAT_CODES_SYMBOLS[defaultCurrencyCode]}`,
      value: defaultCurrencyCode
    })
  }
  for (const currencyCode of Object.keys(FIAT_CODES_SYMBOLS)) {
    if (defaultCurrencyCode === currencyCode) {
      continue
    }
    out.push({
      label: `${currencyCode} - ${FIAT_CODES_SYMBOLS[currencyCode]}`,
      value: currencyCode
    })
  }
  return out
}

/**
 * Adds the `iso:` prefix to a currency code, if it's missing.
 * @param {*} currencyCode A currency code we believe to be a fiat value.
 */
export function fixFiatCurrencyCode(currencyCode: string): string {
  // These are included in the currency-symbol-map library,
  // and therefore might sneak into contexts where we expect fiat codes:
  if (currencyCode === 'BTC' || currencyCode === 'ETH') return currencyCode

  return currencyCode.startsWith('iso:') ? currencyCode : 'iso:' + currencyCode
}

// multiplier / exchange rate / ( 1 / unit )
// 100000000 / $16500 / (1/$0.001) = ~6 sats
export const calculateSpamThreshold = (
  rate: number,
  denom: EdgeDenomination
): string => {
  if (rate === 0) return '0'
  return div(div(denom.multiplier, rate.toString()), '1000')
}

export interface PrecisionAdjustParams {
  exchangeSecondaryToPrimaryRatio: number
  secondaryExchangeMultiplier: string
  primaryExchangeMultiplier: string
}

export function precisionAdjust(params: PrecisionAdjustParams): number {
  const { exchangeSecondaryToPrimaryRatio } = params
  const order = Math.floor(
    Math.log(exchangeSecondaryToPrimaryRatio) / Math.LN10 + 0.000000001
  ) // because float math sucks like that
  const exchangeRateOrderOfMagnitude = Math.pow(10, order)
  if (isNaN(exchangeRateOrderOfMagnitude)) return 0

  // Get the exchange rate in tenth of pennies
  const exchangeRateString = mul(
    exchangeRateOrderOfMagnitude.toString(),
    mul(params.secondaryExchangeMultiplier, '10')
  )

  const precisionAdjust = div(
    exchangeRateString,
    params.primaryExchangeMultiplier,
    DECIMAL_PRECISION
  )

  if (lt(precisionAdjust, '1')) {
    const fPrecisionAdject = parseFloat(precisionAdjust)
    let order =
      2 + Math.floor(Math.log(fPrecisionAdject) / Math.LN10 - 0.000000001) // because float math sucks like that
    order = Math.abs(order)
    if (order > 0) {
      return order
    }
  }
  return 0
}

export const MILLISECONDS_PER_DAY = 86400000
export const daysBetween = (DateInMsA: number, dateInMsB: number): number => {
  const msBetween = dateInMsB - DateInMsA
  const daysBetween = msBetween / MILLISECONDS_PER_DAY
  return daysBetween
}
export const monthsBetween = (startDate: Date, endDate: Date): number => {
  let months
  months = (endDate.getFullYear() - startDate.getFullYear()) * 12
  months += endDate.getMonth() - startDate.getMonth()

  // Adjust for days in the month
  if (endDate.getDate() < startDate.getDate()) {
    months--
  }

  return months <= 0 ? 0 : months
}

export async function runWithTimeout<T>(
  promise: Promise<T>,
  ms: number,
  error: Error = new Error(`Timeout of ${ms}ms exceeded`)
): Promise<T> {
  const timeout = new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(error)
    }, ms)
    const onDone = (): void => {
      clearTimeout(timer)
    }
    promise.then(onDone, onDone)
  })
  return await Promise.race([promise, timeout])
}

export async function snooze(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

let prevTotal = '0'
export const getTotalFiatAmountFromExchangeRates = (
  state: RootState,
  isoFiatCurrencyCode: string
): string => {
  const log: string[] = ['', '']
  let total = '0'
  const { exchangeRates } = state
  for (const walletId of Object.keys(state.core.account.currencyWallets)) {
    const wallet = state.core.account.currencyWallets[walletId]
    log.push(
      `LogTot: pluginId:${
        wallet.currencyInfo.pluginId
      } wallet=${wallet.id.slice(0, 5)} isoFiat=${isoFiatCurrencyCode}`
    )
    for (const tokenId of wallet.balanceMap.keys()) {
      const nativeBalance = wallet.balanceMap.get(tokenId) ?? '0'
      const currencyCode = getCurrencyCode(wallet, tokenId)
      const rate = getExchangeRate(
        exchangeRates,
        wallet.currencyInfo.pluginId,
        tokenId,
        isoFiatCurrencyCode
      )
      log.push(
        `\nLogTot: code=${currencyCode} rate=${rate} nb=${nativeBalance}`
      )

      // Find the currency or token info:
      let info: EdgeCurrencyInfo | EdgeToken = wallet.currencyInfo
      if (tokenId != null) {
        const token = wallet.currencyConfig.allTokens[tokenId]
        if (token == null) {
          log.push(`LogTot: No token for ${tokenId}`)
          continue
        }
        info = token
      }
      const {
        denominations: [denomination]
      } = info
      log.push(
        `LogTot: mult=${denomination.multiplier} name=${denomination.name}`
      )

      // Do the conversion:
      const exchangeBalance = div(
        nativeBalance,
        denomination.multiplier,
        DECIMAL_PRECISION
      )
      const fiatBalance = mul(rate, exchangeBalance)
      const newTotal = add(total, fiatBalance)
      log.push(
        `LogTot: nativeBalance=${nativeBalance} / multiplier=${denomination.multiplier} => exchangeBalance=${exchangeBalance}`
      )
      log.push(
        `LogTot: rate=${rate} * exchangeBalance=${exchangeBalance} => fiatBalance=${fiatBalance}`
      )
      log.push(
        `LogTot: total=${total} + fiatBalance=${fiatBalance} => newTotal=${newTotal}`
      )
      total = newTotal
    }
  }

  if (total !== prevTotal) {
    // Use for troubleshooting incorrect balance issues. Disable for now as it's pretty noisy
    // console.warn(log.join('\n'))
  }
  prevTotal = total
  return total
}

type AsyncFunction = () => Promise<any>

export async function asyncWaterfall(
  asyncFuncs: AsyncFunction[],
  timeoutMs: number = 5000
): Promise<any> {
  let pending = asyncFuncs.length
  const promises: Array<Promise<any>> = []
  for (const func of asyncFuncs) {
    const index = promises.length
    promises.push(
      func().catch((e: unknown) => {
        ;(e as any).index = index
        throw e
      })
    )
    if (pending > 1) {
      promises.push(
        new Promise(resolve => {
          // eslint-disable-next-line @typescript-eslint/no-floating-promises
          snooze(timeoutMs).then(() => {
            resolve('async_waterfall_timed_out')
          })
        })
      )
    }
    try {
      const result = await Promise.race(promises)
      if (result === 'async_waterfall_timed_out') {
        // eslint-disable-next-line @typescript-eslint/no-floating-promises
        promises.pop()
        --pending
      } else {
        return result
      }
    } catch (e: any) {
      const i = e.index
      // eslint-disable-next-line @typescript-eslint/no-floating-promises
      promises.splice(i, 1)
      // eslint-disable-next-line @typescript-eslint/no-floating-promises
      promises.pop()
      --pending
      if (pending === 0) {
        throw e
      }
    }
  }
}

export async function openLink(url: string): Promise<void> {
  if (Platform.OS === 'ios') {
    try {
      await SafariView.isAvailable()
      await SafariView.show({ url })
      return
    } catch (e: any) {
      console.log(e)
    }
  }
  const supported = await Linking.canOpenURL(url)
  if (supported) {
    await Linking.openURL(url)
  } else {
    throw new Error(`Don't know how to open URI: ${url}`)
  }
}

export function maxPrimaryCurrencyConversionDecimals(
  primaryPrecision: number,
  precisionAdjustValue: number
): number {
  const newPrimaryPrecision = primaryPrecision - precisionAdjustValue
  return newPrimaryPrecision >= 0 ? newPrimaryPrecision : 0
}

export const feeStyle = {
  danger: 'dangerText',
  warning: 'warningText'
}

/**
 * Returns the nonzero fee a transaction pays in each asset.
 *
 * The deprecated totals win over `networkFees` for the assets they cover,
 * since an accelerated transaction can carry the `networkFees` of the
 * transaction it replaces.
 */
export const getTxFeesByAsset = (
  transaction: EdgeTransaction
): Map<EdgeTokenId, string> => {
  const {
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    networkFee,
    networkFees,
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    parentNetworkFee,
    tokenId
  } = transaction

  const out = new Map<EdgeTokenId, string>()
  for (const fee of networkFees) {
    out.set(fee.tokenId, add(out.get(fee.tokenId) ?? '0', fee.nativeAmount))
  }
  if (gt(networkFee, '0')) out.set(tokenId, networkFee)
  if (parentNetworkFee != null) out.set(null, parentNetworkFee)

  for (const [feeTokenId, nativeAmount] of out) {
    if (!gt(nativeAmount, '0')) out.delete(feeTokenId)
  }
  return out
}

/**
 * Returns the one fee to display for a transaction, preferring the parent
 * currency, then the transaction's own asset, then whatever other asset the
 * chain charges. Use `getTxFeesByAsset` for arithmetic.
 */
export const getTxNetworkFee = (transaction: EdgeTransaction): EdgeTxAmount => {
  const fees = getTxFeesByAsset(transaction)
  for (const tokenId of [null, transaction.tokenId, ...fees.keys()]) {
    const nativeAmount = fees.get(tokenId)
    if (nativeAmount != null) return { tokenId, nativeAmount }
  }
  return { tokenId: null, nativeAmount: '0' }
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

const asExplorerParams = asObject({ explorerPath: asString })

/**
 * Builds the block explorer link for a transaction. Some explorers cannot
 * search by the txid the wallet uses, so a plugin may provide its own path.
 */
export const getTxExplorerUrl = (
  currencyInfo: EdgeCurrencyInfo,
  transaction: EdgeTransaction
): string => {
  const explorerPath = asMaybe(asExplorerParams)(
    transaction.otherParams
  )?.explorerPath
  return sprintf(
    currencyInfo.transactionExplorer,
    explorerPath ?? transaction.txid
  )
}

export const convertTransactionFeeToDisplayFee = (
  pluginId: string,
  tokenId: EdgeTokenId,
  isoFiatCurrencyCode: string,
  exchangeRates: GuiExchangeRates,
  transaction: EdgeTransaction,
  feeDisplayDenomination: EdgeDenomination,
  feeDefaultDenomination: EdgeDenomination
): {
  fiatSymbol?: string
  fiatAmount: string
  fiatStyle?: string
  cryptoSymbol?: string
  cryptoAmount: string
  nativeCryptoAmount: string
  currencyName?: string
} => {
  const secondaryDisplayDenomination = getDenomFromIsoCode(isoFiatCurrencyCode)

  const feeNativeAmount = getTxNetworkFee(transaction).nativeAmount

  if (gt(feeNativeAmount, '0')) {
    const cryptoFeeSymbol = getDenominationSymbol(feeDisplayDenomination)
    const displayMultiplier =
      feeDisplayDenomination != null ? feeDisplayDenomination.multiplier : ''
    const exchangeMultiplier =
      feeDefaultDenomination != null ? feeDefaultDenomination.multiplier : ''
    const cryptoFeeExchangeDenomAmount =
      feeNativeAmount != null && feeNativeAmount !== ''
        ? convertNativeToDisplay(exchangeMultiplier)(feeNativeAmount)
        : ''
    const exchangeToDisplayMultiplierRatio = div(
      exchangeMultiplier,
      displayMultiplier,
      DECIMAL_PRECISION
    )
    const cryptoAmount = mul(
      cryptoFeeExchangeDenomAmount,
      exchangeToDisplayMultiplierRatio
    )
    const cryptoFeeExchangeAmount =
      convertNativeToExchange(exchangeMultiplier)(feeNativeAmount)
    const fiatFeeAmount = convertCurrency(
      exchangeRates,
      pluginId,
      tokenId,
      isoFiatCurrencyCode,
      cryptoFeeExchangeAmount
    )
    const feeAmountInUSD = convertCurrency(
      exchangeRates,
      pluginId,
      tokenId,
      'iso:USD',
      cryptoFeeExchangeAmount
    )
    const fiatAmount = {
      amount: toFixed(fiatFeeAmount, FIAT_PRECISION, FIAT_PRECISION),
      style:
        parseFloat(feeAmountInUSD) > FEE_ALERT_THRESHOLD
          ? feeStyle.danger
          : parseFloat(feeAmountInUSD) > FEE_COLOR_THRESHOLD
          ? feeStyle.warning
          : undefined
    }

    return {
      fiatSymbol:
        secondaryDisplayDenomination?.symbol ??
        secondaryDisplayDenomination?.name ??
        '',
      fiatAmount: fiatAmount.amount,
      fiatStyle: fiatAmount.style,
      cryptoSymbol: cryptoFeeSymbol,
      cryptoAmount,
      nativeCryptoAmount: feeNativeAmount,
      currencyName: feeDisplayDenomination?.name
    }
  }

  return {
    fiatSymbol:
      secondaryDisplayDenomination?.symbol ??
      secondaryDisplayDenomination?.name ??
      '',
    fiatAmount: '0',
    fiatStyle: undefined,
    cryptoSymbol: getDenominationSymbol(feeDisplayDenomination),
    cryptoAmount: '0',
    nativeCryptoAmount: '0',
    currencyName: feeDisplayDenomination?.name
  }
}

export function unixToLocaleDateTime(unixDate: number): {
  date: string
  time: string
  dateTime: string
} {
  const date = new Date(unixDate * 1000)
  return {
    date: toLocaleDate(date),
    time: toLocaleTime(date),
    dateTime: toLocaleDateTime(date)
  }
}

/**
 * Returns a list string representation of the string array.
 *
 * toListString(['1', '2']) === '1 and 2'
 * toListString(['1','2','3']) === '1, 2, and 3'
 */
export const toListString = (elements: string[]): string => {
  if (elements.length === 0) return ''
  if (elements.length === 1) return elements[0]
  if (elements.length === 2)
    return sprintf(lstrings.util_s_and_s, elements[0], elements[1])

  const firstPart = elements.slice(0, elements.length - 2)
  const lastPart = sprintf(
    lstrings.util_s_and_s,
    elements[elements.length - 2],
    elements[elements.length - 1]
  )
  return firstPart.join(', ') + `, ${lastPart}`
}

export interface MiniCurrencyConfig {
  allTokens: EdgeTokenMap
  currencyInfo: EdgeCurrencyInfo
}
export type CurrencyConfigMap =
  | EdgePluginMap<EdgeCurrencyConfig>
  | EdgePluginMap<MiniCurrencyConfig>

export const shuffleArray = <T>(array: T[]): T[] => {
  let currentIndex = array.length
  let temporaryValue, randomIndex

  // While there remain elements to shuffle...
  while (currentIndex !== 0) {
    // Pick a remaining element...
    randomIndex = Math.floor(Math.random() * currentIndex)
    currentIndex -= 1

    // And swap it with the current element.
    temporaryValue = array[currentIndex]
    array[currentIndex] = array[randomIndex]
    array[randomIndex] = temporaryValue
  }

  return array
}

/**
 * Waits for a collection of promises.
 * Returns all the promises that manage to resolve within the timeout.
 * If no promises mange to resolve within the timeout,
 * returns the first promise that resolves.
 * If all promises reject, rejects an array of errors.
 */
export async function fuzzyTimeout<T>(
  promises: Array<Promise<T>>,
  timeoutMs: number
): Promise<T[]> {
  return await new Promise((resolve, reject) => {
    let done = false
    const results: T[] = []
    const failures: any[] = []

    // Set up the timer:
    // let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
    let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
      timer = undefined
      if (results.length > 0) {
        done = true
        resolve(results)
      }
    }, timeoutMs)

    function checkEnd(): void {
      const allDone = results.length + failures.length === promises.length
      if (allDone && timer != null) {
        clearTimeout(timer)
      }
      if (allDone || timer == null) {
        done = true
        if (results.length > 0) resolve(results)
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        else reject(failures)
      }
    }
    checkEnd() // Handle empty lists

    // Attach to the promises:
    for (const promise of promises) {
      promise.then(
        result => {
          if (done) return
          results.push(result)
          checkEnd()
        },
        (failure: unknown) => {
          if (done) return
          failures.push(failure)
          checkEnd()
        }
      )
    }
  })
}

export const formatLargeNumberString = (num: number): string => {
  const absNum = Math.abs(num)
  if (absNum >= 1000000000) {
    return (num / 1000000000).toFixed(2) + ' Bn'
  } else if (absNum >= 1000000) {
    return (num / 1000000).toFixed(2) + ' M'
  } else {
    return num.toString()
  }
}

export const consify = (arg: any): void => {
  console.log(JSON.stringify(arg, null, 2))
}
export const datelog = (...args: any): void => {
  console.log(`${new Date().toISOString().slice(11, 23)}:`, args)
}

export const base58ToUuid = (base58String: string): string => {
  const bytes = base58.parse(base58String)
  const uuid = v4({ random: bytes })
  return uuid
}

/**
 * Darken a color by a scale factor.
 * @param hexColor of format '#1f1f1f1f'
 * @param scaleFactor 0-1 with 0 being black, 1 is unchanged
 * @returns darkened hex color string
 */
export const darkenHexColor = (
  hexColor: string,
  scaleFactor: number
): string => {
  if (scaleFactor < 0 || scaleFactor > 1)
    throw new Error('scaleFactor must be between 0-1')
  hexColor = hexColor.replace('#', '')

  // Check for short and long hexadecimal color codes
  if (hexColor.length === 3) {
    // Expand short color code (e.g., #abc to #aabbcc)
    hexColor = hexColor
      .split('')
      .map(char => char + char)
      .join('')
  } else if (hexColor.length !== 6) {
    throw new Error('Invalid hexadecimal color code')
  }

  // Parse the hexadecimal values
  const r = parseInt(hexColor.slice(0, 2), 16)
  const g = parseInt(hexColor.slice(2, 4), 16)
  const b = parseInt(hexColor.slice(4, 6), 16)

  // Multiply each color component by the scale factor
  const scaledR = Math.round(r * scaleFactor)
  const scaledG = Math.round(g * scaleFactor)
  const scaledB = Math.round(b * scaleFactor)

  // Convert the scaled values back to hexadecimal
  const scaledHexColor = `#${scaledR.toString(16).padStart(2, '0')}${scaledG
    .toString(16)
    .padStart(2, '0')}${scaledB.toString(16).padStart(2, '0')}`

  return scaledHexColor
}

/**
 * Reads and normalizes the OS version.
 */
export function getOsVersion(): string {
  const osVersionRaw = DeviceInfo.getSystemVersion()
  return Array.from({ length: 3 }, (_, i) => {
    const part = osVersionRaw.split('.')[i]
    return part != null && part !== '' ? part : '0'
  }).join('.')
}

export const removeIsoPrefix = (currencyCode: string): string => {
  return currencyCode.replace('iso:', '')
}

export const getDisplayUsername = (
  loginId: string,
  username?: string
): string => {
  return (
    username ??
    sprintf(lstrings.guest_account_id_1s, loginId.slice(loginId.length - 3))
  )
}

/** Many chains have an empty symbol, which is the same as none. */
const getDenominationSymbol = (
  denomination?: EdgeDenomination
): string | undefined =>
  denomination?.symbol === '' ? undefined : denomination?.symbol
