import { asMaybeWalletShareError } from 'edge-core-js'

/**
 * True if core refused to touch a share because it is already answered, or has
 * ended. A cancel that is refused this way came too late: the share goes on,
 * and still has to be followed to its end.
 */
export const isShareClosedError = (error: unknown): boolean =>
  asMaybeWalletShareError(error)?.reason === 'closed'
