import { ceil, gt, mul } from 'biggystring'
import { asJSON, asMaybe, asObject, asOptional, asString } from 'cleaners'
import type {
  EdgeCurrencyWallet,
  EdgeSpendInfo,
  EdgeTokenId,
  EdgeTransaction
} from 'edge-core-js'
import { BackHandler } from 'react-native'
import { sprintf } from 'sprintf-js'
import URL from 'url-parse'

import { showFullScreenSpinner } from '../../../components/modals/AirshipFullScreenSpinner'
import type { SendScene2Params } from '../../../components/scenes/SendScene2'
import { lstrings } from '../../../locales/strings'
import { getExchangeDenom } from '../../../selectors/DenominationSelectors'
import type { StringMap } from '../../../types/types'
import { attestedJsonHeaders } from '../../../util/attestation'
import { CryptoAmount } from '../../../util/CryptoAmount'
import { getLoginSession } from '../../../util/loginSession'
import { createEdgeMemo } from '../../../util/memoUtils'
import { monotonicNow } from '../../../util/monotonicTime'
import { abortingFetch, fetchInfo, fetchInfoOnce } from '../../../util/network'
import { runWithTimeout, snooze } from '../../../util/utils'
import { SendErrorBackPressed, SendErrorNoTransaction } from '../fiatPlugin'
import type { FiatDirection } from '../fiatPluginTypes'
import type { FiatPluginOpenWebViewParams } from '../scenes/FiatPluginWebView'
import {
  isReturnUrl,
  makeFailureTracker,
  NOT_SUCCESS_TOAST_HIDE_MS,
  RETURN_URL_SUCCESS
} from './common'

/** How often an open sell checkout looks up its order. */
const SELL_POLL_MS = 5000

/** An open sell checkout reports its lookups failing this often in a row. */
export const SELL_POLL_FAILURES_SHOWN = 3

/** A hung lookup counts as failed after this long. */
const LOOKUP_TIMEOUT_MS = 10_000

/** Telling Banxa about a payment stops blocking the app after this long. */
const CONFIRM_TIMEOUT_MS = 30_000

/** Banxa's status can lag its own redirect, so a return looks again. */
const RETURN_RECHECK_MS = 2000
const RETURN_RECHECKS = 3

/** The longest a return looks up its order, all lookups together. */
const RETURN_DEADLINE_MS = 20_000

/** How much of an unexpected reply goes to the log. */
const LOGGED_BODY_LENGTH = 200

const asBanxaOrderCheckout = asObject({
  id: asString,
  checkoutUrl: asString
})

/**
 * The status is any string: Banxa adds statuses, and an unknown one must not
 * break the flow.
 */
const asBanxaOrderState = asObject({
  id: asString,
  status: asString,
  cryptoAmount: asOptional(asString),
  walletAddress: asOptional(asString),
  walletAddressTag: asOptional(asString)
})

const asBanxaOrderError = asJSON(asObject({ message: asString }))

/** How Banxa's older API explains a refusal. */
export const asOlderBanxaError = asObject({
  errors: asObject({ title: asString })
})

/** Where a testnet differs from Banxa's coins on the main networks. */
export const TESTNET_PLUGINIDS: StringMap = { BTC: 'bitcointestnet' }
export const TESTNET_CURRENCY_CODES: StringMap = { BTC: 'TESTBTC' }

export type BanxaOrderCheckout = ReturnType<typeof asBanxaOrderCheckout>
export type BanxaOrderState = ReturnType<typeof asBanxaOrderState>

export interface BanxaOrderRequest {
  orderType: FiatDirection
  testnet: boolean
  crypto: string
  blockchain: string
  fiat: string
  /** Exactly one of the two amounts, in exchange units. */
  fiatAmount?: string
  cryptoAmount?: string
  /** Where a buy pays out, or where a sell refunds to and is sent from. */
  walletAddress: string
  redirectUrl: string
  paymentMethodId?: string
  externalCustomerId: string
}

// ---------------------------------------------------------------------------
// Payment methods
// ---------------------------------------------------------------------------

/**
 * Payment types from Banxa's older API, and the v2 method each one matches.
 * A type missing here has no documented match.
 */
