import { defineHarness } from '../../../core/e2eSpec'
import {
  confirmPassword,
  pickUsername,
  setPassword,
  typeNewPin
} from '../../../rigs/credentials'
import { cliLogout, cliSignIn } from '../../../rigs/edgeCli'
import { launchCleared, WELCOME_TEXT } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals, dismissSurvey } from '../../../rigs/modals'
import { goBack } from '../../../rigs/navigation'
import {
  exitPin,
  otherPin,
  signInAs,
  typePin
} from '../../../rigs/savedAccounts'
import { logout, openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'

export default defineHarness({
  id: 'accounts/security/credentials',
  title: 'Changing the password, PIN and username',
  kind: 'e2e',
  covers: [
    'src/components/scenes/ChangePasswordScene.tsx',
    'src/components/scenes/ChangePinScene.tsx',
    'src/components/scenes/ChangeUsernameScene.tsx',
    'src/components/scenes/SettingsScene.tsx',
    'src/components/scenes/LoginScene.tsx',
    'src/actions/AccountActions.tsx',
    'src/actions/LoginActions.tsx',
    'src/components/modals/TextInputModal.tsx'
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
  minutes: 8,
  scenarios: {
    async changePasswordPinUsername(ctx) {
      const device = ctx.device('phone')
      const old = await ctx.freshAccount()
      const { username, password } = ctx.newCredentials()
      // Random PINs can be the same, so the new one is worked out:
      const pin = otherPin(old.pin)
      await cliLogout(ctx)

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, old, 'phone')
      await dismissModals(ctx, 'phone')

      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone', 'Change Password')
      await confirmPassword(ctx, old.password, 'phone')
      await setPassword(ctx, password, 'phone')
      await ctx.checkpoint('password-warning', {
        on: 'phone',
        expect: [
          { text: 'Password Changed' },
          {
            text: "Changing your password doesn't protect compromised accounts"
          }
        ]
      })
      await tapFirm(device, { text: '^OK$' })

      await tapFirm(device, { text: 'Change PIN' })
      await typeNewPin(ctx, pin, 'Done', 'phone')

      // Settings still holds the old password, so it asks again:
      await tapFirm(device, { text: 'Change Username' })
      await confirmPassword(ctx, password, 'phone')
      await pickUsername(ctx, username, 'phone')
      await ctx.checkpoint('username-changed', {
        on: 'phone',
        expect: [{ text: `Account: ${username}` }]
      })
      await goBack(ctx, 'phone')

      await logout(ctx, 'phone')
      await ctx.checkpoint('lands-on-pin', {
        on: 'phone',
        expect: [
          { text: 'Exit PIN' },
          { text: username },
          { text: WELCOME_TEXT, absent: true },
          { text: 'Create account', absent: true }
        ]
      })
      await typePin(ctx, old.pin, 'phone')
      await ctx.checkpoint('old-pin-refused', {
        on: 'phone',
        expect: [{ text: 'Invalid PIN' }, { text: 'Exit PIN' }]
      })
      await typePin(ctx, pin, 'phone')
      await dismissSurvey(ctx, 'phone')
      await ctx.checkpoint('new-pin', {
        on: 'phone',
        expect: [{ text: '^Assets$' }]
      })

      await logout(ctx, 'phone')
      await exitPin(ctx, 'phone')
      await signInAs(ctx, { username, password: old.password }, 'phone')
      await ctx.checkpoint('old-password-refused', {
        on: 'phone',
        expect: [{ text: 'Invalid username or password' }]
      })
      await signInAs(ctx, { username, password }, 'phone')
      await ctx.checkpoint('new-password', {
        on: 'phone',
        expect: [{ text: '^Assets$' }]
      })

      // A second device takes them too:
      await cliSignIn(ctx, { username, password })
    }
  }
})
