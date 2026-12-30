import { asMaybeInsufficientFundsError } from 'edge-core-js'

import { lstrings } from '../locales/strings'
import { normalizeError } from './normalizeError'

/**
 * The error an asset's row shows when its fee cannot be priced. A short balance
 * is expected, and anything else is logged.
 */
export function getFeeRowError(error: unknown, action: string): Error {
  // Core errors lose their class crossing the bridge, so match by name:
  const insufficientFundsError = asMaybeInsufficientFundsError(error)
  if (insufficientFundsError != null) return insufficientFundsError

  console.warn(`Cannot price the ${action}:`, error)
  const rowError = normalizeError(error)
  return rowError.message === ''
    ? new Error(lstrings.migrate_unknown_error_fragment)
    : rowError
}