const V2_PAYMENT_METHODS: Record<string, string> = {
  BRDGACHSELL: 'ach-bank-transfer',
  CHECKOUTPO: 'debit-credit-card',
  CLEARJCNSELLFP: 'gbp-bank-transfer',
  CLEARJCNSELLSEPA: 'sepa-bank-transfer',
  CLEARJUNCTION: 'sepa-bank-transfer',
  CLEARJUNCTIONFP: 'gbp-bank-transfer',
  DCINTERAC: 'interac-bank-transfer',
  DCINTERACSELL: 'interac-bank-transfer',
  IDEAL: 'ideal-bank-transfer',
  KLARNACKO: 'klarna-paynow',
  MONOOVAPAYID: 'payid-bank-transfer',
  OSLFCVIETQR: 'viet-qr',
  PRIMERAP: 'apple-pay',
  PRIMERCC: 'debit-credit-card',
  PRIMERGP: 'google-pay',
  PRIMERPAYPAL: 'paypal',
  WORLDPAYGOOGLE: 'google-pay',
  ZHACHSELL: 'ach-bank-transfer'
}

/**
 * The v2 payment method for a payment type of the older API. Without one, the
 * customer picks the method in Banxa's checkout.
 */
export function getBanxaPaymentMethodId(
  direction: FiatDirection,
  fiatCode: string,
  paymentType: string
): string | undefined {
  if (paymentType === 'DLOCALZAIO' && fiatCode === 'ZAR') {
    return 'zar-bank-transfer'
  }
  // Banxa documents PayID as its Australian bank payout:
  if (
    paymentType === 'DIRECTCREDIT' &&
    direction === 'sell' &&
    fiatCode === 'AUD'
  ) {
    return 'payid-bank-transfer'
  }
  return V2_PAYMENT_METHODS[paymentType]
}

// ---------------------------------------------------------------------------
// Info server requests
// ---------------------------------------------------------------------------

/**
 * Creates an order that only a customer on the same network can check out.
 * The info server sees the customer's public address and adds it to the order,
 * so the app never needs to know it.
 *
 * @returns undefined when the info server does not offer this. The caller
 *   then uses Banxa's older API. Every other failure throws, because the
 *   order may exist already.
 */
export async function createBanxaOrder(
  hmacUser: string,
  request: BanxaOrderRequest
): Promise<BanxaOrderCheckout | undefined> {
  const response = await fetchInfoOnce(makeOrdersPath(hmacUser), {
    method: 'POST',
    headers: await attestedJsonHeaders(),
    body: JSON.stringify(request)
  }).catch((error: unknown) => {
    console.warn(`Banxa failed to create an order: ${String(error)}`)
    throw new Error(lstrings.error_generic_message)
  })
  if (response.status === 404) {
    console.warn('Banxa orders are not bound: the info server has no route')
    return undefined
  }
  if (!response.ok) {
    const error = await makeOrderError('create an order', response)
    console.warn(describeError(error))
    throw error
  }
  try {
    return asBanxaOrderCheckout(await response.json())
  } catch (error: unknown) {
    console.warn(`Banxa created an order we cannot read: ${String(error)}`)
    throw new Error(lstrings.error_generic_message)
  }
}

export async function getBanxaOrder(
  hmacUser: string,
  orderId: string
): Promise<BanxaOrderState> {
  const response = await fetchInfo(
    makeOrdersPath(hmacUser, orderId),
    { headers: await attestedJsonHeaders() },
    undefined,
    abortingFetch(LOOKUP_TIMEOUT_MS)
  )
  if (!response.ok) {
    throw await makeOrderError(`look up order ${orderId}`, response)
  }
  return asBanxaOrderState(await response.json())
}

/** Tells Banxa which transaction pays for a sell order. */
export async function confirmBanxaOrder(
  hmacUser: string,
  orderId: string,
  payment: {
    transactionHash: string
    /** The wallet address the order was created with. */
    sourceAddress: string
    targetAddress: string
    targetAddressTag?: string
  }
): Promise<void> {
  const response = await fetchInfo(
    `${makeOrdersPath(hmacUser, orderId)}/confirm`,
    {
      method: 'POST',
      headers: await attestedJsonHeaders(),
      body: JSON.stringify(payment)
    }
  )
  if (!response.ok) {
    throw await makeOrderError(`confirm order ${orderId}`, response)
  }
}

/**
 * Reads a reply of Banxa's older API.
 *
 * @throws With Banxa's own explanation, when a refusal has one.
 */
export async function readOlderBanxaReply(
  path: string,
  response: Response
): Promise<unknown> {
  if (response.ok) return await response.json()
  const { status } = response
  const body = await response.text()
  throw new BanxaOrderError(
    makeRefusalMessage(
      status,
      asMaybe(asJSON(asOlderBanxaError))(body)?.errors.title
    ),
    `Banxa refused ${path} (status ${status}): ${body.slice(
      0,
      LOGGED_BODY_LENGTH
    )}`
  )
}

