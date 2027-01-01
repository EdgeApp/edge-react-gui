import type { EdgeE2eContext } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import {
  DATABASE_NOTE,
  noteNewest,
  openHistory,
  signInShowingAll,
  STANDING_BITCOIN,
  STANDING_ZKSYNC,
  type StandingChain,
  standingHistory,
  waitForRowCount
} from '../../../rigs/database'
import {
  cliNewestTxid,
  cliQueryAgrees,
  cliQueryFindsOnly,
  cliTxNotesByNewLogins
} from '../../../rigs/edgeCli'

/**
 * The CLI's account-wide queries on a wallet with real history, against what
 * the phone lists. Both read the account's database, each on its own device.
 */
async function cliAgreesOn(
  ctx: EdgeE2eContext,
  chain: StandingChain
): Promise<void> {
  const { account, wallet, walletId, rows } = await standingHistory(ctx, chain)

  await signInShowingAll(ctx, account, wallet, 'phone')
  await openHistory(ctx, wallet, 'phone')
  await waitForRowCount(ctx, rows, 'phone')
  await cliQueryAgrees(ctx, walletId, rows)
  await ctx.checkpoint('counted', { on: 'phone', screenshot: false })

  // The CLI's own login never reads a note the phone writes after it
  // (EdgeApp/edge-core-js#759), so it signs in again until it has the note:
  const txid = await cliNewestTxid(ctx, walletId, { showSpam: true })
  await noteNewest(ctx, 'phone')
  await cliTxNotesByNewLogins(
    ctx,
    account,
    { walletId, txid, transactions: rows },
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
    'src/components/scenes/WalletDetailsScene.tsx',
    'src/hooks/useTransactionList.ts',
    'e2e/rigs/database.ts',
    'e2e/rigs/edgeCli.ts',
    'e2e/rigs/txDetails.ts'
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
