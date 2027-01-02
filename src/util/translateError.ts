import { asEither, asObject, asString } from 'cleaners'
import {
  asMaybeReadOnlyWalletError,
  asMaybeWalletShareError,
  type WalletShareError
} from 'edge-core-js'

import { CONFIG } from '../config'
import { lstrings } from '../locales/strings'
import {
  PaymentProtoError,
  translatePaymentProtoError
} from '../types/PaymentProtoError'
import {
  RampIpCountryError,
  translateRampIpCountryError
} from '../types/RampIpCountryError'
import {
  RampLoginError,
  translateRampLoginError
} from '../types/RampLoginError'
import {
  ResolutionError,
  translateResolutionError
} from '../types/ResolutionError'

const asErrorMessage = asEither(
  asString,
  (raw: unknown) => asObject({ message: asString })(raw).message,
  (raw: unknown) => `Unrecognized exception: ${String(raw)}`
)

/**
 * Something got thrown, so turn that into a dev-friendly string.
 * @param {*} error Some value we got from `catch`
 * @returns A string with (hopefully) enough information to debug the issue.
 */
export function makeErrorLog(error: unknown): string {
  let message = asErrorMessage(error)
  if (
    CONFIG.DEBUG_CORE ||
    CONFIG.DEBUG_PLUGINS ||
    CONFIG.DEBUG_VERBOSE_LOGGING
  ) {
    if (error instanceof Error) message += `\n${error.stack}`
    message += `\n${JSON.stringify(error, null, 2)}`
  }
  return message
}

/**
 * Something got thrown, so turn that into a human-friendly message string.
 * @param {*} error Some value we got from `catch`
 * @returns A translated, human-friendly string (in many cases).
 */
export function translateError(error: unknown): string {
  // Translate each individual error:
  if (Array.isArray(error)) {
    // Join multiple errors together separated by a semi-colon. This should
    // also flatten nested arrays because of the recursion.
    return error.map(translateError).join('; ')
  }

  // GUI Error types:
  if (error instanceof PaymentProtoError)
    return translatePaymentProtoError(error)
  if (error instanceof ResolutionError) return translateResolutionError(error)
  if (error instanceof RampIpCountryError) {
    return translateRampIpCountryError(error)
  }
  if (error instanceof RampLoginError) return translateRampLoginError(error)

  // Core error types:
  const walletShareError = asMaybeWalletShareError(error)
  if (walletShareError != null)
    return translateWalletShareError(walletShareError)
  if (asMaybeReadOnlyWalletError(error) != null)
    return lstrings.view_only_wallet_error

  return asErrorMessage(error)
}

function translateWalletShareError(error: WalletShareError): string {
  switch (error.reason) {
    case 'closed':
      return lstrings.wallet_share_error_closed
    case 'notFound':
      return lstrings.wallet_share_error_not_found
    case 'tooLarge':
      return lstrings.wallet_share_error_too_large
  }
}
