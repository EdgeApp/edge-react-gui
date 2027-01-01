import { defineHarness } from '../../../core/e2eSpec'
import { dismissCard } from '../../../rigs/cards'
import {
  acceptUsername,
  NAME_FREE,
  NAME_NOT_ASCII,
  NAME_SHORT,
  NAME_TAKEN,
  PASSWORD_TITLE,
  PIN_TITLE,
  TERMS_TITLE,
  typeNewPin,
  typePasswords,
  typeUsername,
  USERNAME_TITLE
} from '../../../rigs/credentials'
import { cliLogout } from '../../../rigs/edgeCli'
import { launchCleared, WELCOME_TEXT } from '../../../rigs/launch'
import { backInLogin } from '../../../rigs/libraryBack'
import { USERNAME_INPUT } from '../../../rigs/login'
import { dismissSurvey } from '../../../rigs/modals'
import { openAssets, scrollToEnd } from '../../../rigs/navigation'
import { typePin } from '../../../rigs/savedAccounts'
import { logout } from '../../../rigs/sideMenu'
import {
  createReviewed,
  landOnHome,
  openSignUp,
  TERMS
} from '../../../rigs/signUp'
import { tapFirm } from '../../../rigs/tap'

/** No secret: the scene must take it, and the account gets another. */
const ONLY_LETTERS = 'sixteenlowercase'

/** Passwords the scene must refuse, and no secrets either. */
const TOO_SHORT = 'Ab1'
const LONG_ENOUGH = 'NotTheSame123'

/**
 * The sentence that ends in the link to the Terms of Use. The scene's own
 * heading has the link's words too, so they alone prove nothing.
 */
const AGREE = 'I have read, understood, and agree to the'

/** The review scene's drop-down, closed and open. */
const SHOW_INFO = 'View account information'
const HIDE_INFO = 'Hide account information'

/**
 * The letter that is not ASCII comes first, so that no part of the name is one
 * the scene would ask the login server about. The answer about such a part can
 * come late and hide the error:
 * github.com/EdgeApp/edge-login-ui-rn/issues/325
 */
const NOT_ASCII = '\u00e9abc'

/**
 * How long the login server may take to say whether a name is free: once the
 * scene was still asking after 15 s.
 */
const NAME_CHECK_MS = 30000

/** The card that tells a new account of IP validation. */
const IP_CARD = 'notifIp2Fa'

/** The wallets a new account gets: the first two of the list, and the last. */
const FIRST_WALLETS = ['My Bitcoin', 'My Bitcoin Cash']
const LAST_WALLETS = ['My Dash', 'My Ether', 'My Litecoin']

