import type { EdgeTokenId } from 'edge-core-js'

/** An InsufficientFundsError, which loses its class on the core's bridge. */
export const makeBridgedFundsError = (tokenId: EdgeTokenId): Error =>
  Object.assign(new Error(`Insufficient ${tokenId ?? 'funds'}`), {
    name: 'InsufficientFundsError',
    tokenId
  })
