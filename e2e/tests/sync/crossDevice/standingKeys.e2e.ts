import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  cliLogout,
  cliNewestTxid,
  cliRequirePlugins,
  cliSaveTxMetadata,
  cliSignIn,
  cliWaitForTransactions,
  cliWaitForTxNotes,
  cliWalletNames,
  PHONE_SYNC_MS
} from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { logoutAndBack } from '../../../rigs/relogin'
import {
  editTxNotes,
  openTxRow,
  openWalletTransactions,
  readTxDetails,
  txRowId,
  waitForTxRow
} from '../../../rigs/txDetails'
import { namedRow } from '../../../rigs/walletMenu'

/** The standing wallet's type, its plugin and the code its row shows. */
const STANDING_TYPE = 'wallet:bitcoin'
const STANDING_PLUGIN = 'bitcoin'
const STANDING_CODE = 'BTC'

/** What the peer writes on the newest transaction. */
const PEER_PAYEE = 'E2E Peer Payee'
const PEER_CATEGORY = 'Expense:E2E Peer'
const PEER_NOTE = 'Peer note'
/** What the phone writes over the peer's notes. */
const PHONE_NOTE = 'Phone note'

/**
 * How long a phone has to list the standing wallet's first transaction after
 * it opens the wallet: its engine syncs the history from the chain's own
 * servers, as the peer's did. Set before the first phone runs, at twice the
 * sign-in's sync wait; E3 measures it.
 */
const PHONE_HISTORY_MS = 2 * PHONE_SYNC_MS

/**
 * S21 proves that transaction metadata syncs across a new login, both ways.
 * Live updates within a session do not work: edge-core-js never reads a
 * changed transaction file again in a signed-in session
 * (EdgeApp/edge-core-js#759), so each side signs in
 * again before it looks for the other's edit.
 */
export default defineHarness({
  id: 'sync/crossDevice/standingKeys',
  title:
    "A standing wallet's transaction metadata crosses between a phone and the CLI across a new login",
  kind: 'e2e',
  covers: [
    'src/components/scenes/TransactionDetailsScene.tsx',
    'src/components/scenes/TransactionListScene.tsx',
    'src/components/themed/TransactionListRow.tsx',
    'src/components/modals/TextInputModal.tsx',
    'src/cli/engine/routes/transactions.ts',
    'src/cli/engine/routes/keys.ts',
    'e2e/runner/standingKeys.ts',
    'e2e/rigs/edgeCli.ts',
    'e2e/rigs/relogin.ts',
    'e2e/rigs/txDetails.ts',
    'e2e/rigs/pollUntil.ts'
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
    async txMetadata(ctx) {
      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, [STANDING_PLUGIN])
      const standing = await ctx.standingKeys(STANDING_TYPE)
      const { walletId } = standing
      const wallet = { name: standing.name, code: STANDING_CODE }

      // The peer has the stored history before anything is compared:
      await cliWaitForTransactions(ctx, walletId, standing.transactions)
      const txid = await cliNewestTxid(ctx, walletId)

      // The phone's first sign-in:
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await ctx.checkpoint('signed-in', {
        on: 'phone',
        expect: [
          { ...namedRow(wallet.name, wallet.code), timeout: PHONE_SYNC_MS }
        ]
      })

      await openWalletTransactions(ctx, wallet, 'phone')
      await waitForTxRow(ctx, undefined, 'phone', PHONE_HISTORY_MS)
      await ctx.checkpoint('synced', { on: 'phone' })

      await cliSaveTxMetadata(ctx, walletId, txid, {
        name: PEER_PAYEE,
        category: PEER_CATEGORY,
        notes: PEER_NOTE
      })
      // A new login on the phone, since a signed-in session never shows the
      // peer's edit (EdgeApp/edge-core-js#759):
      await logoutAndBack(ctx, account, 'phone')
      await openAssets(ctx, 'phone')
      await openWalletTransactions(ctx, wallet, 'phone')
      await waitForTxRow(ctx, PEER_PAYEE, 'phone', PHONE_SYNC_MS)
      await ctx.checkpoint('peer-edit', {
        on: 'phone',
        expect: [{ id: txRowId(PEER_PAYEE) }, { text: PEER_CATEGORY }]
      })

      await openTxRow(ctx, PEER_PAYEE, 'phone')
      const shown = await readTxDetails(ctx, 'phone', {
        want: { category: PEER_CATEGORY, notes: PEER_NOTE }
      })
      if (shown.category !== PEER_CATEGORY || shown.notes !== PEER_NOTE) {
        throw new CheckpointFailure(
          `The transaction details show the category "${
            shown.category ?? ''
          }" and the notes "${
            shown.notes ?? ''
          }", not the peer's "${PEER_CATEGORY}" and "${PEER_NOTE}"${
            shown.near == null ? '' : `; near the tiles it saw ${shown.near}`
          }`
        )
      }
      await ctx.checkpoint('details', {
        on: 'phone',
        expect: [{ text: PEER_NOTE }, { text: PEER_CATEGORY }]
      })

      await editTxNotes(ctx, PHONE_NOTE, 'phone')
      // A new login on the peer, since its signed-in session never reads the
      // phone's note (EdgeApp/edge-core-js#759). It
      // waits for the wallet to load and list its history again first:
      await cliLogout(ctx)
      await cliSignIn(ctx, account)
      await cliWalletNames(ctx)
      await cliWaitForTransactions(ctx, walletId, standing.transactions)
      await cliWaitForTxNotes(ctx, walletId, txid, PHONE_NOTE)
      await ctx.checkpoint('phone-edit', {
        on: 'phone',
        expect: [{ text: PHONE_NOTE }, { text: PEER_NOTE, absent: true }]
      })
    }
  }
})
