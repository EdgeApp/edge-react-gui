import { ELEMENT_TIMEOUT_MS } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import { challengeLog, waitForSolved, withCaptcha } from '../../../rigs/captcha'
import { acceptUsername, typeUsername } from '../../../rigs/credentials'
import { launchCleared } from '../../../rigs/launch'
import { finishSignUp, landOnHome, openSignUp } from '../../../rigs/signUp'

export default defineHarness({
  id: 'accounts/captcha/altcha',
  title: 'Signing up through an Altcha challenge',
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
    async solved(ctx) {
      const device = ctx.device('phone')
      const { username, password, pin } = ctx.newCredentials()

      await withCaptcha(ctx, 'altcha', async () => {
        await launchCleared(ctx, 'phone')
        const { to: since } = await ctx.stack.control.serverLog('login', 'end')

        // The challenge opens over the username scene and solves itself, in
        // anything from no time to a few seconds. No step can count on seeing
        // it, so the server's log proves it and the recording shows it:
        await ctx.recordScreen('phone', 'altcha-solved', async () => {
          await openSignUp(ctx, 'phone')
          await waitForSolved(ctx, 'altcha', since, 'phone')
          await typeUsername(ctx, username, 'phone')
          await device.assertVisible({
            text: 'Username available',
            timeout: ELEMENT_TIMEOUT_MS
          })
        })

        // The one solved challenge covers the username check:
        const challenges = await challengeLog(ctx, since)
        ctx.log(`challenges: ${JSON.stringify(challenges)}`)
        const [first] = challenges
        if (
          challenges.length !== 1 ||
          first.loads !== 1 ||
          first.answers.join() !== '200'
        ) {
          throw new CheckpointFailure(
            `The sign-up did not meet one challenge, loaded once and answered once with 200: ${JSON.stringify(
              challenges
            )}`
          )
        }

        await acceptUsername(ctx, username, 'phone')
        await finishSignUp(ctx, { password, pin }, 'phone')
        await landOnHome(ctx, 'phone')
        await ctx.checkpoint('home', {
          on: 'phone',
          expect: [{ text: 'Buy Crypto' }, { text: '^Assets$' }]
        })
      })
    }
  }
})
