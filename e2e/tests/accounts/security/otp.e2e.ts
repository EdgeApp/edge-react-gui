import { ELEMENT_TIMEOUT_MS } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import { cliSignIn } from '../../../rigs/edgeCli'
import {
  peerAccount,
  peerForget,
  peerLoginRefused
} from '../../../rigs/edgePeer'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'
import {
  ALERT_TEXT,
  DENY_TEXT,
  denySecurityAlert,
  HIDE_KEY_TEXT,
  readTwoFactorKey,
  SHOW_KEY_TEXT,
  TWO_FACTOR_ON_TEXT,
  unlockSettings
} from '../../../rigs/twoFactor'

/**
 * How long the phone may take to show the alert of a refused login: it asks
 * the login server for news of its account every 30 s.
 */
const ALERT_WAIT_MS = 90000

/** The text of the modal that asks before 2FA goes off, above its buttons. */
const DISABLE_MODAL_TEXT =
  '2FA is recommended to keep your device secure from unauthorized access from other devices.'

/**
 * 2FA, from turning it on to turning it off, with the CLI as the account's
 * second device. The peer forgets the account before each login that has to
 * reach the login server, or its saved login would let it in.
 */
export default defineHarness({
  id: 'accounts/security/otp',
  title:
    '2FA turned on from the phone keeps a second device out until it has the key, or until 2FA is off',
  kind: 'e2e',
  covers: [
    'src/components/scenes/OtpSettingsScene.tsx',
    'src/components/scenes/SettingsScene.tsx',
    'src/components/scenes/SecurityAlertsScene.tsx',
    'src/components/services/AccountCallbackManager.tsx',
    'src/cli/engine/routes/login.ts',
    'src/cli/secretFlags.ts',
    'e2e/rigs/edgePeer.ts',
    'e2e/rigs/readUntil.ts',
    'e2e/rigs/twoFactor.ts'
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
  apps: ['edge-ios', 'edge-android'],
  cli: true,
  showsKeys: true,
  minutes: 7,
  scenarios: {
    async enableAndLogin(ctx) {
      const device = ctx.device('phone')
      const account = await ctx.freshAccount()
      await peerForget(ctx)

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone')
      await unlockSettings(ctx, account.password, 'phone')
      await tapFirm(device, { text: 'Set Up 2-Factor Security' })
      await tapFirm(device, { text: 'Enable 2FA' })
      await device.assertVisible({
        text: TWO_FACTOR_ON_TEXT,
        timeout: ELEMENT_TIMEOUT_MS
      })
      const key = await readTwoFactorKey(ctx, 'phone')
      await ctx.checkpoint('two-factor-on', {
        on: 'phone',
        expect: [
          { text: TWO_FACTOR_ON_TEXT },
          { text: SHOW_KEY_TEXT },
          { text: 'Disable 2FA' },
          { text: HIDE_KEY_TEXT, absent: true }
        ]
      })

      await peerLoginRefused(ctx, account)
      // The refused login waits on the server for the owner's answer, and
      // the phone then opens its alert over whatever scene is showing:
      await device.assertVisible({ text: ALERT_TEXT, timeout: ALERT_WAIT_MS })
      await device.waitForAnimationToEnd({})
      await ctx.checkpoint('two-factor-alert', {
        on: 'phone',
        expect: [{ text: ALERT_TEXT }, { text: DENY_TEXT }]
      })
      await denySecurityAlert(ctx, 'phone')
      await device.assertVisible({
        text: TWO_FACTOR_ON_TEXT,
        timeout: ELEMENT_TIMEOUT_MS
      })

      await cliSignIn(ctx, account, key)
      const withKey = await peerAccount(ctx)
      if (!withKey.loggedIn || !withKey.otpEnabled) {
        throw new CheckpointFailure(
          'The peer signed in with the 2FA key is not in an account with 2FA on'
        )
      }
      await peerForget(ctx)

      await tapFirm(device, { text: 'Disable 2FA' })
      // The scene's own button has the same words, and lies behind the modal:
      await tapFirm(device, {
        text: '^Disable 2FA$',
        below: { text: DISABLE_MODAL_TEXT }
      })
      await ctx.checkpoint('two-factor-off', {
        on: 'phone',
        expect: [
          { text: 'Protect your account with 2FA' },
          { text: 'Enable 2FA' },
          { text: SHOW_KEY_TEXT, absent: true }
        ]
      })

      await cliSignIn(ctx, account)
      const withoutKey = await peerAccount(ctx)
      if (!withoutKey.loggedIn || withoutKey.otpEnabled) {
        throw new CheckpointFailure(
          'The peer signed in by password alone is not in an account with 2FA off'
        )
      }
    }
  }
})