const makeOrdersPath = (hmacUser: string, orderId?: string): string => {
  const path = `v1/banxa/${encodeURIComponent(hmacUser)}/orders`
  return orderId == null ? path : `${path}/${encodeURIComponent(orderId)}`
}

/** The message is for the customer, and the log message is for us. */
class BanxaOrderError extends Error {
  readonly logMessage: string
  /** True if asking again later can work. */
  readonly transient: boolean

  constructor(message: string, logMessage: string, transient = false) {
    super(message)
    this.name = 'BanxaOrderError'
    this.logMessage = logMessage
    this.transient = transient
  }
}

/** The error's text for the log. */
export const describeError = (error: unknown): string =>
  error instanceof BanxaOrderError ? error.logMessage : String(error)

/** A failure that a poll should not bother the customer with. */
export const isTransient = (error: unknown): boolean =>
  error instanceof BanxaOrderError && error.transient

/** The given reason, or a general one when there is none. */
const makeRefusalMessage = (status: number, reason: string = ''): string =>
  reason.trim() === ''
    ? sprintf(lstrings.fiat_plugin_order_error_2s, 'Banxa', status)
    : reason

/** Explains why the info server refused to do something for Banxa. */
export const makeOrderError = async (
  action: string,
  response: { status: number; text: () => Promise<string> }
): Promise<BanxaOrderError> => {
  const { status } = response
  const body = await response.text()
  const reply = asMaybe(asBanxaOrderError)(body)
  return new BanxaOrderError(
    makeRefusalMessage(status, reply?.message),
    `Banxa failed to ${action} (status ${status}): ${body.slice(
      0,
      LOGGED_BODY_LENGTH
    )}`,
    status === 503
  )
}

// ---------------------------------------------------------------------------
// Placing an order from a quote
// ---------------------------------------------------------------------------

/** An order that is bound to the customer's network, ready to check out. */
export interface BoundBanxaOrder {
  checkoutUrl: string
  orderId: string
  lookUpOrder: () => Promise<BanxaOrderState>
  confirmOrder: (payment: BanxaPaymentReport) => Promise<void>
  /** An amount of the asset the order buys or sells. */
  makeCryptoAmount: (exchangeAmount: string) => CryptoAmount
}

interface BanxaPaymentReport {
  transactionHash: string
  targetAddress: string
  targetAddressTag?: string
}

/**
 * Creates a bound order for a quote from Banxa's older API.
 *
 * @returns undefined when the info server does not offer bound orders.
 */
export async function placeBoundBanxaOrder(params: {
  hmacUser: string
  direction: FiatDirection
  testnet: boolean
  banxaCoin: string
  banxaChain: string
  fiatCode: string
  /** Exactly one of the two amounts, as the quote was requested. */
  sourceAmount?: string
  targetAmount?: string
  /** The older API's payment type. */
  paymentType?: string
  customerId: string
  /** Where a buy returns to. A sell always returns inside the web view. */
  buyRedirectUrl: string
  walletAddress: string
  wallet: EdgeCurrencyWallet
  tokenId: EdgeTokenId
}): Promise<BoundBanxaOrder | undefined> {
  const {
    banxaChain,
    banxaCoin,
    buyRedirectUrl,
    customerId,
    direction,
    fiatCode,
    hmacUser,
    paymentType,
    sourceAmount,
    targetAmount,
    testnet,
    tokenId,
    wallet,
    walletAddress
  } = params
  const isBuy = direction === 'buy'

  const checkout = await createBanxaOrder(hmacUser, {
    orderType: direction,
    testnet,
    crypto: banxaCoin,
    blockchain: banxaChain,
    fiat: fiatCode,
    fiatAmount: isBuy ? sourceAmount : targetAmount,
    cryptoAmount: isBuy ? targetAmount : sourceAmount,
    walletAddress,
    redirectUrl: isBuy ? buyRedirectUrl : RETURN_URL_SUCCESS,
    paymentMethodId:
      paymentType == null
        ? undefined
        : getBanxaPaymentMethodId(direction, fiatCode, paymentType),
    externalCustomerId: customerId
  })
  if (checkout == null) return

  const { checkoutUrl, id: orderId } = checkout
  return {
    checkoutUrl,
    orderId,
    lookUpOrder: async () => await getBanxaOrder(hmacUser, orderId),
    confirmOrder: async payment => {
      await confirmBanxaOrder(hmacUser, orderId, {
        ...payment,
        sourceAddress: walletAddress
      })
    },
    makeCryptoAmount: exchangeAmount =>
      new CryptoAmount({
        currencyConfig: wallet.currencyConfig,
        tokenId,
        exchangeAmount
      })
  }
}

