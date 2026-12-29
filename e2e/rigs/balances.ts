import {
  asArray,
  asEither,
  asNull,
  asNumber,
  asObject,
  asOptional,
  asString
} from 'cleaners'

import type { EdgeE2eContext } from '../core/context'
import type { ElementSelector } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { cliJudge, PEER_POLL_MS, PEER_SYNC_MS } from './edgeCli'
import { pollUntil, type WaitClock } from './pollUntil'
import { whole } from './tap'

/**
 * The title of the card a wallet's own scene shows while the wallet syncs
 * (`sync_status_title`). The scene draws it only for a chain whose engine
 * reports blocks or other details, and takes it away a second after the sync
 * is done, so its absence alone does not say that a wallet has synced.
 */
export const SYNC_CARD_TITLE = 'Sync in Progress'

/**
 * An amount as the app writes it (`formatNumber`), from the plain decimal the
 * CLI answers: the whole part in groups of three and no zeros at the end. It
 * is the en-US form, which the phones show.
 */
export function shownAmount(displayAmount: string): string {
  const [integers, decimals = ''] = displayAmount.split('.')
  const grouped = integers.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const trimmed = decimals.replace(/0+$/, '')
  return trimmed === '' ? grouped : `${grouped}.${trimmed}`
}

/**
 * The balance on a wallet's own scene, above its transactions: the amount
 * and the denomination's name in one text of its own (`TransactionListTop`),
 * such as `0.369074 FIRO`. It is the whole text, since Android finds any
 * text that holds a plain one, and `0 BTC` is in `10 BTC`. The Total Balance
 * card of Home and the wallet list is another thing: its digits are animated,
 * one element each, and no selector reads them.
 */
export function balanceText(
  displayAmount: string,
  denomination: string
): ElementSelector {
  return { text: whole(`${shownAmount(displayAmount)} ${denomination}`) }
}

/** `currency-wallets`: of each wallet only its id and how far it has synced. */
const asSyncAnswer = asObject({
  currencyWallets: asArray(
    asObject({
      walletId: asString,
      syncStatus: asOptional(asObject({ totalRatio: asNumber }))
    })
  )
})

/** `balance-map`: of each asset only whose it is and its display amount. */
const asBalancesAnswer = asObject({
  balances: asArray(
    asObject({
      tokenId: asEither(asString, asNull),
      displayAmount: asEither(asString, asNull)
    })
  )
})

/**
 * The balance of a wallet's own coin as the CLI knows it once the wallet has
 * synced, in the account's display denomination, as a plain decimal: what
 * the app shows for the same wallet. It waits for the CLI's sync first, for
 * up to `timeoutMs`, since a wallet's balance grows while its engine still
 * reads the chain.
 *
 * The wallet may hold real funds, so a failure names the command, its exit
 * code and the CLI's error code, never what the CLI said, and the percentage
 * it synced to, never an amount.
 */
export async function cliSyncedBalance(
  ctx: EdgeE2eContext,
  walletId: string,
  clock?: WaitClock,
  timeoutMs: number = PEER_SYNC_MS
): Promise<string> {
  const listArgs = ['currency-wallets']
  await pollUntil(
    async () => {
      const { currencyWallets } = cliJudge(
        listArgs,
        await ctx.cli(listArgs),
        asSyncAnswer,
        { withheld: true }
      )
      const wallet = currencyWallets.find(
        wallet => wallet.walletId === walletId
      )
      return wallet?.syncStatus?.totalRatio ?? 0
    },
    ratio => (ratio >= 1 ? ratio : undefined),
    {
      timeoutMs,
      intervalMs: PEER_POLL_MS,
      failure: ratio =>
        `edge-cli's wallet synced ${Math.floor(
          ratio * 100
        )}% of the way within ${Math.round(timeoutMs / 1000)} s`,
      clock
    }
  )
  // With no token id the CLI answers every asset the wallet tracks, and the
  // chain's own coin is the one with no token id:
  const balanceArgs = ['balance-map', `--wallet-id=${walletId}`]
  const { balances } = cliJudge(
    balanceArgs,
    await ctx.cli(balanceArgs),
    asBalancesAnswer,
    { withheld: true }
  )
  const own = balances.find(balance => balance.tokenId == null)
  if (own?.displayAmount == null) {
    throw new CheckpointFailure(
      "edge-cli balance-map listed no balance of the chain's own coin"
    )
  }
  return own.displayAmount
}
