import { ELEMENT_TIMEOUT_MS } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import { cliEnable2fa } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { APPROVE_LOGIN_TEXT, signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { exitPin, signInAs } from '../../../rigs/savedAccounts'
import { logOutToPin } from '../../../rigs/securitySettings'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'
import {
  readTwoFactorKey,
  TWO_FACTOR_ON_TEXT,
  unlockSettings
} from '../../../rigs/twoFactor'

/** The 2FA scene while 2FA is off. */
const TWO_FACTOR_OFF_TEXT = 'Protect your account with 2FA'

/** The scene that asks a phone without the key for a code. */
const REPAIR_TEXT = 'Two Factor Repair'

/** The wallet list's tab, by its whole label. */
const ASSETS_TAB = '^Assets$'

/**
 * How long a signed-in phone may take to get the key: core syncs the login
 * every 30 s.
 */
const KEY_SYNC_MS = 90000

/**
 * 2FA turned on by another device, the CLI, while a phone is signed in. The
 * phone syncs with its own login key, which the login server takes without a
 * 2FA code, so it gets the 2FA key by itself and is never asked to repair
 * anything. That key is what lets it sign in by password from then on.
 */
export default defineHarness({
  id: 'accounts/security/otpSync',
  title:
    '2FA turned on by another device reaches a signed-in phone, which then signs in by password without being asked for a code',
  kind: 'e2e',
  covers: [
    'src/components/scenes/OtpSettingsScene.tsx',
    'src/components/scenes/OtpRepairScene.tsx',
    'src/components/services/EdgeContextCallbackManager.tsx',
    'src/actions/AccountActions.tsx',
    'src/cli/engine/routes/otp.ts',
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
  minutes: 6,
  scenarios: {
    async enabledElsewhere(ctx) {
      const device = ctx.device('phone')
      const account = await ctx.freshAccount()
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone')
      await unlockSettings(ctx, account.password, 'phone')
      await tapFirm(device, { text: 'Set Up 2-Factor Security' })
      await device.assertVisible({
        text: TWO_FACTOR_OFF_TEXT,
        timeout: ELEMENT_TIMEOUT_MS
      })

      const key = await cliEnable2fa(ctx)
      await device.assertVisible({
        text: TWO_FACTOR_ON_TEXT,
        timeout: KEY_SYNC_MS
      })
      if ((await readTwoFactorKey(ctx, 'phone')) !== key) {
        throw new CheckpointFailure(
          'The phone shows another 2FA key than the device that turned 2FA on'
        )
      }
      await ctx.checkpoint('enabled-elsewhere', {
        on: 'phone',
        expect: [
          { text: TWO_FACTOR_ON_TEXT },
          { text: TWO_FACTOR_OFF_TEXT, absent: true },
          { text: REPAIR_TEXT, absent: true }
        ]
      })

      // The login server asks a password login for a code, unlike one by PIN:
      await logOutToPin(ctx, account.username, 'phone')
      await exitPin(ctx, 'phone')
      await signInAs(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await ctx.checkpoint('signed-in-again', {
        on: 'phone',
        expect: [
          { text: ASSETS_TAB },
          { text: APPROVE_LOGIN_TEXT, absent: true },
          { text: REPAIR_TEXT, absent: true }
        ]
      })
    }
  }
})