// ---------------------------------------------------------------------------
// Returning from checkout
// ---------------------------------------------------------------------------

/**
 * Looks up an order, and looks again while it is not settled or the lookup
 * fails. Returns the last answer, or undefined if the last lookup failed or
 * the customer left.
 */
async function lookUpReturnedOrder(params: {
  lookUpOrder: () => Promise<BanxaOrderState>
  isSettled: (order: BanxaOrderState) => boolean
  isClosed?: () => boolean
}): Promise<BanxaOrderState | undefined> {
  const { isClosed = () => false, isSettled, lookUpOrder } = params
  const deadline = monotonicNow() + RETURN_DEADLINE_MS

  let attempts = 0
  let order: BanxaOrderState | undefined
  let failure: unknown
  while (attempts <= RETURN_RECHECKS) {
    if (attempts > 0) {
      if (deadline - monotonicNow() <= RETURN_RECHECK_MS) break
      await snooze(RETURN_RECHECK_MS)
      if (isClosed()) return
    }

    ++attempts
    try {
      order = await runWithTimeout(
        lookUpOrder(),
        Math.min(LOOKUP_TIMEOUT_MS, deadline - monotonicNow())
      )
      failure = undefined
    } catch (error: unknown) {
      order = undefined
      failure = error
    }
    if (isClosed()) return
    if (order != null && isSettled(order)) return order
  }
  if (failure != null) {
    console.warn(
      `Banxa order lookup failed after ${attempts} tries, last: ${describeError(
        failure
      )}`
    )
  }
  // An order that still waits means that the customer left the checkout:
  return order
}

/** Statuses that mean Banxa has the customer's payment. */
const PAID_STATUSES = [
  'paymentReceived',
  'inProgress',
  'cryptoTransferred',
  'coinTransferred',
  'complete'
]
const FAILED_STATUSES = ['declined', 'expired', 'refunded']

/**
 * Finishes a buy after Banxa's checkout returns to the app. The return link
 * carries no result, so the order's own status decides.
 */
export async function handleBanxaBuyReturn(params: {
  lookUpOrder: () => Promise<BanxaOrderState>
  /** Reported when Banxa has not set the order's amount yet. */
  quotedCryptoAmount: string
  onSuccess: (cryptoAmount: string) => void | Promise<void>
  showToast: (message: string, autoHideMs?: number) => void | Promise<void>
  exitScene: () => void | Promise<void>
}): Promise<void> {
  const { exitScene, lookUpOrder, onSuccess, quotedCryptoAmount, showToast } =
    params
  const session = getLoginSession()

  // The scene to leave must stay on top while the lookup runs. The spinner
  // blocks touches, and this blocks the Android back button:
  const backHandler = BackHandler.addEventListener(
    'hardwareBackPress',
    () => true
  )
  const order = await showFullScreenSpinner(
    lstrings.loading,
    lookUpReturnedOrder({
      lookUpOrder,
      isSettled: order => order.status !== 'pendingPayment'
    })
  ).finally(() => {
    backHandler.remove()
  })
  // A logout closed the scene, and the result belongs to that account:
  if (getLoginSession() !== session) return
  const status = order?.status ?? 'unknown'

  // A bank transfer order is placed once Banxa waits for the money:
  if (status === 'waitingPayment' || PAID_STATUSES.includes(status)) {
    const cryptoAmount = order?.cryptoAmount
    await onSuccess(
      cryptoAmount != null && gt(cryptoAmount, '0')
        ? cryptoAmount
        : quotedCryptoAmount
    )
  } else if (status === 'cancelled') {
    await showToast(
      lstrings.fiat_plugin_buy_cancelled,
      NOT_SUCCESS_TOAST_HIDE_MS
    )
  } else if (FAILED_STATUSES.includes(status)) {
    await showToast(
      lstrings.fiat_plugin_buy_failed_try_again,
      NOT_SUCCESS_TOAST_HIDE_MS
    )
  } else {
    if (order != null && status !== 'pendingPayment') {
      console.warn(`Banxa buy returned with order status ${status}`)
    }
    await showToast(
      lstrings.fiat_plugin_buy_unknown_status,
      NOT_SUCCESS_TOAST_HIDE_MS
    )
  }
  await exitScene()
}

