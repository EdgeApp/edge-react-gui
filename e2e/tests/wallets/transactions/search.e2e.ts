import { defineHarness } from '../../../core/e2eSpec'
import {
  cliNewestTxid,
  cliRequirePlugins,
  cliSaveTxMetadata,
  cliWaitForTransactions,
  cliWalletSync,
  PHONE_SYNC_MS
} from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openWalletList } from '../../../rigs/navigation'
import { openWalletTransactions, waitForTxRow } from '../../../rigs/txDetails'
import {
  ALL_SEARCH,
  openWholeList,
  searchTransactions,
  waitForFound,
  waitForWholeList,
  WALLET_SEARCH
} from '../../../rigs/txSearch'
import { closeSearch, waitForRows } from '../../../rigs/walletMenu'

/** The standing wallet's type, its plugin and the code its row shows. */
const STANDING_TYPE = 'wallet:bitcoin'
const STANDING_PLUGIN = 'bitcoin'
const STANDING_CODE = 'BTC'

/**
 * What the peer writes on the newest transaction. Each field has a word that no
 * real transaction holds, so a search for it can find this one alone.
 */
const PAYEE = 'Quokka Supplies'
const METADATA = {
  name: PAYEE,
  category: 'Expense:Wombat',
  notes: 'Numbat invoice'
}
const BY_PAYEE = 'quokka'
const BY_NOTE = 'numbat'
const BY_CATEGORY = 'wombat'
const BY_NOTHING = 'zyzzyva'

/**
 * How long the phone has to list the wallet's first transaction, which its
 * engine syncs from the chain's own servers: as in
 * `sync/crossDevice/standingKeys`.
 */
const PHONE_HISTORY_MS = 2 * PHONE_SYNC_MS

/**
 * Searching a wallet's transactions, on a wallet that already holds some
 * (README, Standing keys). It is only read: the one thing written is metadata
 * in an account nobody else has. No checkpoint takes a screenshot, no failure
 * quotes a row, and Mason saves nothing of a step that fails.
 */
export default defineHarness({
  id: 'wallets/transactions/search',
  title:
    "A wallet's transactions are found by payee, note and category, and a search is kept on the whole list",
  kind: 'e2e',
  covers: [
    'src/components/scenes/TransactionListScene.tsx',
    'src/components/scenes/WalletDetailsScene.tsx',
    'src/components/themed/SearchFooter.tsx',
    'src/components/themed/SimpleTextInput.tsx',
    'src/components/themed/TransactionListRow.tsx',
    'src/hooks/useTransactionList.ts',
    'e2e/rigs/navigation.ts',
    'e2e/rigs/txDetails.ts',
    'e2e/rigs/txSearch.ts',
    'e2e/rigs/walletMenu.ts'
  ],
  surfaces: {
    'ios-app': {
      devices: [
        { role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: { class: 'android-phone' }, simulator: 'never' }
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
  minutes: 8,
  scenarios: {
    async standingBitcoin(ctx) {
      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, [STANDING_PLUGIN])
      const standing = await ctx.standingKeys(STANDING_TYPE)
      const { walletId } = standing
      const wallet = { name: standing.name, code: STANDING_CODE }
      await cliWaitForTransactions(ctx, walletId, standing.transactions)
      const txid = await cliNewestTxid(ctx, walletId)
      await cliSaveTxMetadata(ctx, walletId, txid, METADATA)
      // On the sync server before the phone's first login, which reads it:
      await cliWalletSync(ctx, walletId)

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openWalletList(ctx, 'phone')
      await waitForRows(ctx, { listed: [wallet] }, 'phone', {
        waitMs: PHONE_SYNC_MS
      })
      await openWalletTransactions(ctx, wallet, 'phone')
      await waitForTxRow(ctx, PAYEE, 'phone', PHONE_HISTORY_MS)

      const newest = { field: WALLET_SEARCH, payee: PAYEE }
      await searchTransactions(ctx, BY_PAYEE, newest, 'phone')
      await ctx.checkpoint('found-by-payee', { on: 'phone', screenshot: false })
      await searchTransactions(ctx, BY_NOTE, newest, 'phone')
      await searchTransactions(ctx, BY_CATEGORY, newest, 'phone')

      await openWholeList(ctx, 'phone')
      const all = { field: ALL_SEARCH, payee: PAYEE }
      await waitForFound(ctx, BY_CATEGORY, all, 'phone')
      await ctx.checkpoint('search-kept', { on: 'phone', screenshot: false })
      await searchTransactions(ctx, BY_NOTHING, { field: ALL_SEARCH }, 'phone')
      await closeSearch(ctx, ALL_SEARCH, 'phone')
      await waitForWholeList(ctx, 'phone')
      await ctx.checkpoint('whole-list', { on: 'phone', screenshot: false })
    }
  }
})
