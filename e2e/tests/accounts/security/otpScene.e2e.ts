import { ELEMENT_TIMEOUT_MS } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import { cliSignIn } from '../../../rigs/edgeCli'
import { peerForget } from '../../../rigs/edgePeer'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack } from '../../../rigs/navigation'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'
import {
  answerDisable,
  DISABLE_TEXT,
  ENABLE_TEXT,
  HIDE_KEY_TEXT,
  readTwoFactorKey,
  SHOW_KEY_TEXT,
  TWO_FACTOR_OFF_TEXT,
  TWO_FACTOR_ON_TEXT,
  TWO_FACTOR_ROW,
  unlockSettings
} from '../../../rigs/twoFactor'

/** The scene with 2FA on and its key put away. */
const ON = [
  { text: TWO_FACTOR_ON_TEXT },
  { text: SHOW_KEY_TEXT },
  { text: DISABLE_TEXT },
  { text: HIDE_KEY_TEXT, absent: true }
]

/** The scene with 2FA off. */
const OFF = [
  { text: TWO_FACTOR_OFF_TEXT },
  { text: ENABLE_TEXT },
  { text: SHOW_KEY_TEXT, absent: true }
]

/**
 * What the 2FA scene itself does; `accounts/security/otp` proves what 2FA
 * does to a second device. The key is copied to the phone's clipboard, as a
 * user would: it is a throwaway account's, on a stack that is taken down.
 */
export default defineHarness({
  id: 'accounts/security/otpScene',
  title:
    'The 2FA scene shows, hides and copies its code, asks before 2FA goes off, and makes a new code each time 2FA goes on',
  kind: 'e2e',
  covers: [
    'src/components/scenes/OtpSettingsScene.tsx',
    'src/components/scenes/SettingsScene.tsx',
    'src/components/modals/ButtonsModal.tsx',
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
  minutes: 10,
  scenarios: {
    async codeAndDisable(ctx) {
      const device = ctx.device('phone')
      const account = await ctx.freshAccount()
      // Its saved login would let the peer in without the key:
      await peerForget(ctx)

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone')
      await unlockSettings(ctx, account.password, 'phone')
      await tapFirm(device, { text: TWO_FACTOR_ROW })
      await ctx.checkpoint('off-at-first', { on: 'phone', expect: OFF })

      await tapFirm(device, { text: ENABLE_TEXT })
      await device.assertVisible({
        text: TWO_FACTOR_ON_TEXT,
        timeout: ELEMENT_TIMEOUT_MS
      })
      const first = await readTwoFactorKey(ctx, 'phone', { copy: true })
      await ctx.checkpoint('on', { on: 'phone', expect: ON })

      await goBack(ctx, 'phone')
      await tapFirm(device, { text: TWO_FACTOR_ROW })
      await ctx.checkpoint('still-on-after-back', { on: 'phone', expect: ON })

      await answerDisable(ctx, 'cancel', 'phone')
      await ctx.checkpoint('still-on-after-cancel', { on: 'phone', expect: ON })
      await answerDisable(ctx, 'disable', 'phone')
      await ctx.checkpoint('off', { on: 'phone', expect: OFF })

      await tapFirm(device, { text: ENABLE_TEXT })
      await device.assertVisible({
        text: TWO_FACTOR_ON_TEXT,
        timeout: ELEMENT_TIMEOUT_MS
      })
      const second = await readTwoFactorKey(ctx, 'phone')
      if (second === first) {
        throw new CheckpointFailure(
          'Turning 2FA off and on again kept the same 2FA key'
        )
      }
      // The server has the key the phone shows:
      await cliSignIn(ctx, account, second)
      await ctx.checkpoint('on-again', { on: 'phone', expect: ON })
    }
  }
})