// ---------------------------------------------------------------------------
// Selling
// ---------------------------------------------------------------------------

interface BanxaSellPayment {
  cryptoAmount: string
  depositAddress: string
  depositTag?: string
}

/**
 * What to send for a sell order, once Banxa asks for it. Before that, the
 * order's address is the customer's own.
 */
const getSellPayment = (
  order: BanxaOrderState
): BanxaSellPayment | undefined => {
  const { cryptoAmount, status, walletAddress, walletAddressTag } = order
  if (status !== 'waitingPayment') return
  if (cryptoAmount == null || !gt(cryptoAmount, '0')) return
  if (walletAddress == null || walletAddress === '') return
  return {
    cryptoAmount,
    depositAddress: walletAddress,
    depositTag: walletAddressTag === '' ? undefined : walletAddressTag
  }
}

const describeUnpayable = ({ id }: BanxaOrderState): string =>
  `Banxa order ${id} waits for a payment without an address or amount`

/**
 * What a poll should send for a sell order, or undefined before Banxa asks.
 *
 * @throws When Banxa asks, but does not say what to send.
 */
export const getDueSellPayment = (
  order: BanxaOrderState
): BanxaSellPayment | undefined => {
  const payment = getSellPayment(order)
  if (payment == null && order.status === 'waitingPayment') {
    throw new BanxaOrderError(
      lstrings.error_generic_message,
      describeUnpayable(order)
    )
  }
  return payment
}

export const makeSellSendParams = (
  wallet: EdgeCurrencyWallet,
  tokenId: EdgeTokenId,
  payment: BanxaSellPayment
): SendScene2Params => {
  const { cryptoAmount, depositAddress, depositTag } = payment
  const { multiplier } = getExchangeDenom(wallet.currencyConfig, tokenId)
  const spendInfo: EdgeSpendInfo = {
    tokenId,
    spendTargets: [
      {
        nativeAmount: ceil(mul(cryptoAmount, multiplier), 0),
        publicAddress: depositAddress
      }
    ]
  }
  if (depositTag != null) {
    const { memoOptions = [] } = wallet.currencyInfo
    spendInfo.memos = [
      memoOptions.some(option => option.hidden !== true)
        ? createEdgeMemo(memoOptions, depositTag)
        : { type: 'text', value: depositTag }
    ]
  }
  return {
    walletId: wallet.id,
    tokenId,
    spendInfo,
    lockTilesMap: { address: true, amount: true, wallet: true },
    hiddenFeaturesMap: { address: true }
  }
}

/**
 * Runs a sell order in the in-app web view.
 *
 * Banxa asks for the crypto either on its status page, which this polls, or
 * by returning to the app. Both can happen for one order, a return is
 * reported more than once on Android, and a lookup can be in flight when the
 * customer leaves, so only the first request for payment may open the send
 * scene.
 *
 * @returns The parameters to open the web view with.
 */
export function makeBanxaSellFlow(params: {
  checkoutUrl: string
  orderId: string
  wallet: EdgeCurrencyWallet
  tokenId: EdgeTokenId
  lookUpOrder: () => Promise<BanxaOrderState>
  confirmOrder: (payment: BanxaPaymentReport) => Promise<void>
  /**
   * Opens the send scene. Rejects with `SendErrorBackPressed` or
   * `SendErrorNoTransaction` when it closes without sending.
   */
  send: (sendParams: SendScene2Params) => Promise<EdgeTransaction>
  onSent: (cryptoAmount: string) => void | Promise<void>
  showToast: (message: string, autoHideMs?: number) => void | Promise<void>
  showError: (error: unknown) => void | Promise<void>
  exitScene: () => void | Promise<void>
}): Required<
  Pick<
    FiatPluginOpenWebViewParams,
    'onClose' | 'onShouldStartLoad' | 'onUrlChange' | 'url'
  >
