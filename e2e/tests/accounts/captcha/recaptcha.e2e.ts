import { defineHarness } from '../../../core/e2eSpec'
import {
  checkWidget,
  holdChallenge,
  openChallenge,
  RECAPTCHA_NOTICE,
  releaseChallenge,
  requireUnanswered,
  signUpPastWidget,
  whileHeld,
  widgetRegions,
  widgetText,
  withCaptcha
} from '../../../rigs/captcha'
import {
  CHALLENGE_TITLE_SELECTOR,
  closeChallenge
} from '../../../rigs/challengeModal'

export default defineHarness({
  id: 'accounts/captcha/recaptcha',
  title: 'Signing up through reCAPTCHA',
  kind: 'e2e',
  covers: [
    'src/components/scenes/LoginScene.tsx',
    'src/actions/LoginActions.tsx',
    'src/components/scenes/CreateWalletSelectCryptoScene.tsx',
    // edge-login-ui-rn's version decides the challenge's modal:
    'package.json',
    'e2e/fixtures/stack/captcha.json'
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
    async 'shown-and-passes'(ctx) {
      const credentials = ctx.newCredentials()

      await withCaptcha(ctx, 'recaptcha', async () => {
        const { to: since } = await ctx.stack.control.serverLog('login', 'end')
        // The page closes the moment it is solved. Held open, it shows the
        // widget checked:
        const held = await holdChallenge(ctx, 'recaptcha', 'recaptcha')
        await openChallenge(ctx, 'phone')
        await ctx.checkpoint('widget', {
          on: 'phone',
          expect: [
            { text: CHALLENGE_TITLE_SELECTOR },
            { text: widgetText('recaptcha') }
          ],
          golden: {
            pointRegions: await widgetRegions(ctx, 'recaptcha', 'phone'),
            mask: [{ text: RECAPTCHA_NOTICE }]
          }
        })
        await checkWidget(ctx, 'recaptcha', 'phone')
        await whileHeld(ctx, 'recaptcha', since, async () => {
          await ctx.checkpoint('checked', {
            on: 'phone',
            expect: [
              { text: CHALLENGE_TITLE_SELECTOR },
              { text: widgetText('recaptcha') }
            ],
            golden: {
              pointRegions: await widgetRegions(ctx, 'recaptcha', 'phone'),
              mask: [{ text: RECAPTCHA_NOTICE }]
            }
          })
          await requireUnanswered(ctx, since)
          await closeChallenge(ctx, 'phone')
        })
        await releaseChallenge(ctx, 'recaptcha', held)

        // The account is made through a challenge as hard as any other:
        await signUpPastWidget(ctx, 'recaptcha', credentials, 'phone')
        await ctx.checkpoint('home', {
          on: 'phone',
          expect: [{ text: 'Buy Crypto' }, { text: '^Assets$' }]
        })
      })
    }
  }
})
