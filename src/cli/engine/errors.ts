/**
 * The engine's error contract, in one place.
 *
 * Three jobs. `EngineError` and `engineError()` are what a route throws when
 * the fault is the caller's. `mapCoreError` turns an `edge-core-js` error
 * type into the published code, status and `details` for it — a table, so an
 * arm cannot be the only place a code appears. And `toErrorBody` is the sink
 * every failure passes through on its way to the wire.
 *
 * Every code here must be in the catalogue in `docs/api/shared.ts`, which
 * `npm run docs:api:verify` enforces: a code the engine can emit and the
 * reference cannot describe is a contract a caller cannot program against.
 */
import { asNumber, asObject, asOptional, asString, asUnknown } from 'cleaners'
import {
  asMaybeChallengeError,
  asMaybeDustSpendError,
  asMaybeInsufficientFundsError,
  asMaybeNetworkError,
  asMaybeNoAmountSpecifiedError,
  asMaybeObsoleteApiError,
  asMaybeOtpError,
  asMaybePasswordError,
  asMaybePendingFundsError,
  asMaybePinDisabledError,
  asMaybeReadOnlyWalletError,
  asMaybeSameCurrencyError,
  asMaybeSpendToSelfError,
  asMaybeSwapAboveLimitError,
  asMaybeSwapAddressError,
  asMaybeSwapBelowLimitError,
  asMaybeSwapCurrencyError,
  asMaybeSwapPermissionError,
  asMaybeUsernameError,
  asMaybeWalletShareError,
  type WalletShareError
} from 'edge-core-js'

/**
 * What a thrown value says, whatever it is.
 *
 * Re-exported from `src/util/errorMessage.ts`, where it lives because the
 * shared GUI/CLI modules need the same helper and must not import the
 * engine's error contract to get it.
 */
import { errorMessage } from '../../util/errorMessage'

export { errorMessage }

export class EngineError extends Error {
  code: string
  status: number
  details?: Record<string, unknown>

  constructor(
    code: string,
    message: string,
    status: number,
    details?: Record<string, unknown>
  ) {
    super(message)
    this.name = 'EngineError'
    this.code = code
    this.status = status
    this.details = details
  }
}

export function engineError(
  code: string,
  message: string,
  status: number,
  details?: Record<string, unknown>
): EngineError {
  return new EngineError(code, message, status, details)
}

/**
 * The error envelope, as the cleaner that validates it.
 *
 * Here rather than in the client, so the side that writes the envelope and
 * the side that reads it share one declaration. The client imports it, the
 * way `clientResponses.ts` imports `asSession` from the engine.
 *
 * Not in `schemas.ts` with the other published shapes, because the
 * generator reads route declarations and this envelope belongs to no route:
 * it is the response of *every* route's failure, and
 * `scripts/buildApiDocs.ts` writes its schema by hand instead.
 */
export const asErrorBody = asObject({
  error: asObject({
    code: asString,
    message: asString,
    status: asNumber,
    details: asOptional(asObject(asUnknown))
  })
})

/**
 * The response every failure becomes.
 *
 * Named once, for this file and the client alike.
 *
 * The fields come from `asErrorBody`, so a field added to the envelope is a
 * compile error here rather than a second declaration that drifts.
 * `details` is optional where the cleaner materialises the key: a
 * hand-built failure should not have to spell `details: undefined`.
 */
type ErrorBody = ReturnType<typeof asErrorBody>
export interface ErrorResponse {
  status: number
  body: {
    error: Omit<ErrorBody['error'], 'details'> & {
      details?: ErrorBody['error']['details']
    }
  }
}

/**
 * A message the caller can act on.
 *
 * Every arm below copies core's own `message`, which is the right default —
 * it is written for a person. But most of core's error constructors take the
 * message as an argument, so an empty one reaches here, and a body of
 * `{"code":"PIN_DISABLED","message":""}` tells a caller nothing the code did
 * not already say.
 */
function messageOr(message: string, fallback: string): string {
  return message.trim() === '' ? fallback : message
}

export function toErrorBody(error: unknown): ErrorResponse {
  if (error instanceof EngineError) {
    return {
      status: error.status,
      body: {
        error: {
          code: error.code,
          message: error.message,
          status: error.status,
          details: error.details
        }
      }
    }
  }

  const mapped = mapCoreError(error)
  if (mapped != null) return mapped

  const message = errorMessage(error)

  // Before the `INTERNAL_ERROR` fallback, because `mapCoreError`'s only
  // network arm is core's own `NetworkError` and core raises that in exactly
  // one place — `login-fetch.js`, the auth server. A currency or swap
  // plugin's own `fetch` rejects with a plain `TypeError: fetch failed`
  // carrying `cause.code = ECONNREFUSED`/`ENOTFOUND`/`UND_ERR_*`. Without
  // this, `broadcast-tx`, `approve-swap-quote`, `get-max-spendable` and the
  // other routes that declare `NETWORK_ERROR` would answer
  // `500 INTERNAL_ERROR` for the commonest retryable failure there is, and
  // `EXIT_CODE_BY_ERROR` would give the script exit 1 where the published
  // table promises the retryable `EXIT.NETWORK`.
  //
  // Here rather than in each route's own `catch`, so every route gets the
  // one classification.
  if (isNetworkFailure(error)) {
    return {
      status: 503,
      body: {
        error: {
          code: 'NETWORK_ERROR',
          message,
          status: 503
        }
      }
    }
  }

  return {
    status: 500,
    body: {
      error: {
        code: 'INTERNAL_ERROR',
        message,
        status: 500
      }
    }
  }
}

