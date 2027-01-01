import type { EdgeE2eContext } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import {
  DATABASE_NOTE,
  noteNewest,
  openHistory,
  rowOf,
  signInShowingAll,
  STANDING_BITCOIN,
  STANDING_ZKSYNC,
  type StandingChain,
  waitForRowCount
} from '../../../rigs/database'
import {
  cliNewestTxid,
  cliQueryAgrees,
  cliQueryFindsOnly,
  cliRequirePlugins,
  cliTxNotesByNewLogins,
  cliWaitForTransactions
} from '../../../rigs/edgeCli'

/**
 * The CLI's account-wide queries on a wallet with real history, against what
 * the phone lists. Both read the account's database, each on its own device.
 */
async function cliAgreesOn(
  ctx: EdgeE2eContext,
  chain: StandingChain
): Promise<void> {
  const account = await ctx.freshAccount()
  await cliRequirePlugins(ctx, [chain.pluginId])
  const standing = await ctx.standingKeys(chain.walletType)
  const { walletId } = standing
  const rows = await cliWaitForTransactions(
    ctx,
    walletId,
    standing.transactions
  )

  await signInShowingAll(ctx, account, rowOf(standing, chain), 'phone')
  await openHistory(ctx, rowOf(standing, chain), 'phone')
  await waitForRowCount(ctx, rows, 'phone')
  await cliQueryAgrees(ctx, walletId, rows)
  await ctx.checkpoint('counted', { on: 'phone', screenshot: false })

  // The CLI's own login never reads a note the phone writes after it
  // (EdgeApp/edge-core-js#759), so it signs in again until it has the note:
  const txid = await cliNewestTxid(ctx, walletId)
  await noteNewest(ctx, 'phone')
  await cliTxNotesByNewLogins(
    ctx,
    account,
    { walletId, txid, transactions: standing.transactions },
    DATABASE_NOTE
  )
  await cliQueryFindsOnly(ctx, DATABASE_NOTE, txid)
  await ctx.checkpoint('noted', { on: 'phone', screenshot: false })
}

export default defineHarness({
  id: 'wallets/database/cliAgrees',
  title: 'The CLI queries the same transactions a phone lists',
  kind: 'e2e',
  covers: [
    'src/cli/engine/routes/accountTransactions.ts',
    'src/components/scenes/TransactionListScene.tsx',
    'src/hooks/useTransactionList.ts',
    'e2e/rigs/database.ts',
    'e2e/rigs/edgeCli.ts'
  ],
  surfaces: {
    'ios-app': {
      devices: [
        { role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        {
          role: 'phone',
          needs: { class: 'android-phone' },
          simulator: 'never'
        }
      ]
    }
  },
  stack: 'isolated',
  world: 'fresh',
  cli: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: 9,
  scenarios: {
    async bitcoin(ctx) {
      await cliAgreesOn(ctx, STANDING_BITCOIN)
    },
    async zksync(ctx) {
      await cliAgreesOn(ctx, STANDING_ZKSYNC)
    }
  }
})
