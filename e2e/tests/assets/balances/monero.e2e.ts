import { defineHarness } from '../../../core/e2eSpec'
import { HarnessError } from '../../../core/result'
import { balanceText, SYNC_CARD_TITLE } from '../../../rigs/balances'
import {
  createSelected,
  openCreateList,
  selectAssets
} from '../../../rigs/createWallet'
import { PHONE_SYNC_MS } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { namedRow, openWallet } from '../../../rigs/walletMenu'
import { WALLET_TYPES } from '../../../rigs/walletTypes'

/** The code of Monero's row on the wallet list, and its denomination's name. */
const CODE = 'XMR'

/** As `wallets/manage/lifecycle` gives one new wallet: twice its 8.6 s, rounded up. */
const CREATE_WAIT_MS = 30000

/**
 * How long the new wallet's scene may keep its sync card. A wallet made now
 * has no history to read, but its engine still has to reach Monero's own
 * servers, which this stack does not run. Not measured: this spec has not
 * run.
 */
const SYNC_WAIT_MS = PHONE_SYNC_MS

/**
 * Case: C209290.
 *
 * Ported from maestro/10-assets/C209290-xmr-01.yaml (C209290, "XMR Asset
 * balances load and show correctly"). That flow signed in to a funded tester
 * account and read `0.0112 XMR` on its Monero wallet's own scene.
 *
 * Not ported: the funded balance. Nothing here can put a funded Monero
 * wallet on a phone:
 *   - a stack serves no chain data, and a world's wallets are empty, with
 *     their keys in this public repository;
 *   - a secret world takes only the chains whose spends the runner can read
 *     (`SPEND_READERS` in e2e/runner/spendReaders.ts), and Monero is not one;
 *   - a standing key is imported by the scenario's CLI, which never loads
 *     the Monero plugin (`CLI_DISABLED_PLUGINS`), so the CLI can neither
 *     import such a wallet nor say what it holds.
 * So this makes a Monero wallet in a fresh account and reads the balance its
 * own scene shows, which is zero. It proves that a build with the Monero
 * plugin on makes the wallet, opens it and draws its balance, and nothing
 * about a balance read from the chain: the scene shows `0 XMR` before the
 * engine has synced too.
 */
export default defineHarness({
  id: 'assets/balances/monero',
  title:
    "A new Monero wallet's own scene shows its zero balance (no funded wallet yet)",
  kind: 'e2e',
  covers: [
    'src/components/themed/TransactionListTop.tsx',
    'src/components/scenes/TransactionListScene.tsx',
    'src/components/scenes/WalletListScene.tsx',
    'src/components/scenes/CreateWalletSelectCryptoScene.tsx',
    'src/actions/CreateWalletActions.tsx',
    'src/util/corePluginsTable.ts',
    'e2e/rigs/balances.ts',
    'e2e/rigs/createWallet.ts',
    'e2e/rigs/walletMenu.ts',
    'e2e/rigs/walletTypes.ts'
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
  minutes: 6,
  scenarios: {
    async newWallet(ctx) {
      const types = WALLET_TYPES.monero
      const [row] = Array.isArray(types) ? types : []
      if (row == null) {
        throw new HarnessError('The create list has no row for Monero')
      }
      const wallet = { name: row.name, code: CODE }

      // The account starts with no wallet. The CLI only makes it: it never
      // loads the Monero plugin, so it says nothing of the wallet below.
      const account = await ctx.freshAccount()
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')

      // Only the build's own configuration turns the Monero plugin on, so a
      // create list without its row is the build's, which `fromBuild` says:
      await openCreateList(ctx, 'phone')
      await selectAssets(
        ctx,
        [{ search: row.search, rows: [row.key], fromBuild: [row.key] }],
        'phone'
      )
      await createSelected(
        ctx,
        { names: [wallet.name], waitMs: CREATE_WAIT_MS },
        'phone'
      )
      await ctx.checkpoint('wallet-created', {
        on: 'phone',
        expect: [namedRow(wallet.name, wallet.code)]
      })

      // Its own scene, as the old flow opened it by a tap on its row. The
      // sync card goes a second after the sync is done, when the scene draws
      // one at all:
      await openWallet(ctx, wallet, 'phone')
      await ctx.checkpoint('zero-balance', {
        on: 'phone',
        expect: [
          balanceText('0', CODE),
          { text: SYNC_CARD_TITLE, absent: true, timeout: SYNC_WAIT_MS }
        ]
      })
    }
  }
})
