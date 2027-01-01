import type { EdgeE2eContext } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import {
  noteNewest,
  openHistory,
  requireNote,
  rowOf,
  signInByPin,
  signInShowingAll,
  STANDING_BITCOIN,
  visitDatabaseLink,
  waitForRowCount
} from '../../../rigs/database'
import {
  cliRequirePlugins,
  cliWaitForTransactions
} from '../../../rigs/edgeCli'

/**
 * A login over an account database that was really damaged on the phone. The
 * history then comes from the chain again, and the note from the account's
 * synced files.
 */
async function recoversFrom(
  ctx: EdgeE2eContext,
  damage: 'header' | 'pages'
): Promise<void> {
  const chain = STANDING_BITCOIN
  const account = await ctx.freshAccount()
  await cliRequirePlugins(ctx, [chain.pluginId])
  const standing = await ctx.standingKeys(chain.walletType)
  const wallet = rowOf(standing, chain)
  const rows = await cliWaitForTransactions(
    ctx,
    standing.walletId,
    standing.transactions
  )

  await signInShowingAll(ctx, account, wallet, 'phone')
  await openHistory(ctx, wallet, 'phone')
  await waitForRowCount(ctx, rows, 'phone')
  await noteNewest(ctx, 'phone')
  await ctx.checkpoint('synced', { on: 'phone', screenshot: false })

  await visitDatabaseLink(ctx, account, damage, 1, 'phone', {
    checkpoint: 'damaged-notice'
  })
  await signInByPin(ctx, account, wallet, 'phone')
  await openHistory(ctx, wallet, 'phone')
  await waitForRowCount(ctx, rows, 'phone')
  await requireNote(ctx, 'after a login over the damaged file', 'phone')
  // The checkpoint also fails on an error banner or modal:
  await ctx.checkpoint('recovered', { on: 'phone', screenshot: false })

  // The damaged file is gone, and a sound one is in its place:
  await visitDatabaseLink(ctx, account, 'check', 0, 'phone', {
    checkpoint: 'replaced-notice',
    video: 'database-notice'
  })
}

export default defineHarness({
  id: 'wallets/database/damaged',
  title: 'A login over a damaged database brings the history and notes back',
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
  apps: ['edge-ios', 'edge-android'],
  minutes: 12,
  scenarios: {
    async header(ctx) {
      await recoversFrom(ctx, 'header')
    },
    async pages(ctx) {
      await recoversFrom(ctx, 'pages')
    }
  }
})
