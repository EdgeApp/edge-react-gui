import { asArray, asEither, asNull, asObject, asString } from 'cleaners'

import type { EdgeE2eContext } from '../core/context'
import { CheckpointFailure } from '../core/result'
import { poll } from '../core/serverChecks'
import { cliOk } from './edgeCli'

/** A wallet of the account the CLI is signed in to. */
export interface PeerWallet {
  id: string
  /** Empty until the wallet has one. */
  name: string
  /** Such as `wallet:bitcoin`. */
  type: string
}

/** `currency-wallets`: the loaded wallets. */
const asWalletsAnswer = asObject({
  currencyWallets: asArray(
    asObject({ id: asString, name: asEither(asString, asNull), type: asString })
  )
})

/** `get-addresses`: a wallet's receive addresses. */
const asAddressesAnswer = asObject({
  addresses: asArray(asObject({ publicAddress: asString }))
})

/** The pause between two looks at the peer's wallets. */
export const PEER_PAUSE_MS = 2000

/** The peer's wallets, as its last sync left them. */
export async function peerWallets(ctx: EdgeE2eContext): Promise<PeerWallet[]> {
  const { currencyWallets } = await cliOk(
    ctx,
    ['currency-wallets'],
    asWalletsAnswer
  )
  return currencyWallets.map(({ id, name, type }) => ({
    id,
    name: name ?? '',
    type
  }))
}

/** The first receive address of one of the peer's wallets. */
export async function peerAddress(
  ctx: EdgeE2eContext,
  walletId: string
): Promise<string> {
  const { addresses } = await cliOk(
    ctx,
    ['get-addresses', `--wallet-id=${walletId}`],
    asAddressesAnswer
  )
  if (addresses.length === 0)
    throw new CheckpointFailure('edge-cli get-addresses answered no address')
  return addresses[0].publicAddress
}

/**
 * Looks at the peer's wallets until they pass, and answers them. A change
 * the phone makes reaches the peer through the sync server, after a sync of
 * each. Running out of `waitMs` is the app's failure, and names `what`.
 */
export async function waitForPeer(
  ctx: EdgeE2eContext,
  what: string,
  passes: (wallets: PeerWallet[]) => boolean,
  opts: { waitMs: number; sleep?: (ms: number) => Promise<void> }
): Promise<PeerWallet[]> {
  const { waitMs, sleep } = opts
  let last: PeerWallet[] = []
  return await poll(
    `${what} on the peer`,
    async () => {
      last = await peerWallets(ctx)
      return passes(last) ? last : undefined
    },
    {
      tries: Math.ceil(waitMs / PEER_PAUSE_MS) + 1,
      intervalMs: PEER_PAUSE_MS,
      sleep,
      why: () =>
        `it lists ${last.length} wallets: ${last
          .map(({ name, type }) => `${name} (${type})`)
          .join(', ')}`
    }
  )
}
