import type { EdgeE2eContext } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import {
  leaveHistory,
  noteNewest,
  openHistory,
  relaunchAndSignIn,
  RELAUNCHED_MS,
  requireNote,
  resyncWallet,
  searchForNote,
  signInShowingAll,
  STANDING_BITCOIN,
  STANDING_ZKSYNC,
  type StandingChain,
  standingHistory,
  visitDatabaseLink,
  waitForRowCount
} from '../../../rigs/database'

/**
 * A wallet's history as the account's database keeps it: across a relaunch,
 * under a search, and after a resync. The rows are a real wallet's, so every
 * checkpoint goes without a screenshot, and they are only ever counted.
 */
async function historyOf(
  ctx: EdgeE2eContext,
  chain: StandingChain
): Promise<void> {
  const { account, wallet, rows } = await standingHistory(ctx, chain)

  await signInShowingAll(ctx, account, wallet, 'phone')
  await openHistory(ctx, wallet, 'phone')
  await waitForRowCount(ctx, rows, 'phone')
  await noteNewest(ctx, 'phone')
  await ctx.checkpoint('synced', { on: 'phone', screenshot: false })

  // A new run of the app has them from its own storage. The short waits find a
  // slow start; that nothing came from the network, only the currency
  // libraries' own tests can tell, since they hold their servers back:
  await relaunchAndSignIn(ctx, account, wallet, 'phone')
  await openHistory(ctx, wallet, 'phone', { limitMs: RELAUNCHED_MS })
  await waitForRowCount(ctx, rows, 'phone', { limitMs: RELAUNCHED_MS })
  await requireNote(ctx, 'after a relaunch', 'phone')
  await ctx.checkpoint('relaunched', { on: 'phone', screenshot: false })

  await searchForNote(ctx, rows, 'phone')
  await ctx.checkpoint('searched', { on: 'phone', screenshot: false })

  // The list empties and fills again faster than a phone's screen is read, so
  // this checks what a resync leaves, and the libraries' tests that it clears:
  await leaveHistory(ctx, 'phone')
  await resyncWallet(ctx, wallet, 'phone')
  await openHistory(ctx, wallet, 'phone')
  await waitForRowCount(ctx, rows, 'phone')
  await requireNote(ctx, 'after a resync', 'phone')
  await ctx.checkpoint('resynced', { on: 'phone', screenshot: false })

  // The account has one database, which nothing has damaged:
  await visitDatabaseLink(ctx, account, 'check', 0, 'phone')
}

export default defineHarness({
  id: 'wallets/database/history',
  title:
    "A wallet's history and notes survive a relaunch, a search and a resync",
  kind: 'e2e',
  covers: [
    'src/actions/E2eDatabaseActions.ts',
    'src/actions/ResyncWalletModalActions.tsx',
    'src/components/scenes/TransactionListScene.tsx',
    'src/components/scenes/WalletDetailsScene.tsx',
    'src/components/themed/SearchFooter.tsx',
    'src/hooks/useTransactionList.ts',
    'e2e/rigs/database.ts',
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
  minutes: 12,
  scenarios: {
    async bitcoin(ctx) {
      await historyOf(ctx, STANDING_BITCOIN)
    },
    async zksync(ctx) {
      await historyOf(ctx, STANDING_ZKSYNC)
    }
  }
})
