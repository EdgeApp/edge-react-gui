import { asObject } from 'cleaners'

import { defineHarness } from '../../../core/e2eSpec'
import { HarnessError } from '../../../core/result'
import { cliLogout, cliOk, cliSignIn } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword, USERNAME_INPUT } from '../../../rigs/login'
import { dismissModals, dismissSurvey } from '../../../rigs/modals'
import {
  answerForget,
  exitPin,
  forgetUser,
  openPasswordUsers,
  openPinUsers,
  otherPin,
  signInAs
} from '../../../rigs/savedAccounts'
import { forgetFromMenu, logout, openAccountList } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'

/** How long signing out may take, up to the PIN login screen. */
const LOGOUT_WAIT_MS = 30000

/**
 * Case: C000001.
 *
 * Ported from maestro/01-accounts/C000001-switch-and-forget-account.yaml
 * ("Switch and forget accounts"). That flow signed in to three tester
 * accounts, each with a PIN, so every logout landed on the PIN login screen.
 * The `three-accounts` world gives a PIN to `pin` alone, so the CLI sets one
 * on `second` and `third` first; nothing types them.
 *
 * `accounts/login/pin#pinAndSwitch` already switches and forgets saved
 * accounts from the same three places. What this one adds is the old flow's
 * own path: three accounts that all have a PIN, the saved username on the
 * password scene after each logout, forgetting the second account in the
 * side menu's list, and forgetting the account the PIN login screen is on.
 */
