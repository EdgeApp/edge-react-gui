import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  cliNewestTxid,
  cliRequirePlugins,
  cliSaveTxMetadata,
  cliTxNotesByNewLogins,
  cliWaitForTransactions,
  cliWalletSync,
  PHONE_SYNC_MS
} from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { signInOnNewPhone } from '../../../rigs/newPhone'
import {
  editTxNotes,
  openTxRow,
  openWalletTransactions,
  quotedShown,
  readTxDetails,
  txRowId,
  waitForTxRow
} from '../../../rigs/txDetails'
import { namedRow, waitForRows } from '../../../rigs/walletMenu'

/** The standing wallet's type, its plugin and the code its row shows. */
const STANDING_TYPE = 'wallet:bitcoin'
const STANDING_PLUGIN = 'bitcoin'
const STANDING_CODE = 'BTC'

/** What the peer writes on the newest transaction, which it then finds by its id. */
const PEER_PAYEE = 'E2E Peer Payee'
const PEER_CATEGORY = 'Expense:E2E Peer'
const PEER_NOTE = 'Peer note'
/** What the phone writes over the peer's notes. */
const PHONE_NOTE = 'Phone note'

/**
 * How long a phone has to list the standing wallet's first transaction after
 * it opens the wallet: its engine syncs the history from the chain's own
 * servers, as the peer's did. Twice the sign-in's sync wait, 240 s: in the
 * first passing runs the history listed its first row within 21 s of the
 * sign-in on an iPhone and 9 s on a Pixel, and the margin is for the chain's
 * servers, which this stack does not run.
 */
const PHONE_HISTORY_MS = 2 * PHONE_SYNC_MS

/**
 * S21 proves that transaction metadata syncs across a new login, both ways.
 * Live updates within a session do not work: edge-core-js never reads a
 * changed transaction file again in a signed-in session
 * (EdgeApp/edge-core-js#759), so each side signs in
 * again before it looks for the other's edit. Nor does a login that has
 * synced before: edge-core-js reads its wallets from local storage and pulls
 * each wallet's store in the background, so an edit that lands after the
 * wallet loaded stays unseen. So the phone signs in on an emptied app, where
 * core must download the store before it loads the wallet, and the peer
 * syncs the wallet after each of its own logins.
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
    'src/cli/engine/routes/wallets.ts',
    'e2e/runner/standingKeys.ts',
    'e2e/rigs/edgeCli.ts',
    'e2e/rigs/newPhone.ts',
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
  // No key is shown, but the history of a real wallet is, and this is what keeps
  // Mason from saving a picture and the texts of the screen when a step fails:
  showsKeys: true,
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
      // The edit is on the sync server once this returns:
      await cliWalletSync(ctx, walletId)
      // A new login on the phone, since a signed-in session never shows the
      // peer's edit (EdgeApp/edge-core-js#759), and on an emptied app, since
      // a login that has synced before loads the wallet from its own storage
      // before it pulls the edit. `launchCleared` only relaunches the app
      // the runner cleared, which now keeps the saved user, so this clears
      // the app's data on both platforms, saves the stack in it again and
      // signs in online. The list then syncs the history again:
      await signInOnNewPhone(ctx, account, 'phone')
      await openAssets(ctx, 'phone')
      await waitForRows(ctx, { listed: [wallet] }, 'phone', {
        waitMs: PHONE_SYNC_MS
      })
      await openWalletTransactions(ctx, wallet, 'phone')
      await waitForTxRow(
        ctx,
        PEER_PAYEE,
        'phone',
        PHONE_HISTORY_MS + PHONE_SYNC_MS
      )
      await ctx.checkpoint('peer-edit', {
        on: 'phone',
        expect: [{ id: txRowId(PEER_PAYEE) }, { text: PEER_CATEGORY }]
      })

      await openTxRow(ctx, PEER_PAYEE, 'phone')
      // `near` quotes only what the scenario wrote, never the wallet's
      // own notes or its Transaction ID:
      const shown = await readTxDetails(ctx, 'phone', {
        want: { category: PEER_CATEGORY, notes: PEER_NOTE },
        quotable: [PHONE_NOTE]
      })
      if (shown.category !== PEER_CATEGORY || shown.notes !== PEER_NOTE) {
        throw new CheckpointFailure(
          `The transaction details show the category ${quotedShown(
            shown.category,
            [PEER_CATEGORY]
          )} and the notes ${quotedShown(shown.notes, [
            PEER_NOTE,
            PHONE_NOTE
          ])}, not the peer's "${PEER_CATEGORY}" and "${PEER_NOTE}"${
            shown.near == null ? '' : `; near the tiles it saw ${shown.near}`
          }`
        )
      }
      // On a tall phone the scene can show the Transaction ID and address
      // tiles without a drag, so no screenshot here, as at `phone-edit`
      // below:
      await ctx.checkpoint('details', {
        on: 'phone',
        screenshot: false,
        expect: [{ text: PEER_NOTE }, { text: PEER_CATEGORY }]
      })

      await editTxNotes(ctx, PHONE_NOTE, 'phone', {
        quotable: [PEER_NOTE, PEER_CATEGORY]
      })
      // The phone pushes its note on its next wallet sync, 30 to 60 s on, and
      // the peer's signed-in session never reads it
      // (EdgeApp/edge-core-js#759): so the peer reads it by new logins, each
      // of which lets a change in, until one has it:
      await cliTxNotesByNewLogins(
        ctx,
        account,
        { walletId, txid, transactions: standing.transactions },
        PHONE_NOTE,
        { quotable: [PEER_NOTE] }
      )
      // The scene is dragged to the Notes tile, which frames the real
      // Transaction ID and receive address below it: no screenshot, the
      // layers from the hierarchy only:
      await ctx.checkpoint('phone-edit', {
        on: 'phone',
        screenshot: false,
        expect: [{ text: PHONE_NOTE }, { text: PEER_NOTE, absent: true }]
      })
    }
  }
})
