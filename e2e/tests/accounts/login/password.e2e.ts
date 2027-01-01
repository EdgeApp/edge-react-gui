import type { Expectation } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import { cliLogout } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import {
  expectUsername,
  openPasswordSignIn,
  PASSWORD_INPUT,
  USERNAME_INPUT
} from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { signInAs } from '../../../rigs/savedAccounts'
import { tapFirm } from '../../../rigs/tap'

/**
 * What the scene says of a wrong password. The login server answers the same
 * for a name nobody has, so that no one can find out which names exist.
 */
const REFUSED = 'Invalid username or password'

/** What the scene would say of such a name if the server gave it away. */
const NO_ACCOUNT = 'Account does not exist'

/** Only a signed-in phone has this tab. */
const ASSETS_TAB = '^Assets$'

const SIGNED_OUT: Expectation[] = [
  { text: REFUSED },
  { text: NO_ACCOUNT, absent: true },
  { id: USERNAME_INPUT },
  { text: ASSETS_TAB, absent: true }
]

export default defineHarness({
  id: 'accounts/login/password',
  title:
    'The password login refuses a missing password, an unknown username and a wrong password with one message, and takes the right one with a username typed in capitals',
  kind: 'e2e',
  covers: [
    'src/components/scenes/LoginScene.tsx',
    'src/actions/LoginActions.tsx',
    'e2e/rigs/login.ts',
    'e2e/rigs/savedAccounts.ts'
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
  minutes: 5,
  scenarios: {
    async refusals(ctx) {
      const device = ctx.device('phone')
      const account = await ctx.freshAccount()
      const nobody = ctx.newCredentials()
      await cliLogout(ctx)

      await launchCleared(ctx, 'phone')
      await openPasswordSignIn(ctx, 'phone')
      await tapFirm(device, { id: USERNAME_INPUT })
      await device.inputText({ text: account.username.toUpperCase() })
      await expectUsername(ctx, account.username, 'phone')
      await ctx.checkpoint('small-letters', {
        on: 'phone',
        expect: [{ id: USERNAME_INPUT }]
      })
      await tapFirm(device, { id: PASSWORD_INPUT })
      await device.pressKey({ key: 'Enter' })
      await ctx.checkpoint('no-password', {
        on: 'phone',
        expect: SIGNED_OUT
      })

      await signInAs(ctx, nobody, 'phone')
      await ctx.checkpoint('unknown-username', {
        on: 'phone',
        expect: SIGNED_OUT
      })
      await signInAs(
        ctx,
        { username: account.username, password: nobody.password },
        'phone'
      )
      await ctx.checkpoint('wrong-password', {
        on: 'phone',
        expect: SIGNED_OUT
      })

      await signInAs(
        ctx,
        {
          username: account.username.toUpperCase(),
          password: account.password
        },
        'phone'
      )
      await dismissModals(ctx, 'phone')
      await ctx.checkpoint('right-password', {
        on: 'phone',
        expect: [{ text: ASSETS_TAB }, { id: USERNAME_INPUT, absent: true }]
      })
    }
  }
})