export default defineHarness({
  id: 'accounts/login/switchAndForget',
  title:
    'Three saved accounts are listed, switched between and forgotten from the side menu and both login screens',
  kind: 'e2e',
  covers: [
    'src/components/scenes/LoginScene.tsx',
    'src/components/themed/SideMenu.tsx',
    'src/util/arrangeUsers.ts',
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
  world: 'fixture',
  fixtures: ['three-accounts'],
  cli: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: 8,
  scenarios: {
    async switchAndForget(ctx) {
      const device = ctx.device('phone')
      const first = ctx.account('pin')
      const second = ctx.account('second')
      const third = ctx.account('third')
      if (first.pin == null) {
        throw new HarnessError('The world gives pin no PIN')
      }

      // The PIN login screen lists only accounts with a PIN. Each of these
      // differs from the one before in every digit:
      const secondPin = otherPin(first.pin)
      const thirdPin = otherPin(secondPin)
      for (const [account, newPin] of [
        [second, secondPin],
        [third, thirdPin]
      ] as const) {
        await cliSignIn(ctx, account)
        await cliOk(ctx, ['change-pin'], asObject({}), {
          env: { EDGE_CLI_NEW_PIN: newPin }
        })
        await cliLogout(ctx)
      }

      // Three logins, each after a logout from the side menu, which leaves
      // the last account on the PIN login screen and its username in the
      // password scene's field:
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, first, 'phone')
      await dismissModals(ctx, 'phone')
      await logout(ctx, 'phone')
      await device.assertVisible({ text: 'Exit PIN', timeout: LOGOUT_WAIT_MS })
      await exitPin(ctx, 'phone')
      await ctx.checkpoint('first-saved', {
        on: 'phone',
        expect: [{ id: USERNAME_INPUT }, { text: first.username }]
      })
      await signInAs(ctx, second, 'phone')
      // This is the install's second login, where an iPhone shows the survey
      // over the scene and its menu button:
      await dismissSurvey(ctx, 'phone')
      await logout(ctx, 'phone')
      await device.assertVisible({ text: 'Exit PIN', timeout: LOGOUT_WAIT_MS })
      await exitPin(ctx, 'phone')
      await ctx.checkpoint('second-saved', {
        on: 'phone',
        expect: [{ id: USERNAME_INPUT }, { text: second.username }]
      })
      await signInAs(ctx, third, 'phone')

      // From the side menu, whose list has the other accounts, the most
      // recent login first: `second`, then `first`.
      await openAccountList(ctx, 'phone')
      const threeAccounts = [
        { text: third.username },
        { text: second.username },
        { text: first.username }
      ]
      await ctx.checkpoint('three-accounts', {
        on: 'phone',
        expect: threeAccounts
      })
      await forgetFromMenu(ctx, second.username, 'cancel', 'phone')
      await ctx.checkpoint('menu-forget-canceled', {
        on: 'phone',
        expect: threeAccounts
      })
      // The list's second account. Every row's button has the same id, and
      // the question must name `first` before it is answered:
      await tapFirm(device, { id: 'sideMenuClose', index: '1' })
      await answerForget(ctx, first.username, 'forget', 'phone')
      await ctx.checkpoint('menu-forgot', {
        on: 'phone',
        expect: [
          { text: first.username, absent: true },
          { text: second.username },
          { text: third.username }
        ]
      })
      await tapFirm(device, { text: second.username })
      await ctx.checkpoint('menu-switched', {
        on: 'phone',
        expect: [
          { text: 'Exit PIN' },
          { text: second.username },
          { text: third.username, absent: true }
        ]
      })

      // From the PIN login screen, whose list closes on every question:
      const pinList = [
        { text: second.username },
        { text: third.username },
        { text: first.username, absent: true }
      ]
      await openPinUsers(ctx, second.username, third.username, 'phone')
      await ctx.checkpoint('pin-list', { on: 'phone', expect: pinList })
      await forgetUser(ctx, third.username, 'cancel', 'phone')
      await openPinUsers(ctx, second.username, third.username, 'phone')
      await ctx.checkpoint('pin-forget-canceled', {
        on: 'phone',
        expect: pinList
      })
      await tapFirm(device, { text: third.username })
      await ctx.checkpoint('pin-switched', {
        on: 'phone',
        expect: [
          { text: 'Exit PIN' },
          { text: third.username },
          { text: second.username, absent: true }
        ]
      })

      // From the password scene, whose field holds `third`'s username (the
      // PIN screen just exited), so the list's `third` is matched below it:
      await exitPin(ctx, 'phone')
      await ctx.checkpoint('password-scene', {
        on: 'phone',
        expect: [
          { id: USERNAME_INPUT },
          { text: 'Create account' },
          { text: third.username }
        ]
      })
      await openPasswordUsers(ctx, second.username, 'phone')
      const passwordList = [
        { text: second.username },
        { text: third.username, below: { id: USERNAME_INPUT } },
        { text: first.username, absent: true }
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
          { text: third.username, absent: true }
        ]
      })

      // Forgetting the account the PIN login screen is on leaves the screen
      // on the one that is left:
      await openPinUsers(ctx, second.username, third.username, 'phone')
      await forgetUser(ctx, second.username, 'forget', 'phone')
      await ctx.checkpoint('pin-forgot-shown-account', {
        on: 'phone',
        expect: [
          { text: 'Exit PIN' },
          { text: third.username },
          { text: second.username, absent: true }
        ]
      })

      // `third` is the last one saved:
      await exitPin(ctx, 'phone')
      await openPasswordUsers(ctx, third.username, 'phone')
      await ctx.checkpoint('third-alone', {
        on: 'phone',
        expect: [
          { text: third.username, below: { id: USERNAME_INPUT } },
          { text: second.username, absent: true },
          { text: first.username, absent: true }
        ]
      })
      await forgetUser(ctx, third.username, 'forget', 'phone')
      await ctx.checkpoint('none-saved', {
        on: 'phone',
        expect: [
          { id: USERNAME_INPUT },
          { id: 'userDropdownIcon', absent: true },
          { id: `${third.username}.deleteIcon`, absent: true },
          // Without ids, which a phone may hide:
          { text: third.username, below: { id: USERNAME_INPUT }, absent: true }
        ]
      })
    }
  }
})
