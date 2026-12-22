import { asObject } from 'cleaners'

import { defineHarness } from '../../../core/e2eSpec'
import { HarnessError } from '../../../core/result'
import { cliLogout, cliOk, cliSignIn } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword, USERNAME_INPUT } from '../../../rigs/login'
import { dismissModals, dismissSurvey } from '../../../rigs/modals'
import {
  exitPin,
  forgetUser,
  openPasswordUsers,
  openPinUsers,
  otherPin,
  outlastSceneSave,
  relaunchToPin,
  requireNoBiometrics,
  signInAs,
  typePin
} from '../../../rigs/savedAccounts'
import { forgetFromMenu, logout, openAccountList } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'

/**
 * Precondition: the phone has no enrolled face or fingerprint. The app turns
 * biometric login on at every sign-in on a phone that has one, and its login
 * screens then treat `third`, which has no PIN, as an account with one. The
 * scenario checks this as soon as `pin` has signed in, and is blocked on
 * such a phone.
 */
export default defineHarness({
  id: 'accounts/login/pin',
  title:
    'PIN login after a relaunch, and switching and forgetting saved accounts',
  kind: 'e2e',
  covers: [
    'src/components/scenes/LoginScene.tsx',
    'src/components/themed/SideMenu.tsx',
    'src/util/arrangeUsers.ts',
    'src/actions/LoginActions.tsx',
    'src/actions/DeviceSettingsActions.ts',
    'src/components/themed/MenuTabs.tsx'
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
  world: 'fixture',
  fixtures: ['three-accounts'],
  cli: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: 7,
  scenarios: {
    async pinAndSwitch(ctx) {
      const device = ctx.device('phone')
      const pin = ctx.account('pin')
      const second = ctx.account('second')
      const third = ctx.account('third')
      if (pin.pin == null) throw new HarnessError('The world gives pin no PIN')
      const wrongPin = otherPin(pin.pin)
      // Nothing types it, so any PIN will do. This one differs from `pin`'s
      // and from the wrong one in every digit, so neither opens `second`:
      const secondPin = otherPin(wrongPin)

      // The PIN login screen lists only accounts with a PIN, and the world
      // gives `second` none:
      await cliSignIn(ctx, second)
      await cliOk(ctx, ['change-pin'], asObject({}), {
        env: { EDGE_CLI_NEW_PIN: secondPin }
      })
      await cliLogout(ctx)

      // Sign in, and leave Assets as the scene the next login opens:
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, pin, 'phone')
      await dismissModals(ctx, 'phone')
      // The tab by its whole label, since only the tab saves the scene. Not
      // `openAssets`, whose "Assets" is also part of Home's "View Assets"
      // link, the one an Android phone taps:
      await tapFirm(device, { text: '^Assets$' })
      await ctx.checkpoint('signed-in', {
        on: 'phone',
        expect: [{ text: 'Pin Bitcoin' }]
      })
      await outlastSceneSave(ctx, { text: 'Pin Bitcoin' }, 'phone')

      // PIN login after a relaunch:
      await relaunchToPin(ctx, pin.username, 'phone')
      await requireNoBiometrics(ctx, 'phone')
      await typePin(ctx, wrongPin, 'phone')
      await ctx.checkpoint('wrong-pin', {
        on: 'phone',
        expect: [{ text: 'Invalid PIN' }, { text: 'Exit PIN' }]
      })
      await typePin(ctx, pin.pin, 'phone')
      // This is the install's second login, where an iPhone shows the survey
      // over the scene and its menu button:
      await dismissSurvey(ctx, 'phone')
      await ctx.checkpoint('last-scene', {
        on: 'phone',
        expect: [{ text: 'Pin Bitcoin' }]
      })

      // Two more saved accounts. `third` has no PIN, so logging out of it
      // lands on the password scene:
      await logout(ctx, 'phone')
      await exitPin(ctx, 'phone')
      await signInAs(ctx, third, 'phone')
      await logout(ctx, 'phone')
      await ctx.checkpoint('no-pin', {
        on: 'phone',
        expect: [{ id: USERNAME_INPUT }, { text: 'Exit PIN', absent: true }]
      })
      await signInAs(ctx, second, 'phone')

      // From the side menu:
      await openAccountList(ctx, 'phone')
      const threeAccounts = [
        { text: second.username },
        { text: third.username },
        { text: pin.username }
      ]
      await ctx.checkpoint('three-accounts', {
        on: 'phone',
        expect: threeAccounts
      })
      await forgetFromMenu(ctx, third.username, 'cancel', 'phone')
      await ctx.checkpoint('menu-forget-canceled', {
        on: 'phone',
        expect: threeAccounts
      })
      await forgetFromMenu(ctx, third.username, 'forget', 'phone')
      await ctx.checkpoint('menu-forgot', {
        on: 'phone',
        expect: [
          { text: third.username, absent: true },
          { text: second.username },
          { text: pin.username }
        ]
      })
      await tapFirm(device, { text: pin.username })
      await ctx.checkpoint('menu-switched', {
        on: 'phone',
        expect: [
          { text: 'Exit PIN' },
          { text: pin.username },
          { text: second.username, absent: true }
        ]
      })

      // From the password scene, whose field holds `pin`'s username (the PIN
      // screen just exited), so the list's `pin` is matched below it:
      await exitPin(ctx, 'phone')
      await openPasswordUsers(ctx, second.username, 'phone')
      const passwordList = [
        {
          text: pin.username,
          below: { id: USERNAME_INPUT }
        },
        { text: second.username },
        { text: third.username, absent: true }
      ]
      await ctx.checkpoint('password-list', {
        on: 'phone',
        expect: passwordList
      })
      await forgetUser(ctx, second.username, 'cancel', 'phone')
      await ctx.checkpoint('password-forget-canceled', {
        on: 'phone',
        expect: passwordList
      })
      await tapFirm(device, { text: second.username })
      await ctx.checkpoint('password-switched', {
        on: 'phone',
        expect: [
          { text: 'Exit PIN' },
          { text: second.username },
          { text: pin.username, absent: true }
        ]
      })

      // From the PIN screen, whose list closes on every question:
      const pinList = [
        { text: second.username },
        { text: pin.username },
        { text: third.username, absent: true }
      ]
      await openPinUsers(ctx, second.username, pin.username, 'phone')
      await ctx.checkpoint('pin-list', { on: 'phone', expect: pinList })
      await forgetUser(ctx, second.username, 'cancel', 'phone')
      await openPinUsers(ctx, second.username, pin.username, 'phone')
      await ctx.checkpoint('pin-forget-canceled', {
        on: 'phone',
        expect: pinList
      })
      await tapFirm(device, { text: pin.username })
      await ctx.checkpoint('pin-switched', {
        on: 'phone',
        expect: [
          { text: 'Exit PIN' },
          { text: pin.username },
          { text: second.username, absent: true }
        ]
      })
      await openPinUsers(ctx, pin.username, second.username, 'phone')
      await forgetUser(ctx, second.username, 'forget', 'phone')

      // `pin` is the last one saved:
      await exitPin(ctx, 'phone')
      await openPasswordUsers(ctx, pin.username, 'phone')
      await ctx.checkpoint('pin-alone', {
        on: 'phone',
        expect: [
          { text: second.username, absent: true },
          { text: third.username, absent: true }
        ]
      })
      await forgetUser(ctx, pin.username, 'forget', 'phone')
      await ctx.checkpoint('none-saved', {
        on: 'phone',
        expect: [
          { id: USERNAME_INPUT },
          { id: 'userDropdownIcon', absent: true },
          { id: `${pin.username}.deleteIcon`, absent: true },
          // Without ids, which a phone may hide:
          { text: pin.username, below: { id: USERNAME_INPUT }, absent: true }
        ]
      })
    }
  }
})
