import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  openSetDuressPin,
  reopenSetDuressPin,
  SET_DURESS_PIN,
  submitDuressPin
} from '../../../rigs/duress'
import {
  cliAccountInfo,
  cliLogout,
  cliRequirePlugins,
  cliSignIn,
  cliSignInWithPin,
  cliWaitForDuressLogin,
  cliWalletChanges,
  PHONE_SYNC_MS
} from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import {
  logOutToPin,
  openLockedSettingsRow,
  openSettingsFromDrawer,
  otherPin,
  typeLoginPin
} from '../../../rigs/securitySettings'

const BITCOIN = 'wallet:bitcoin'

/** The account's own wallet, and the one its duress session makes. */
const REAL_WALLET = 'Real Wallet'
const DECOY_WALLET = 'Decoy Wallet'

/** Settings' row that opens Duress Mode, and that scene's title (`title_duress_mode`). */
const DURESS_MODE = 'Duress Mode'

/** Duress Mode's buttons once a duress PIN is set. */
const CHANGE_DURESS_PIN = 'Change Duress PIN'
const DISABLE_DURESS = 'Disable Duress Mode'

export default defineHarness({
  id: 'accounts/duress/mode',
  title: 'A duress PIN opens only the decoy account',
  kind: 'e2e',
  covers: [
    'src/components/scenes/SettingsScene.tsx',
    'src/components/scenes/DuressModeSettingScene.tsx',
    'src/components/scenes/DuressPinScene.tsx',
    'src/components/scenes/LoginScene.tsx',
    'src/components/themed/SideMenu.tsx',
    'src/actions/LoginActions.tsx',
    'src/cli/engine/routes/login.ts',
    'src/cli/engine/routes/account.ts',
    'src/cli/engine/routes/wallets.ts',
    'e2e/rigs/edgeCli.ts',
    'e2e/rigs/duress.ts',
    'e2e/rigs/securitySettings.ts'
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
  minutes: 7.3,
  scenarios: {
    async decoyOnly(ctx) {
      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, ['bitcoin'])
      await cliWalletChanges(ctx).create(BITCOIN, REAL_WALLET)

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await ctx.checkpoint('real-signed-in', {
        on: 'phone',
        expect: [{ text: REAL_WALLET, timeout: PHONE_SYNC_MS }]
      })

      // The account's own PIN is refused as its duress PIN:
      await openLockedSettingsRow(ctx, DURESS_MODE, account.password, 'phone')
      await openSetDuressPin(ctx, 'phone')
      await submitDuressPin(ctx, account.pin, 'refused', 'phone')
      await ctx.checkpoint('same-pin-refused', {
        on: 'phone',
        expect: [{ text: SET_DURESS_PIN }]
      })

      const duressPin = otherPin(account.pin)
      await reopenSetDuressPin(ctx, 'phone')
      await submitDuressPin(ctx, duressPin, 'set', 'phone')
      await ctx.checkpoint('duress-set', {
        on: 'phone',
        expect: [{ text: CHANGE_DURESS_PIN }, { text: DISABLE_DURESS }]
      })

      // The peer learns the duress login from a password login's reply,
      // which core applies after the login itself answers, then the duress
      // PIN opens it there:
      await cliLogout(ctx)
      await cliSignIn(ctx, account)
      await cliWaitForDuressLogin(ctx)
      await cliLogout(ctx)
      await cliSignInWithPin(ctx, account.username, duressPin)
      const info = await cliAccountInfo(ctx)
      if (!info.isDuressAccount)
        throw new CheckpointFailure(
          "edge-cli's duress PIN login opened the account itself, not its duress account"
        )
      await cliWalletChanges(ctx).create(BITCOIN, DECOY_WALLET)

      await logOutToPin(ctx, account.username, 'phone')
      await typeLoginPin(ctx, duressPin, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await ctx.checkpoint('duress-session', {
        on: 'phone',
        expect: [
          { text: DECOY_WALLET, timeout: PHONE_SYNC_MS },
          { text: REAL_WALLET, absent: true }
        ]
      })

      // Settings look as in the account's own session:
      await openSettingsFromDrawer(ctx, 'phone')
      await ctx.device('phone').scrollUntilVisible({
        element: { text: DURESS_MODE },
        direction: 'DOWN'
      })
      await ctx.checkpoint('duress-settings', {
        on: 'phone',
        expect: [
          { text: `Account: ${account.username}` },
          { text: DURESS_MODE }
        ]
      })

      await logOutToPin(ctx, account.username, 'phone')
      await typeLoginPin(ctx, account.pin, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      // Only the account itself lists Real Wallet. It lists its duress
      // login's wallets too, as core lists every child login's, so the
      // decoy can be funded from here:
      await ctx.checkpoint('real-again', {
        on: 'phone',
        expect: [
          { text: REAL_WALLET, timeout: PHONE_SYNC_MS },
          { text: DECOY_WALLET }
        ]
      })
    }
  }
})
