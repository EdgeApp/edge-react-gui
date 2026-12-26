import {
  asArray,
  asEither,
  asNumber,
  asObject,
  asOptional,
  asString,
  asValue
} from 'cleaners'

import type { EdgeE2eContext } from '../core/context'
import { CheckpointFailure } from '../core/result'
import { poll } from '../core/serverChecks'
import { cliOk } from './edgeCli'
import type { WalletFormat } from './walletTypes'

/** A wallet of the account the CLI is signed in to. */
const asPeerWallet = asObject({
  id: asString,
  /** Empty until the wallet has one. */
  name: asOptional(asString, ''),
  /** Such as `wallet:bitcoin`. */
  type: asString
})
export type PeerWallet = ReturnType<typeof asPeerWallet>

/**
 * `currency-wallets`: every active wallet, those core has loaded and the types
 * of the others, which are still loading or failed to. A type is empty when
 * core has no key for the wallet.
 *
 * A wallet of a plugin the CLI has off is in neither list, active or not, so
 * the peer says nothing about it. The checkout's `config.json` or
 * `corePluginsTable.ts` can keep any plugin off, so a caller that concludes
 * something from a wallet's absence passes its plugin to `cliRequirePlugins`
 * first. Those of `CLI_DISABLED_PLUGINS` (Monero, Pirate Chain, Zano and Zcash)
 * are always off, and never pass it.
 */
const asWalletsAnswer = asObject({
  currencyWallets: asArray(asPeerWallet),
  unloadedWallets: asArray(asObject({ walletType: asString }))
})

/** The peer's active wallets of the plugins it has on, as its last sync left them. */
export interface PeerWallets {
  loaded: PeerWallet[]
  /** The types of the active wallets it has not loaded, or could not. */
  unloaded: string[]
}

/** `create-currency-wallets`: an outcome for each wallet, in the order asked. */
export const asCreatedWallets = asObject({
  results: asArray(
    asEither(
      asObject({ ok: asValue(true), wallet: asObject({ id: asString }) }),
      asObject({
        ok: asValue(false),
        error: asString,
        code: asString,
        status: asNumber
      })
    )
  )
})

/** `get-addresses`: a wallet's receive addresses. */
export const asAddressesAnswer = asObject({
  addresses: asArray(asObject({ publicAddress: asString }))
})

/** The pause between two looks at the peer's wallets. */
const PEER_PAUSE_MS = 2000

export async function peerWallets(ctx: EdgeE2eContext): Promise<PeerWallets> {
  const { currencyWallets, unloadedWallets } = await cliOk(
    ctx,
    ['currency-wallets'],
    asWalletsAnswer
  )
  return {
    loaded: currencyWallets,
    unloaded: unloadedWallets.map(({ walletType }) => walletType)
  }
}

/**
 * Whether the peer has an active wallet of a type, loaded or not. That none
 * is among the loaded ones alone does not say that the account has none: each
 * loads by itself, some seconds after it became active.
 *
 * False says that no such wallet is active only when the CLI has the type's
 * plugin on, as a type whose plugin is off is in neither list. So the caller
 * has passed the plugin to `cliRequirePlugins` before, which one of
 * `CLI_DISABLED_PLUGINS`, such as Zcash's, never passes.
 */
export const peerHasType = (
  { loaded, unloaded }: PeerWallets,
  type: string
): boolean =>
  unloaded.includes(type) || loaded.some(wallet => wallet.type === type)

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

/** The same answer's kinds of address, such as `segwitAddress`. */
const asAddressTypesAnswer = asObject({
  addresses: asArray(asObject({ addressType: asString }))
})

/**
 * The format of one of the peer's wallets, of a type the app offers in two.
 * The CLI does not name it, but only a Segwit wallet has a `segwitAddress`.
 */
export async function peerFormat(
  ctx: EdgeE2eContext,
  walletId: string
): Promise<WalletFormat> {
  const { addresses } = await cliOk(
    ctx,
    ['get-addresses', `--wallet-id=${walletId}`],
    asAddressTypesAnswer
  )
  if (addresses.length === 0)
    throw new CheckpointFailure('edge-cli get-addresses answered no address')
  return addresses.some(({ addressType }) => addressType === 'segwitAddress')
    ? 'bip49'
    : 'bip44'
}

/**
 * Looks at the peer's wallets until `wrongIn` finds nothing wrong with them,
 * and answers them. A change the phone makes reaches the peer through the
 * sync server, after a sync of each. Running out of `waitMs` is the app's
 * failure, and names `what`, all that was wrong at the last look, and the
 * wallets.
 */
export async function waitForPeer(
  ctx: EdgeE2eContext,
  what: string,
  wrongIn: (peer: PeerWallets) => string[],
  opts: { waitMs: number; sleep?: (ms: number) => Promise<void> }
): Promise<PeerWallets> {
  const { waitMs, sleep } = opts
  let last: PeerWallets = { loaded: [], unloaded: [] }
  let wrong: string[] = []
  return await poll(
    `${what} on the peer`,
    async () => {
      last = await peerWallets(ctx)
      wrong = wrongIn(last)
      return wrong.length === 0 ? last : undefined
    },
    {
      tries: Math.ceil(waitMs / PEER_PAUSE_MS) + 1,
      intervalMs: PEER_PAUSE_MS,
      sleep,
      why: () => {
        const { loaded, unloaded } = last
        const names = loaded.map(({ name, type }) => `${name} (${type})`)
        return [
          wrong.join(', '),
          ...(unloaded.length === 0
            ? []
            : [`it has not loaded ${unloaded.map(typeName).join(', ')}`]),
          `it lists ${loaded.length} wallets: ${names.join(', ')}`
        ].join('; ')
      }
    }
  )
}

const typeName = (type: string): string =>
  type === '' ? 'a wallet with no key' : type
