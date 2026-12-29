import { defineHarness } from '../../../core/e2eSpec'
import {
  importSelected,
  NEXT_BUTTON,
  openCreateList,
  selectAssets
} from '../../../rigs/createWallet'
import { cliRequirePlugins, PHONE_SYNC_MS } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { openSettingsRow } from '../../../rigs/settings'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'
import { buttonNamed } from '../../../rigs/walletMenu'

/** The row of the create list a seed is imported into, and the wallet it makes. */
const IMPORT_ASSET = {
  search: 'Dogecoin',
  rows: ['create-wallet:dogecoin-dogecoin']
}
const IMPORTED_NAME = 'My Doge'

/**
 * Settings' row, the title of the scene it opens for an account with a
 * balance, and the title of the scene after that.
 */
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

/** What a row shows when its wallet has nothing to move. */
const NO_FUNDS = 'Insufficient funds'

/**
 * How long a row may take to say that it has nothing to move. The scene
 * waits for the wallet to sync, then 5 s more, then tries to build the
 * transfer. The old flow gave a new wallet 45 s; a wallet imported a moment
 * ago syncs from the chain's own servers, so it gets the sign-in's sync wait.
 */
const NEW_WALLET_FEE_WAIT_MS = PHONE_SYNC_MS

/** Twice the 12.8 s the slower phone took to import 12 wallets, rounded up. */
const IMPORT_WAIT_MS = 30000

/**
 * Case: C000029.
 *
 * Ported from maestro/07-wallets/C000029a-migrate-wallets.yaml (C000029,
 * "Migrate wallets"): the migrate flow is reached from Settings and from an
 * import's completion scene, and neither is confirmed. That flow signed in to
 * a funded tester account, chose its "My Doge", and imported a funded seed
 * into Solana. No scenario here brings a wallet that holds money to the
 * confirm scene's "Slide to Confirm": a slide there sends, the lint cannot
 * see a send made of taps, and the only funded wallets a run can have are
 * the standing ones every run shares, from which nothing is ever sent
 * (e2e/README.md, Standing keys).
 *
 * - `offWithoutFunds` is what is left of the old flow's Settings half. In an
 *   account no wallet of which has a balance, Settings lists the row and a
 *   tap on it opens nothing: `SettingsScene` gives the row no `onPress`
 *   while `getMigrateWalletItemList` is empty.
 * - `fromImport` imports a seed nobody has used, so there is nothing to
 *   move: the confirm scene must say so, and its slider stays off. The old
 *   flow's wait for a fee with Solana's symbol needs funds, and is not
 *   ported.
 *
 * TODO(Paul): the funded path from Settings is not covered. The old flow
 * opened "Choose Assets to Migrate" from the row, chose a funded wallet,
 * tapped Next, and saw "Confirm Migration" with the wallet's name, the
 * instructions, a network fee in the coin's symbol and an enabled "Slide to
 * Confirm". Each of those needs a balance. A first port took the standing
 * Bitcoin wallet there and stopped short of the slider; it was withdrawn,
 * since one stray swipe on that scene would have sent from a wallet every
 * run shares. Covering it again needs a decision on where a funded wallet
 * that a run may bring to that slider comes from: the fund pool
 * (`funds: true`) is the suite's one source of money a run may spend.
 *
 * The old flow was tagged for Android only, with a note that Maestro could
 * not find the select scene's Next on an iPhone. Both surfaces are
 * declared; neither scenario taps that Next any more.
 *
 * Its optional look for the "Syncing..." toast is not ported: the toast
 * goes by itself, and the old flow passed without it.
 */
export default defineHarness({
  id: 'wallets/manage/migrate',
  title:
    'Migrate Wallets is off in Settings with no balance, and opens from an import with nothing to move',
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
    'e2e/rigs/createWallet.ts',
    'e2e/rigs/settings.ts',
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
  minutes: { offWithoutFunds: 5, fromImport: 9 },
  scenarios: {
    async offWithoutFunds(ctx) {
      const device = ctx.device('phone')

      // A new account: whatever wallets it has, none holds anything.
      const account = await ctx.freshAccount()

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')

      // The row is listed, and a tap on it opens nothing: the app stays on
      // Settings, with the row, and the select scene does not come.
      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone')
      await openSettingsRow(device, MIGRATE_ROW)
      await ctx.checkpoint('row-opens-nothing', {
        on: 'phone',
        expect: [
          { text: MIGRATE_ROW },
          { text: SELECT_TITLE, absent: true },
          { text: CONFIRM_TITLE, absent: true }
        ]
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
