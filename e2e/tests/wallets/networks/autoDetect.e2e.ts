import { defineHarness } from '../../../core/e2eSpec'
import { cliRequirePlugins, PHONE_SYNC_MS } from '../../../rigs/edgeCli'
import { makeLap } from '../../../rigs/lap'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import type { NamedWallet } from '../../../rigs/walletList'
import { waitForRows } from '../../../rigs/walletMenu'

/**
 * The networks whose detected token C000036 looked for, each with the code of
 * that token's row: ATOM on TX (Coreum), JOE on Avalanche, PYTH on Solana, OP
 * on Optimism, USDC on Sui, SUN on Tron, and Ripple USD on the XRP Ledger.
 */
const NETWORKS: Array<{ pluginId: string; token: string }> = [
  { pluginId: 'coreum', token: 'ATOM' },
  { pluginId: 'avalanche', token: 'JOE' },
  { pluginId: 'solana', token: 'PYTH' },
  { pluginId: 'optimism', token: 'OP' },
  { pluginId: 'sui', token: 'USDC' },
  { pluginId: 'tron', token: 'SUN' },
  { pluginId: 'ripple', token: 'RLUSD' }
]

/**
 * How long the phone's engines have to find every token once the wallet list
 * is up. Not measured: twice the sign-in's sync wait, where the old flow gave
 * two waits of 30 s and then each token 90 s. The chains' own servers answer,
 * which this stack does not run.
 */
const DETECT_WAIT_MS = 2 * PHONE_SYNC_MS

/**
 * Case: C000036.
 *
 * Ported from maestro/07-wallets/C000036-autodetect-all-networks.yaml
 * ("Autodetect all networks"). That flow signed up in the app, imported the
 * suite's funded tester seed into nine networks through the import scene,
 * checked that no error showed, and scrolled the wallet list for a token of
 * seven of them, which the app had detected and enabled by itself.
 *
 * A seed made for a run holds no token, and no world here has such wallets, so
 * each network's wallet is a standing one: a tester wallet's stored key, which
 * the scenario's CLI imports before the phone signs in. A network with no
 * stored key ends the run as `blocked`. The import scene itself is
 * `wallets/import/seed`'s to prove. Nothing is sent from a standing wallet.
 *
 * Every standing wallet has one name, so a token's row is told by its code.
 * Osmosis and Thorchain, which the flow imported and whose tokens it had
 * already dropped (ION, TCY), are left out.
 */
export default defineHarness({
  id: 'wallets/networks/autoDetect',
  title:
    'The tokens that funded wallets hold on seven networks are detected and listed',
  kind: 'e2e',
  covers: [
    'src/components/services/AccountCallbackManager.tsx',
    'src/reducers/CoreReducer.ts',
    'src/components/scenes/WalletListScene.tsx',
    'src/components/themed/WalletListCurrencyRow.tsx',
    'src/util/corePluginsTable.ts',
    'e2e/runner/standingKeys.ts',
    'e2e/rigs/edgeCli.ts',
    'e2e/rigs/lap.ts',
    'e2e/rigs/readHierarchy.ts',
    'e2e/rigs/readUntil.ts',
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
  apps: ['edge-ios', 'edge-android'],
  minutes: 15,
  scenarios: {
    async detectedTokens(ctx) {
      const lap = makeLap(ctx)

      const account = await ctx.freshAccount()
      await cliRequirePlugins(
        ctx,
        NETWORKS.map(({ pluginId }) => pluginId)
      )
      // One after the other: they share the CLI's one session.
      const tokens: NamedWallet[] = []
      for (const { pluginId, token } of NETWORKS) {
        const { name } = await ctx.standingKeys(`wallet:${pluginId}`)
        tokens.push({ name, code: token })
      }
      lap('account and standing wallets')

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      // Its invariants are the old flow's look for an error after the import:
      await ctx.checkpoint('signed-in', { on: 'phone' })
      lap('sign-in')

      await waitForRows(ctx, { listed: tokens }, 'phone', {
        waitMs: DETECT_WAIT_MS
      })
      // No row is expected by name: an Android phone lists only the rows on
      // its screen, and the look above leaves the list at its header.
      await ctx.checkpoint('tokens-listed', { on: 'phone' })
      lap('tokens')
    }
  }
})
