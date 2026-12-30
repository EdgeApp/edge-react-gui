import { lstrings } from '../locales/strings'

/**
 * The copy for a `PendingFundsError`. A plugin's own reason shows as is, and
 * an empty message asks for the app's localized copy.
 */
export const getPendingFundsMessage = (error: Error): string =>
  error.message === ''
    ? lstrings.send_funds_not_spendable_error_message
    : error.message
