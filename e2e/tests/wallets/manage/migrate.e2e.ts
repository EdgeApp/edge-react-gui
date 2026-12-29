import { isCommandFailure } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  importSelected,
  NEXT_BUTTON,
  openCreateList,
  selectAssets
} from '../../../rigs/createWallet'
import {
  cliRequirePlugins,
  cliWaitForTransactions,
  PHONE_SYNC_MS
} from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import { openSettingsRow } from '../../../rigs/settings'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'
import { openWalletTransactions, waitForTxRow } from '../../../rigs/txDetails'
import { buttonNamed, namedRow } from '../../../rigs/walletMenu'

/** The standing wallet's type, its plugin and the code its row shows. */
const STANDING_TYPE = 'wallet:bitcoin'
const STANDING_PLUGIN = 'bitcoin'
const STANDING_CODE = 'BTC'

/** The row of the create list a seed is imported into, and the wallet it makes. */
const IMPORT_ASSET = {
  search: 'Dogecoin',
  rows: ['create-wallet:dogecoin-dogecoin']
}
const IMPORTED_NAME = 'My Doge'

/** Settings' row, and the titles of the two scenes it leads to. */
const MIGRATE_ROW = 'Migrate Wallets'
const SELECT_TITLE = 'Choose Assets to Migrate'
const CONFIRM_TITLE = 'Confirm Migration'
/** The start of the confirm scene's own paragraph. */
const INSTRUCTIONS =
  'Migrating assets to a new wallet incurs a network fee for each'
/** The slider's label, enabled or not. It is never slid. */
const SLIDER = 'Slide to Confirm'
/** The import's completion scene's second button. */
const MIGRATE = 'Migrate'

/** A row's fee once the app could build the transfer: Bitcoin's symbol and an amount. */
const BITCOIN_FEE = '.*₿.*'
/** What a row shows instead when its wallet has nothing to move. */
const NO_FUNDS = 'Insufficient funds'

/**
 * How long a phone has to list the standing wallet's first transaction, as in
 * sync/crossDevice/standingKeys: twice the sign-in's sync wait.
 */
const PHONE_HISTORY_MS = 2 * PHONE_SYNC_MS
/**
 * How long the select scene may take to open. Settings' row does nothing
 * until a wallet shows a balance, which the history's wait has covered.
 */
const SELECT_WAIT_MS = 30000
/**
 * How long a row may take to show its fee, or that it has none. The scene
 * waits for the wallet to sync, then 5 s more, then builds the transfer. The
 * old flow gave a synced wallet 15 s and a new one 45 s; a wallet imported a
 * moment ago syncs from the chain's own servers, so it gets the sign-in's
 * sync wait.
 */
const FEE_WAIT_MS = 60000
const NEW_WALLET_FEE_WAIT_MS = PHONE_SYNC_MS

/** Twice the 12.8 s the slower phone took to import 12 wallets, rounded up. */
const IMPORT_WAIT_MS = 30000

