import { recoveryLinkOf } from '../../../core/appLinks'
import type { ElementSelector } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import {
  cliLogout,
  cliRecoveryKey,
  cliSignIn,
  cliSignInRefused
} from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { openAppLink } from '../../../rigs/links'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import {
  answerRecovery,
  CHANGE_QUESTIONS,
  PASSWORD_RECOVERY,
  questionText,
  RECOVERY_QUESTIONS,
  resecure,
  setRecoveryQuestions,
  typeRecoveryUsername
} from '../../../rigs/recovery'
import {
  logOutToPin,
  openLockedSettingsRow,
  otherPin,
  typeLoginPin
} from '../../../rigs/securitySettings'

/** The wallet list's tab, which only a signed-in phone shows. Its whole label. */
const ASSETS_TAB: ElementSelector = { text: '^Assets$' }

/** Settings' row that opens Password Recovery (`settings_button_password_recovery`). */
const PASSWORD_RECOVERY_ROW = 'Set Up Password Recovery'

export default defineHarness({
  id: 'accounts/recovery/questions',
  title: "A recovery link resets a signed-out phone's password and PIN",
  kind: 'e2e',
  covers: [
    'src/components/scenes/SettingsScene.tsx',
    'src/components/scenes/PasswordRecoveryScene.tsx',
    'src/components/scenes/LoginScene.tsx',
    'src/components/themed/SideMenu.tsx',
    'src/actions/LoginActions.tsx',
    'src/actions/DeepLinkingActions.tsx',
    'src/util/DeepLinkParser.ts',
    'src/components/services/DeepLinkingManager.tsx',
    'src/cli/engine/routes/account.ts',
    'src/cli/engine/routes/login.ts',
    'e2e/core/appLinks.ts',
    'e2e/rigs/edgeCli.ts',
    'e2e/rigs/recovery.ts',
    'e2e/rigs/securitySettings.ts',
    'e2e/rigs/links.ts'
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
  minutes: 9.1,
  scenarios: {
    async recoverWithLink(ctx) {
      const account = await ctx.freshAccount()
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')

      // Drawn as passwords, which the runner hides wherever it writes:
      const answers = [
        ctx.newCredentials().password,
        ctx.newCredentials().password
      ] as const
      const fresh = ctx.newCredentials()
      const newPin = otherPin(account.pin)

      // The share sheet shows the recovery key: no checkpoint while it is up.
      await openLockedSettingsRow(
        ctx,
        PASSWORD_RECOVERY_ROW,
        account.password,
        'phone'
      )
      await setRecoveryQuestions(ctx, answers, 'phone')
      await openLockedSettingsRow(
        ctx,
        PASSWORD_RECOVERY_ROW,
        account.password,
        'phone'
      )
      await ctx.checkpoint('recovery-set', {
        on: 'phone',
        expect: [{ text: CHANGE_QUESTIONS }]
      })
      await goBack(ctx, 'phone')

      const recoveryKey = await cliRecoveryKey(ctx)

      await logOutToPin(ctx, account.username, 'phone')
      await openAppLink(
        ctx,
        recoveryLinkOf(recoveryKey),
        PASSWORD_RECOVERY,
        'phone'
      )
      await typeRecoveryUsername(ctx, account.username, 'accepted', 'phone')
      await ctx.checkpoint('questions', {
        on: 'phone',
        expect: RECOVERY_QUESTIONS.map(question => ({
          text: questionText(question)
        }))
      })

      // No checkpoint from here to `recovered`: each tile shows its typed
      // answer, and a checkpoint's screenshot is beyond the runner's hiding.
      await answerRecovery(ctx, [answers[1], answers[0]], 'refused', 'phone')
      await answerRecovery(ctx, answers, 'accepted', 'phone')
      await resecure(ctx, fresh.password, newPin, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await ctx.checkpoint('recovered', { on: 'phone', expect: [ASSETS_TAB] })

      // The new password opens the account. Core tries a password against
      // the login it keeps on disk before the server, and the peer's copy
      // can still hold the old password until its next login sync, so the
      // new one goes first: it cannot open that copy, goes to the server,
      // and saves the server's login over it. Then the old one is refused:
      await cliLogout(ctx)
      await cliSignIn(ctx, {
        username: account.username,
        password: fresh.password
      })
      await cliLogout(ctx)
      await cliSignInRefused(ctx, account, 'PASSWORD_ERROR')

      await logOutToPin(ctx, account.username, 'phone')
      await typeLoginPin(ctx, newPin, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await ctx.checkpoint('new-pin', { on: 'phone', expect: [ASSETS_TAB] })
    }
  }
})
