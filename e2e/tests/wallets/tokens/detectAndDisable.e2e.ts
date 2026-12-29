import { ELEMENT_TIMEOUT_MS } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { cliRequirePlugins, PHONE_SYNC_MS } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import { openSettingsRow } from '../../../rigs/settings'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'
import {
  MANAGE_TOKENS_TEXT,
  openManageTokens,
  openTokenMenu,
  saveTokens,
  searchTokens,
  tokenRow
} from '../../../rigs/tokens'
import {
  buttonNamed,
  chooseInMenu,
  namedRow,
  waitForRows
} from '../../../rigs/walletMenu'

/** The standing wallet's type, its plugin and the code its row shows. */
const STANDING_TYPE = 'wallet:ethereum'
const STANDING_PLUGIN = 'ethereum'
const STANDING_CODE = 'ETH'

/**
 * A token the app ships with and the standing wallet's address must hold, as
 * the Maestro suite's tester seed did.
 */
const TOKEN = { code: 'SHIB', name: 'SHIBA INU' }

const DETECT = 'Detect & Enable Tokens'
const ENABLED_TOAST = 'Enabled detected tokens'
const NOTHING_TOAST = 'No balances found on disabled tokens'

/**
 * How long the token may take to be listed after the sign-in. An engine
 * finds a wallet's tokens by asking Ethereum's own public servers, which no
 * stack runs, for the balance of every token the app ships with. Twice the
 * sign-in's own sync wait; the Maestro flow gave the import 30 s.
 */
const DETECT_WAIT_MS = 2 * PHONE_SYNC_MS
/** How long the app may take to list a token it was just told to turn on. */
const ENABLE_WAIT_MS = 30000

/**
 * Case: C000034.
 *
 * Ported from maestro/07-wallets/C000034-detect-disable-tokens.yaml (C000034,
 * "Add/Edit tokens and detect tokens"). That flow made an account in the app
 * and typed a tester seed into the import scene, so the phone's own engine
 * was the first to find the address's tokens and showed the "Tokens Detected"
 * card. No fixture world's wallet holds a token, and no scenario is handed a
 * funded key to type, so the wallet here is the standing Ethereum wallet,
 * which the scenario's CLI imports. Either engine, the CLI's or the phone's,
 * may then be the first to find the token, and only the first one to do so
 * says that it did: the card, and the "Auto Detected Tokens" and "All Tokens"
 * headers its tap alone leads to, are not checked.
 */
export default defineHarness({
  id: 'wallets/tokens/detectAndDisable',
  title:
    "A token on a wallet's address is detected and listed, turned off in Add / Edit Tokens, turned on again from Asset Settings, and disabled from its own menu",
  kind: 'e2e',
  covers: [
    'src/components/scenes/ManageTokensScene.tsx',
    'src/components/scenes/AssetSettingsScene.tsx',
    'src/components/themed/ManageTokensRow.tsx',
    'src/components/modals/WalletListMenuModal.tsx',
    'src/components/services/AccountCallbackManager.tsx',
    'src/actions/WalletListMenuActions.tsx',
    'src/actions/DeleteWalletModalActions.tsx',
    'e2e/runner/standingKeys.ts',
    'e2e/rigs/tokens.ts',
    'e2e/rigs/walletMenu.ts',
    'e2e/rigs/settings.ts'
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
    async detectDisableEnable(ctx) {
      const device = ctx.device('phone')

      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, [STANDING_PLUGIN])
      const standing = await ctx.standingKeys(STANDING_TYPE)
      const ether = { name: standing.name, code: STANDING_CODE }
      const token = { name: standing.name, code: TOKEN.code }

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await ctx.checkpoint('signed-in', {
        on: 'phone',
        expect: [
          { ...namedRow(ether.name, ether.code), timeout: PHONE_SYNC_MS }
        ]
      })

      // The token was never turned on by hand: it is listed because an
      // engine found a balance of it on the wallet's address.
      await waitForRows(ctx, { listed: [ether, token] }, 'phone', {
        waitMs: DETECT_WAIT_MS
      })
      await ctx.checkpoint('token-detected', {
        on: 'phone',
        expect: [namedRow(token.name, token.code)]
      })

      // Turned off on the wallet's Add / Edit Tokens scene. A token that is
      // on already asks nothing before it goes off:
      await openManageTokens(ctx, ether, 'phone')
      await ctx.checkpoint('manage-tokens', {
        on: 'phone',
        expect: [{ text: standing.name }, { text: MANAGE_TOKENS_TEXT }]
      })
      await searchTokens(ctx, TOKEN.code, 'phone')
      await tapFirm(device, tokenRow(TOKEN.code, TOKEN.name))
      await saveTokens(ctx, 'phone')
      await waitForRows(ctx, { listed: [ether], notListed: [token] }, 'phone')
      await ctx.checkpoint('turned-off', {
        on: 'phone',
        expect: [namedRow(ether.name, ether.code)]
      })

      // Asset Settings turns every detected token on again. Its toasts stay
      // for 3 seconds, which the Maestro flow found too short to look for on
      // an Android phone, so only an iPhone is asked for them, and for the
      // second one, which says that nothing detected is left off.
      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone')
      await openSettingsRow(device, 'Asset Settings')
      await device.assertVisible({ text: DETECT, timeout: ELEMENT_TIMEOUT_MS })
      await tapFirm(device, { text: DETECT })
      if (ctx.platform('phone') === 'ios') {
        await device.assertVisible({
          text: ENABLED_TOAST,
          timeout: ELEMENT_TIMEOUT_MS
        })
        await tapFirm(device, { text: DETECT })
        await device.assertVisible({
          text: NOTHING_TOAST,
          timeout: ELEMENT_TIMEOUT_MS
        })
      }
      await goBack(ctx, 'phone')
      await goBack(ctx, 'phone')
      await waitForRows(ctx, { listed: [ether, token] }, 'phone', {
        waitMs: ENABLE_WAIT_MS
      })
      await ctx.checkpoint('turned-on-from-settings', {
        on: 'phone',
        expect: [namedRow(token.name, token.code)]
      })

      // Disabled from the token's own menu, once the app has asked about
      // this token in this wallet. The question ends with a question mark,
      // which a phone would take for a pattern:
      await openTokenMenu(ctx, token, 'phone')
      await chooseInMenu(ctx, 'delete', 'phone')
      await ctx.checkpoint('disable-asked', {
        on: 'phone',
        expect: [
          { text: 'Disable Token' },
          {
            text: `Are you sure you want to disable token ${TOKEN.code} in your ${standing.name} wallet`
          },
          { text: 'Cancel' }
        ]
      })
      // The menu behind has a "Disable Token" of its own, and no "Archive":
      await tapFirm(device, buttonNamed(ctx, 'Archive', 'phone'))
      await waitForRows(ctx, { listed: [ether], notListed: [token] }, 'phone')
      await ctx.checkpoint('disabled-from-menu', {
        on: 'phone',
        expect: [namedRow(ether.name, ether.code)]
      })
    }
  }
})
