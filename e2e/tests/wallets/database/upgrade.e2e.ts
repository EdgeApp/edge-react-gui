import type { EdgeE2eContext } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import {
  leaveHistory,
  noteNewest,
  openHistory,
  readBalance,
  relaunchAndSignIn,
  RELAUNCHED_MS,
  requireBalance,
  requireNote,
  signInShowingAll,
  STANDING_BITCOIN,
  STANDING_ZKSYNC,
  type StandingChain,
  standingHistory,
  visitDatabaseLink,
  waitForRowCount
} from '../../../rigs/database'

/**
 * An upgrade from a build whose wallets kept their transactions in files. The
 * new build's first login imports them into the account's database, by code of
 * each currency library's own, so each has its scenario. The rows and the
 * balance are a real wallet's: they are counted and compared, never quoted.
 */
async function keepsHistoryOf(
  ctx: EdgeE2eContext,
  chain: StandingChain
): Promise<void> {
  const { account, wallet, rows } = await standingHistory(ctx, chain)

  await signInShowingAll(ctx, account, wallet, 'phone')
  await openHistory(ctx, wallet, 'phone')
  await waitForRowCount(ctx, rows, 'phone')
  await noteNewest(ctx, 'phone')
  await leaveHistory(ctx, 'phone')
  const balance = await readBalance(ctx, wallet, chain, 'phone')
  await ctx.checkpoint('old-build', { on: 'phone', screenshot: false })

  const { buildNumber } = await ctx.installOver('upgrade', 'phone')
  ctx.log(`now on build ${buildNumber ?? 'without a number'}`)

  await relaunchAndSignIn(ctx, account, wallet, 'phone')
  // The short waits find a slow start, and no more: the engine syncs from the
  // login on, so a build that imported nothing can have fetched it all again.
  // Only the currency libraries' own tests prove the import:
  await openHistory(ctx, wallet, 'phone', { limitMs: RELAUNCHED_MS })
  await waitForRowCount(ctx, rows, 'phone', { limitMs: RELAUNCHED_MS })
  await requireNote(ctx, 'after the upgrade', 'phone')
  await leaveHistory(ctx, 'phone')
  await requireBalance(ctx, wallet, chain, balance, 'phone')
  await ctx.checkpoint('upgraded', { on: 'phone', screenshot: false })

  // The new build keeps them in one sound database:
  await visitDatabaseLink(ctx, account, 'check', 0, 'phone')
}

/**
 * By default both builds are the run's own, which only proves the steps. A
 * real upgrade names an old build without the database, made before the new
 * one: `--build app=<old commit> --build upgrade=<new commit>`.
 */
export default defineHarness({
  id: 'wallets/database/upgrade',
  title:
    "An upgrade to the database keeps a wallet's history, note and balance",
  kind: 'e2e',
  covers: [
    'src/actions/E2eDatabaseActions.ts',
    'src/components/scenes/TransactionListScene.tsx',
    'src/components/scenes/WalletDetailsScene.tsx',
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
  builds: { app: 'run', upgrade: 'run' },
  apps: ['edge-ios', 'edge-android'],
  minutes: 14,
  scenarios: {
    async bitcoin(ctx) {
      await keepsHistoryOf(ctx, STANDING_BITCOIN)
    },
    async zksync(ctx) {
      await keepsHistoryOf(ctx, STANDING_ZKSYNC)
    }
  }
})