// Ported from maestro/07-wallets/C000029a-migrate-wallets.yaml (C000029,
// "Migrate wallets"): the migrate flow is reached from Settings and from an
// import's completion scene, and neither is confirmed. That flow signed in to
// a funded tester account, chose its "My Doge", and imported a funded seed
// into Solana. Here:
//
// - `fromSettings` needs a balance, since Settings' row is off and the select
//   scene empty without one, so it takes the standing Bitcoin wallet. It
//   stops at the confirm scene, as the old flow did, and never touches the
//   slider: nothing is sent.
// - `fromImport` imports a seed nobody has used, so there is nothing to move:
//   the confirm scene must say so, and its slider stays off. The old flow's
//   wait for a fee with Solana's symbol needs funds, and is not ported.
//
// The old flow was tagged for Android only, with a note that Maestro could
// not find the select scene's Next on an iPhone. Both surfaces are declared;
// `tapFirm` falls back to the button's place in the hierarchy.
//
// Its optional look for the "Syncing..." toast is not ported: the toast goes
// by itself, and the old flow passed without it.
export default defineHarness({
  id: 'wallets/manage/migrate',
  title:
    'Migrate Wallets opens from Settings and from an import, shows what a migration costs, and moves nothing unconfirmed (C000029)',
  kind: 'e2e',
  covers: [
    'src/components/scenes/MigrateWalletSelectCryptoScene.tsx',
    'src/components/scenes/MigrateWalletCalculateFeeScene.tsx',
    'src/components/scenes/CreateWalletCompletionScene.tsx',
    'src/components/scenes/CreateWalletImportScene.tsx',
    'src/components/scenes/SettingsScene.tsx',
    'src/components/themed/CreateWalletSelectCryptoRow.tsx',
    'src/components/themed/SafeSlider.tsx',
    'src/util/getMigrateWalletItemList.ts',
    'e2e/runner/oneRun.ts',
    'e2e/runner/standingKeys.ts',
    'e2e/rigs/createWallet.ts',
    'e2e/rigs/settings.ts',
    'e2e/rigs/txDetails.ts',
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
  apps: ['edge-ios', 'edge-android'],
  minutes: { fromSettings: 9, fromImport: 9 },
  scenarios: {
    async fromSettings(ctx) {
      const device = ctx.device('phone')

      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, [STANDING_PLUGIN])
      const standing = await ctx.standingKeys(STANDING_TYPE)
      const wallet = { name: standing.name, code: STANDING_CODE }
      await cliWaitForTransactions(
        ctx,
        standing.walletId,
        standing.transactions
      )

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

      // Settings' row is off until a wallet shows a balance, so the phone's
      // own engine syncs the wallet first, which its history shows:
      await openWalletTransactions(ctx, wallet, 'phone')
      await waitForTxRow(ctx, undefined, 'phone', PHONE_HISTORY_MS)
      await goBack(ctx, 'phone')

      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone')
      await openSettingsRow(device, MIGRATE_ROW)
      try {
        await device.assertVisible({
          text: SELECT_TITLE,
          timeout: SELECT_WAIT_MS
        })
      } catch (error: unknown) {
        if (!isCommandFailure(error)) throw error
        throw new CheckpointFailure(
          `A tap on "${MIGRATE_ROW}" opened no "${SELECT_TITLE}" within ${
            SELECT_WAIT_MS / 1000
          } s. The row is off while no wallet shows a balance, so either the standing ${STANDING_TYPE} wallet is empty, which this scenario cannot run on, or the app left the row off`
        )
      }
      await ctx.checkpoint('assets-to-migrate', {
        on: 'phone',
        expect: [{ text: SELECT_TITLE }, { text: wallet.name }]
      })

      // Next shows once a row is chosen:
      await tapFirm(device, { text: wallet.name })
      await tapFirm(device, NEXT_BUTTON)
      await ctx.checkpoint('confirm-migration', {
        on: 'phone',
        expect: [
          { text: CONFIRM_TITLE },
          { text: wallet.name },
          { text: INSTRUCTIONS },
          { text: SLIDER }
        ]
      })
      // The fee shows once the app could build the transfer, which is when
      // the slider comes on. The slider is never touched:
      await ctx.checkpoint('fee-shown', {
        on: 'phone',
        expect: [{ text: BITCOIN_FEE, timeout: FEE_WAIT_MS }, { text: SLIDER }]
      })

      await goBack(ctx, 'phone')
      await ctx.checkpoint('left-unconfirmed', {
        on: 'phone',
        expect: [{ text: SELECT_TITLE }, { text: CONFIRM_TITLE, absent: true }]
      })
    },

    async fromImport(ctx) {
      const device = ctx.device('phone')

      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, ['bitcoin'])
      const seed = await ctx.oneRunSeed('wallet:bitcoin')

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')

      // No checkpoint is taken while the seed is on the screen:
      await openCreateList(ctx, 'phone')
      await selectAssets(ctx, [IMPORT_ASSET], 'phone')
      await importSelected(
        ctx,
        { names: [IMPORTED_NAME], importText: seed, waitMs: IMPORT_WAIT_MS },
        'phone'
      )
      await ctx.checkpoint('import-complete', {
        on: 'phone',
        expect: [
          { text: MIGRATE },
          NEXT_BUTTON,
          { text: 'Import Key Failed', absent: true }
        ]
      })

      await tapFirm(device, buttonNamed(ctx, MIGRATE, 'phone'))
      await ctx.checkpoint('confirm-migration', {
        on: 'phone',
        expect: [
          { text: CONFIRM_TITLE },
          { text: IMPORTED_NAME },
          { text: INSTRUCTIONS },
          { text: SLIDER }
        ]
      })
      // The wallet holds nothing, so there is no fee to show and nothing the
      // slider could send. It is never touched all the same:
      await ctx.checkpoint('nothing-to-migrate', {
        on: 'phone',
        expect: [
          { text: NO_FUNDS, timeout: NEW_WALLET_FEE_WAIT_MS },
          { text: SLIDER }
        ]
      })
    }
  }
})
