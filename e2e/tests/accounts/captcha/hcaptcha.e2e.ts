import { defineHarness } from '../../../core/e2eSpec'
import {
  checkWidget,
  holdChallenge,
  openChallenge,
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
  id: 'accounts/captcha/hcaptcha',
  title: 'Signing up through hCaptcha',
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

      await withCaptcha(ctx, 'hcaptcha', async () => {
        const { to: since } = await ctx.stack.control.serverLog('login', 'end')
        // The page closes the moment it is solved. Held open, it shows the
        // widget checked:
        const held = await holdChallenge(ctx, 'hcaptcha', 'hcaptcha')
        await openChallenge(ctx, 'phone')
        await ctx.checkpoint('widget', {
          on: 'phone',
          expect: [
            { text: CHALLENGE_TITLE_SELECTOR },
            { text: widgetText('hcaptcha') }
          ],
          golden: {
            pointRegions: await widgetRegions(ctx, 'hcaptcha', 'phone')
          }
        })
        await checkWidget(ctx, 'hcaptcha', 'phone')
        await whileHeld(ctx, 'hcaptcha', since, async () => {
          await ctx.checkpoint('checked', {
            on: 'phone',
            expect: [
              { text: CHALLENGE_TITLE_SELECTOR },
              { text: widgetText('hcaptcha') }
            ],
            golden: {
              pointRegions: await widgetRegions(ctx, 'hcaptcha', 'phone')
            }
          })
          await requireUnanswered(ctx, since)
          await closeChallenge(ctx, 'phone')
        })
        await releaseChallenge(ctx, 'hcaptcha', held)

        // The account is made through a challenge as hard as any other:
        await signUpPastWidget(ctx, 'hcaptcha', credentials, 'phone')
        await ctx.checkpoint('home', {
          on: 'phone',
          expect: [{ text: 'Buy Crypto' }, { text: '^Assets$' }]
        })
      })
    }
  }
})
