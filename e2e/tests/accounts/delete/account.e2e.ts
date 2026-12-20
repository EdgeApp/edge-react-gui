import { asBoolean, asObject } from 'cleaners'

import { ELEMENT_TIMEOUT_MS, findInHierarchy } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import { confirmPassword } from '../../../rigs/credentials'
import { cliLogout, cliOk } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import {
  openPasswordSignIn,
  SIGN_IN_TEXT,
  signInWithPassword
} from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { signInAs } from '../../../rigs/savedAccounts'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'

/** How long the app may take to delete the account and go back to its login. */
const LOGIN_SCREEN_MS = 60000

export default defineHarness({
  id: 'accounts/delete/account',
  title: 'Deleting an account',
  kind: 'e2e',
  covers: [
    'src/components/scenes/SettingsScene.tsx',
    'src/components/scenes/LoginScene.tsx',
    'src/components/modals/ConfirmContinueModal.tsx',
    'src/components/modals/TextInputModal.tsx',
    'src/actions/AccountActions.tsx',
    'src/actions/LoginActions.tsx'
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
  minutes: 4,
  scenarios: {
    async deleted(ctx) {
      const device = ctx.device('phone')
      const account = await ctx.freshAccount()
      await cliLogout(ctx)

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')

      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone', 'Delete Account')
      await confirmPassword(ctx, account.password, 'phone')
      const agree = { text: 'I understand and agree to the terms' }
      await device.assertVisible({ ...agree, timeout: ELEMENT_TIMEOUT_MS })
      // A tap while the modal still slides in is lost:
      await device.waitForAnimationToEnd({})
      await tapFirm(device, agree)
      // The button it brings can lie below the modal's fold:
      const finish = { text: 'Confirm & Finish' }
      await device.scrollUntilVisible({ element: finish, direction: 'DOWN' })
      await tapFirm(device, finish)
      await device.assertVisible({
        text: 'To delete your account, please enter your username',
        timeout: ELEMENT_TIMEOUT_MS
      })
      const field = { id: 'textInputModal.textInput' }
      const wrongName = `not-${account.username}`
      await tapFirm(device, field)
      await device.inputText({ text: wrongName })
      await tapFirm(device, { text: '^Delete$' })
      await ctx.checkpoint('wrong-username', {
        on: 'phone',
        expect: [{ text: 'Username does not match' }]
      })
      await tapFirm(device, { id: 'textInputModal.clearIcon' })
      await device.assertNotVisible({
        text: wrongName,
        timeout: ELEMENT_TIMEOUT_MS
      })
      await tapFirm(device, field)
      await device.inputText({ text: account.username })
      await tapFirm(device, { text: '^Delete$' })

      // The app forgets the account once it is back at the login screens, so
      // it rests on the landing or on the password scene:
      const deadline = Date.now() + LOGIN_SCREEN_MS
      for (;;) {
        const screen = await device.hierarchy()
        if (
          findInHierarchy(screen, { id: 'usernameFormField.textInput' }) != null
        )
          break
        if (findInHierarchy(screen, { text: SIGN_IN_TEXT }) != null) {
          await openPasswordSignIn(ctx, 'phone')
          break
        }
        if (Date.now() > deadline)
          throw new CheckpointFailure(
            'The app did not go back to its login screens after the deletion'
          )
      }

      // The login server answers a password login to a missing account as a
      // wrong password, so the app never says that the account is gone:
      await signInAs(ctx, account, 'phone')
      await ctx.checkpoint('refused', {
        on: 'phone',
        expect: [
          { text: 'Invalid username or password' },
          { text: '^Assets$', absent: true }
        ]
      })

      // A mistyped password reads the same. Only a name that no account holds
      // is available, and this one was held until the deletion:
      const { available } = await cliOk(
        ctx,
        ['username-available', `--username=${account.username}`],
        asObject({ available: asBoolean })
      )
      if (!available)
        throw new CheckpointFailure(
          'The login server still holds the deleted account'
        )
    }
  }
})