> {
  const {
    checkoutUrl,
    confirmOrder,
    exitScene,
    lookUpOrder,
    onSent,
    orderId,
    send,
    showError,
    showToast,
    tokenId,
    wallet
  } = params
  const { origin: checkoutOrigin } = new URL(checkoutUrl)

  let interval: ReturnType<typeof setInterval> | undefined
  let polling = false
  let returning = false
  let sendOpened = false
  let sent = false
  let closed = false
  // Banxa is finished with the web view, so a finished payment closes it:
  let returned = false

  const reportError = (error: unknown): void => {
    const report = async (): Promise<void> => {
      await showError(error)
    }
    report().catch((showErrorFailure: unknown) => {
      console.warn(`Failed to show Banxa error: ${String(showErrorFailure)}`)
    })
  }
  const pollFailures = makeFailureTracker({
    name: 'Banxa order poll',
    describe: describeError,
    isQuiet: isTransient,
    show: reportError,
    showAfter: SELL_POLL_FAILURES_SHOWN
  })

  const stopPolling = (): void => {
    pollFailures.finish()
    clearInterval(interval)
    interval = undefined
  }

  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    stopPolling()
    await exitScene()
  }

  const sendPayment = async (payment: BanxaSellPayment): Promise<void> => {
    if (closed || sendOpened) return
    sendOpened = true
    stopPolling()

    let transaction: EdgeTransaction
    try {
      transaction = await send(makeSellSendParams(wallet, tokenId, payment))
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : undefined
      await close()
      if (message === SendErrorNoTransaction) {
        await showToast(lstrings.fiat_plugin_sell_failed_to_send_try_again)
      } else if (message !== SendErrorBackPressed) {
        await showError(error)
      }
      return
    }
    sent = true

    // The crypto is on its way, so nothing below may look like a failed sale:
    try {
      await onSent(payment.cryptoAmount)
    } catch (error: unknown) {
      console.warn(`Failed to log Banxa sell: ${String(error)}`)
    }
    try {
      await runWithTimeout(
        confirmOrder({
          transactionHash: transaction.txid,
          targetAddress: payment.depositAddress,
          targetAddressTag: payment.depositTag
        }),
        CONFIRM_TIMEOUT_MS
      )
    } catch (error: unknown) {
      console.warn(
        `Failed to confirm Banxa order ${orderId} with transaction ${
          transaction.txid
        }: ${describeError(error)}`
      )
    }
    if (returned) await close()
  }

  const pollOrder = async (): Promise<void> => {
    if (polling || returning || sendOpened || closed) return
    polling = true
    let payment: BanxaSellPayment | undefined
    try {
      const order = await runWithTimeout(lookUpOrder(), LOOKUP_TIMEOUT_MS)
      payment = getDueSellPayment(order)
      pollFailures.finish()
    } catch (error: unknown) {
      // The next poll asks again, unless the customer left or returned:
      if (closed || returning) return
      pollFailures.fail(error)
    } finally {
      polling = false
    }
    // A return that arrived meanwhile does its own lookup:
    if (payment == null || returning) return
    await sendPayment(payment)
  }

  const handleReturn = async (): Promise<void> => {
    returned = true
    if (sent) {
      await close()
      return
    }
    if (closed || returning || sendOpened) return
    returning = true

    const order = await lookUpReturnedOrder({
      lookUpOrder,
      isSettled: order =>
        order.status !== 'pendingPayment' &&
        (order.status !== 'waitingPayment' || getSellPayment(order) != null),
      isClosed: () => closed
    })
    if (closed) return

    const payment = order == null ? undefined : getSellPayment(order)
    if (payment != null) {
      await sendPayment(payment)
      return
    }

    await close()
    if (order?.status === 'waitingPayment') {
      console.warn(describeUnpayable(order))
    }
    if (order?.status === 'cancelled') {
      await showToast(
        lstrings.fiat_plugin_sell_cancelled,
        NOT_SUCCESS_TOAST_HIDE_MS
      )
    } else if (
      order == null ||
      order.status === 'waitingPayment' ||
      FAILED_STATUSES.includes(order.status)
    ) {
      await showToast(
        lstrings.fiat_plugin_sell_failed_try_again,
        NOT_SUCCESS_TOAST_HIDE_MS
      )
    } else if (
      order.status !== 'pendingPayment' &&
      !PAID_STATUSES.includes(order.status)
    ) {
      console.warn(`Banxa sell returned with order status ${order.status}`)
    }
  }

  return {
    url: checkoutUrl,

    onClose() {
      closed = true
      stopPolling()
    },

    onShouldStartLoad(url) {
      if (!isReturnUrl(url, 'success')) return true
      handleReturn().catch(reportError)
      return false
    },

    async onUrlChange(url) {
      if (isReturnUrl(url, 'success')) {
        await handleReturn()
        return
      }
      if (
        url.startsWith(`${checkoutOrigin}/status/`) &&
        !sendOpened &&
        !closed
      ) {
        interval ??= setInterval(() => {
          pollOrder().catch(reportError)
        }, SELL_POLL_MS)
      }
    }
  }
}