/**
 * One core error type, and the response it becomes.
 *
 * A table rather than eighteen near-identical blocks: each arm states its
 * status once, and `mapCoreError` writes it to both the HTTP response and
 * the body, so the two cannot disagree and adding an arm is one entry.
 */
interface CoreErrorArm<T> {
  /** The `asMaybe*` cleaner that recognises it. */
  match: (error: unknown) => T | undefined
  code: string
  status: number
  /** Used when core's own message is empty. */
  fallback: string
  /** The fields this code promises in `details`. */
  details?: (error: T) => Record<string, unknown>
  /** Only for a code whose message is assembled rather than copied. */
  message?: (error: T) => string
}

/** Core has one class for a refused wallet share, and a code for each reason. */
function matchShareError(
  reason: WalletShareError['reason']
): (error: unknown) => WalletShareError | undefined {
  return error => {
    const shareError = asMaybeWalletShareError(error)
    return shareError?.reason === reason ? shareError : undefined
  }
}

/**
 * Checked in order, so a more specific arm can precede a general one.
 *
 * `any` on the arm type: each `asMaybe*` returns its own core error shape and
 * the table is heterogeneous by construction, which a single generic cannot
 * express without a union of all eighteen.
 */
const CORE_ERROR_ARMS: Array<CoreErrorArm<any>> = [
  {
    match: asMaybeChallengeError,
    code: 'CHALLENGE_REQUIRED',
    status: 403,
    fallback: 'Login requires a CAPTCHA challenge',
    // Assembled, not copied: the id and the URI are what a caller needs to
    // act on, and they are easy to miss in `details` alone.
    message: error =>
      [
        messageOr(error.message, 'Login requires a CAPTCHA challenge'),
        error.challengeId != null ? `challengeId=${error.challengeId}` : null,
        error.challengeUri != null
          ? `challengeUri=${error.challengeUri}`
          : null,
        'Retry the same request with body/query challengeId after solving, or use CLI --solve-captcha.'
      ]
        .filter((part): part is string => part != null && part !== '')
        .join(' '),
    details: error => ({
      challengeId: error.challengeId,
      challengeUri: error.challengeUri
    })
  },
  {
    match: asMaybePasswordError,
    code: 'PASSWORD_ERROR',
    status: 401,
    fallback: 'Invalid password',
    details: error => ({ wait: error.wait })
  },
  {
    match: asMaybeOtpError,
    code: 'OTP_REQUIRED',
    status: 401,
    fallback: 'Invalid OTP token',
    details: error => ({
      reason: error.reason,
      loginId: error.loginId,
      resetDate: error.resetDate?.toISOString(),
      resetToken: error.resetToken,
      voucherId: error.voucherId,
      voucherAuth: error.voucherAuth,
      voucherActivates: error.voucherActivates?.toISOString()
    })
  },
  {
    match: asMaybeUsernameError,
    code: 'USERNAME_ERROR',
    status: 400,
    fallback: 'Invalid username'
  },
  {
    match: asMaybePinDisabledError,
    code: 'PIN_DISABLED',
    status: 403,
    fallback: 'PIN login is disabled for this account'
  },
  {
    match: asMaybeInsufficientFundsError,
    code: 'INSUFFICIENT_FUNDS',
    status: 422,
    fallback: 'Insufficient funds',
    details: error => ({
      tokenId: error.tokenId,
      networkFee: error.networkFee
    })
  },
  {
    match: asMaybeDustSpendError,
    code: 'DUST_SPEND',
    status: 422,
    fallback: 'Amount is below the dust threshold'
  },
  {
    match: asMaybePendingFundsError,
    code: 'PENDING_FUNDS',
    status: 422,
    fallback: 'Funds are still pending'
  },
  {
    match: asMaybeSpendToSelfError,
    code: 'SPEND_TO_SELF',
    status: 422,
    fallback: 'Cannot send to the sending wallet'
  },
  {
    match: asMaybeReadOnlyWalletError,
    code: 'READ_ONLY_WALLET',
    status: 422,
    fallback: 'Cannot spend or sign with a view-only wallet'
  },
  {
    match: asMaybeNoAmountSpecifiedError,
    code: 'NO_AMOUNT_SPECIFIED',
    status: 400,
    fallback: 'No amount specified'
  },
  {
    match: asMaybeNetworkError,
    code: 'NETWORK_ERROR',
    status: 503,
    fallback: 'Network request failed'
  },
  {
    match: asMaybeObsoleteApiError,
    code: 'OBSOLETE_API',
    status: 426,
    fallback: 'This API version is no longer supported'
  },
  {
    match: asMaybeSwapAboveLimitError,
    code: 'SWAP_ABOVE_LIMIT',
    status: 422,
    fallback: 'Amount is above the exchange maximum',
    details: error => ({
      swapPluginId: error.swapPluginId,
      nativeMax: error.nativeMax,
      direction: error.direction
    })
  },
  {
    match: asMaybeSwapBelowLimitError,
    code: 'SWAP_BELOW_LIMIT',
    status: 422,
    fallback: 'Amount is below the exchange minimum',
    details: error => ({
      swapPluginId: error.swapPluginId,
      nativeMin: error.nativeMin,
      direction: error.direction
    })
  },
  {
    match: asMaybeSwapCurrencyError,
    code: 'SWAP_CURRENCY',
    status: 422,
    fallback: 'The exchange does not support this currency pair',
    details: error => ({
      pluginId: error.pluginId,
      fromTokenId: error.fromTokenId,
      toTokenId: error.toTokenId
    })
  },
  {
    match: asMaybeSwapPermissionError,
    code: 'SWAP_PERMISSION',
    status: 403,
    fallback: 'The exchange refused this request',
    details: error => ({ pluginId: error.pluginId, reason: error.reason })
  },
  {
    match: asMaybeSwapAddressError,
    code: 'SWAP_ADDRESS',
    status: 422,
    fallback: 'The exchange refused this address',
    details: error => ({
      swapPluginId: error.swapPluginId,
      reason: error.reason
    })
  },
  {
    match: asMaybeSameCurrencyError,
    code: 'SAME_CURRENCY',
    status: 400,
    fallback: 'Cannot exchange a currency for itself'
  },
  {
    match: matchShareError('closed'),
    code: 'WALLET_SHARE_CLOSED',
    status: 409,
    fallback: 'This request is no longer open'
  },
  {
    match: matchShareError('notFound'),
    code: 'WALLET_SHARE_NOT_FOUND',
    status: 404,
    fallback: 'This share link has expired'
  },
  {
    match: matchShareError('tooLarge'),
    code: 'WALLET_SHARE_TOO_LARGE',
    status: 422,
    fallback: 'Too many wallets to share at once'
  }
]

