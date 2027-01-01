import { defineHarness } from '../../../core/e2eSpec'
import {
  cliNewestTxid,
  cliRequirePlugins,
  cliSaveTxMetadata,
  cliWaitForTransactions,
  cliWalletSync,
  PHONE_SYNC_MS
} from '../../../rigs/edgeCli'
import { expectOffer, OFFERS_ALL, typeInField } from '../../../rigs/keyboard'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import {
  editTxNotes,
  openTxRow,
  openWalletTransactions,
  waitForTxRow
} from '../../../rigs/txDetails'
import { waitForRows } from '../../../rigs/walletMenu'

/** What the peer names the newest transaction, so that the phone finds it. */
const PAYEE = 'E2E Notes Payee'
/**
 * The notes it starts with. Clearing an empty field takes its focus, so there
 * has to be something to clear.
 */
const OLD_NOTES = 'Peer note'
const NOTES = 'Lunch with Sam'
const NOTES_FIELD = 'textInputModal'

/**
 * The wallet is a standing one, whose transactions are real. So no picture is
 * saved from its list on, and no failure quotes what those scenes show.
 * Samsung Keyboard is read from a picture, which stays in memory.
 */
export default defineHarness({
  id: 'wallets/transactions/notesKeyboard',
  title:
    'An Android keyboard offers dictation and suggestions for transaction notes, which save as typed',
  kind: 'e2e',
  covers: [
    'android/app/src/main/java/co/edgesecure/app/EdgeTextInputPackage.kt',
    'android/app/src/main/java/co/edgesecure/app/KeyboardPrivacy.kt',
    'android/app/src/main/java/co/edgesecure/app/MainApplication.kt',
    'src/components/scenes/TransactionDetailsScene.tsx',
    'src/components/modals/TextInputModal.tsx',
    'src/components/themed/FilledTextInput.tsx',
    'e2e/core/keyboards.ts',
    'e2e/rigs/keyboard.ts',
    'e2e/rigs/txDetails.ts'
  ],
  surfaces: {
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
  showsKeys: true,
  apps: ['edge-android'],
  minutes: 5,
  scenarios: {
    async notes(ctx) {
      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, ['bitcoin'])
      const standing = await ctx.standingKeys('wallet:bitcoin')
      const { walletId } = standing
      const wallet = { name: standing.name, code: 'BTC' }
      await cliWaitForTransactions(ctx, walletId, standing.transactions)
      const txid = await cliNewestTxid(ctx, walletId)
      await cliSaveTxMetadata(ctx, walletId, txid, {
        name: PAYEE,
        notes: OLD_NOTES
      })
      // On the sync server before the phone signs in, which reads it once:
      await cliWalletSync(ctx, walletId)

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await waitForRows(ctx, { listed: [wallet] }, 'phone', {
        waitMs: PHONE_SYNC_MS
      })
      await openWalletTransactions(ctx, wallet, 'phone')
      await waitForTxRow(ctx, PAYEE, 'phone', 2 * PHONE_SYNC_MS)
      await openTxRow(ctx, PAYEE, 'phone')

      await editTxNotes(ctx, NOTES, 'phone', {
        quotable: [OLD_NOTES],
        async typeNotes() {
          await typeInField(ctx, NOTES_FIELD, NOTES, {}, 'phone')
          await expectOffer(ctx, NOTES_FIELD, OFFERS_ALL, 'phone')
        }
      })
      await ctx.checkpoint('saved', {
        on: 'phone',
        screenshot: false,
        expect: [{ text: NOTES }, { text: OLD_NOTES, absent: true }]
      })
    }
  }
})