export default defineHarness({
  id: 'accounts/create/rules',
  title:
    'Each step of account creation refuses what breaks its rules, goes back to the step before, and ends in an account that signs in',
  kind: 'e2e',
  covers: [
    'src/components/scenes/LoginScene.tsx',
    'src/components/scenes/GettingStartedScene.tsx',
    'src/components/scenes/CreateWalletSelectCryptoScene.tsx',
    'src/actions/LoginActions.tsx',
    'e2e/rigs/credentials.ts',
    'e2e/rigs/libraryBack.ts',
    'e2e/rigs/signUp.ts'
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
  minutes: 12,
  scenarios: {
    async eachStep(ctx) {
      const device = ctx.device('phone')
      const { username: taken } = await ctx.freshAccount()
      const { username, password, pin } = ctx.newCredentials()
      await cliLogout(ctx)

      await launchCleared(ctx, 'phone')
      await openSignUp(ctx, 'phone')

      // The username. Enter goes on only with a free name:
      for (const [id, name, message] of [
        ['name-short', 'ab', NAME_SHORT],
        ['name-not-ascii', NOT_ASCII, NAME_NOT_ASCII],
        ['name-taken', taken, NAME_TAKEN]
      ]) {
        await typeUsername(ctx, name, 'phone')
        const refused = [
          { text: message, timeout: NAME_CHECK_MS },
          { text: USERNAME_TITLE }
        ]
        await ctx.checkpoint(id, { on: 'phone', expect: refused })
        await device.pressKey({ key: 'Enter' })
        await device.waitForAnimationToEnd({})
        await ctx.checkpoint(`${id}-stays`, {
          on: 'phone',
          expect: [...refused, { text: PASSWORD_TITLE, absent: true }]
        })
      }
      await backInLogin(ctx, USERNAME_TITLE, 'phone')
      await ctx.checkpoint('back-to-sign-in', {
        on: 'phone',
        expect: [{ id: USERNAME_INPUT }, { text: USERNAME_TITLE, absent: true }]
      })
      await backInLogin(ctx, undefined, 'phone')
      await ctx.checkpoint('back-to-welcome', {
        on: 'phone',
        expect: [{ text: WELCOME_TEXT }, { id: USERNAME_INPUT, absent: true }]
      })
      await openSignUp(ctx, 'phone')
      await typeUsername(ctx, username.toUpperCase(), 'phone', username)
      await ctx.checkpoint('name-free', {
        on: 'phone',
        expect: [{ text: NAME_FREE, timeout: NAME_CHECK_MS }]
      })
      await acceptUsername(ctx, username, 'phone')

      // The password. No checkpoint here takes a picture:
      for (const [id, first, second] of [
        ['password-short', TOO_SHORT, TOO_SHORT],
        ['password-mismatch', LONG_ENOUGH, `${LONG_ENOUGH}4`]
      ]) {
        await typePasswords(ctx, first, second, 'phone')
        await ctx.checkpoint(id, {
          on: 'phone',
          screenshot: false,
          expect: [{ text: PASSWORD_TITLE }, { text: PIN_TITLE, absent: true }]
        })
      }
      await backInLogin(ctx, PASSWORD_TITLE, 'phone')
      await ctx.checkpoint('back-to-username', {
        on: 'phone',
        expect: [{ text: USERNAME_TITLE }, { text: username }]
      })
      await tapFirm(device, { text: '^Next$' })
      await typePasswords(ctx, ONLY_LETTERS, ONLY_LETTERS, 'phone')
      await ctx.checkpoint('password-only-letters', {
        on: 'phone',
        screenshot: false,
        expect: [{ text: PIN_TITLE }]
      })
      await backInLogin(ctx, PIN_TITLE, 'phone')
      await ctx.checkpoint('back-to-password', {
        on: 'phone',
        screenshot: false,
        expect: [{ text: PASSWORD_TITLE }, { text: PIN_TITLE, absent: true }]
      })
      await typePasswords(ctx, password, password, 'phone')
      await typeNewPin(ctx, pin, 'Next', 'phone')

      // The terms:
      const [last, ...others] = [...TERMS].reverse()
      for (const term of others) await tapFirm(device, { text: term })
      await ctx.checkpoint('three-terms', {
        on: 'phone',
        expect: [
          { text: TERMS_TITLE },
          { text: '^Confirm$', absent: true },
          { text: AGREE, absent: true }
        ]
      })
      await backInLogin(ctx, TERMS_TITLE, 'phone')
      await ctx.checkpoint('back-to-pin', {
        on: 'phone',
        expect: [{ text: PIN_TITLE }, { text: TERMS_TITLE, absent: true }]
      })
      // The PIN scene is empty again, so this entry is the account's. Were its
      // letter taken, the last digit would not be, and the PIN login at the
      // end would refuse the PIN:
      await typeNewPin(ctx, `${pin[0]}x${pin.slice(1)}`, 'Next', 'phone')
      for (const term of [last, ...others]) {
        await tapFirm(device, { text: term })
      }
      await ctx.checkpoint('four-terms', {
        on: 'phone',
        expect: [{ text: '^Confirm$' }, { text: AGREE }]
      })
      await tapFirm(device, { text: '^Confirm$' })

      // The review shows the password, so no picture here either:
      await createReviewed(
        ctx,
        async () => {
          await tapFirm(device, { text: SHOW_INFO })
          await device.waitForAnimationToEnd({})
          await ctx.checkpoint('review-open', {
            on: 'phone',
            screenshot: false,
            expect: [{ text: HIDE_INFO }, { text: username }]
          })
          await tapFirm(device, { text: HIDE_INFO })
          await device.waitForAnimationToEnd({})
          await ctx.checkpoint('review-closed', {
            on: 'phone',
            screenshot: false,
            expect: [{ text: SHOW_INFO }, { text: HIDE_INFO, absent: true }]
          })
        },
        'phone'
      )
      await landOnHome(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await ctx.checkpoint('default-wallets', {
        on: 'phone',
        expect: FIRST_WALLETS.map(text => ({ text }))
      })
      // This card stays until it is swiped away, and on a short screen it lies
      // where the scroll's drag begins, which it takes for itself:
      await dismissCard(ctx, IP_CARD, 'phone')
      await scrollToEnd(ctx, 'phone')
      await ctx.checkpoint('last-wallets', {
        on: 'phone',
        expect: LAST_WALLETS.map(text => ({ text }))
      })

      await logout(ctx, 'phone')
      await ctx.checkpoint('logged-out', {
        on: 'phone',
        expect: [
          { text: 'Exit PIN' },
          { text: username },
          { text: USERNAME_TITLE, absent: true },
          { text: WELCOME_TEXT, absent: true }
        ]
      })
      await typePin(ctx, pin, 'phone')
      await dismissSurvey(ctx, 'phone')
      await ctx.checkpoint('signed-in-by-pin', {
        on: 'phone',
        expect: [{ text: '^Assets$' }, { text: 'Exit PIN', absent: true }]
      })
    }
  }
})