/**
 * Node and undici error codes that mean the request never got an answer.
 *
 * `fetch` rejects with a `TypeError: fetch failed` whose `cause` carries the
 * code, and React Native's polyfill with `Network request failed`; core's own
 * `NetworkError` is a different thing and `toErrorBody` already maps it.
 */
const NETWORK_FAILURE_CODES = new Set([
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET'
])

const NETWORK_FAILURE_MESSAGES = [
  'fetch failed',
  'network request failed',
  'network timeout',
  'socket hang up'
]

/**
 * Whether a plain `Error` means the request never reached the other end.
 *
 * The question a route has to answer before it can call a failure retryable.
 * `NETWORK_ERROR` with status 503 is what the published exit-code table
 * presents as the retryable class, so a merchant's 404, a payload that will
 * not parse or a plugin with no `getPaymentProtocolInfo` reported as one
 * would tell a script to try again for ever.
 *
 * Exported for its test, and because any route doing its own `catch` around a
 * network call needs the same answer.
 */
export function isNetworkFailure(error: unknown): boolean {
  for (
    let step: unknown = error, depth = 0;
    step != null && depth < 4;
    depth++
  ) {
    if (!(step instanceof Error)) break
    const code = (step as { code?: unknown }).code
    if (typeof code === 'string' && NETWORK_FAILURE_CODES.has(code)) return true
    const message = step.message.toLowerCase()
    if (NETWORK_FAILURE_MESSAGES.some(text => message.includes(text))) {
      return true
    }
    step = (step as { cause?: unknown }).cause
  }
  return false
}

/**
 * The response a core error becomes, or `undefined` for anything else.
 *
 * Exported so a route that wraps a core call in its own `catch` can tell an
 * error this file already classifies from one it is about to reinterpret.
 */
export function mapCoreError(error: unknown): ErrorResponse | undefined {
  for (const arm of CORE_ERROR_ARMS) {
    const matched = arm.match(error)
    if (matched == null) continue
    // An all-undefined projection is omitted, not sent as `{}`: several arms
    // promise fields core may not have set, and `details: {}` tells a caller
    // there is detail when there is none.
    const projected = arm.details?.(matched)
    const details =
      projected != null &&
      Object.values(projected).some(value => value !== undefined)
        ? projected
        : undefined
    return {
      status: arm.status,
      body: {
        error: {
          code: arm.code,
          message:
            arm.message?.(matched) ?? messageOr(matched.message, arm.fallback),
          status: arm.status,
          ...(details != null ? { details } : {})
        }
      }
    }
  }
  return undefined
}
