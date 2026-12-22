import { asArray, asBoolean, asObject, asString } from 'cleaners'

import type { EdgeE2eContext } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  challengeLog,
  checkWidget,
  holdChallenge,
  openChallenge,
  PROCAPTCHA_NOTICE,
  PROCAPTCHA_REFUSAL,
  releaseChallenge,
  requireUnanswered,
  signUpPastWidget,
  tapRefusedWidget,
  tapWidget,
  waitForChallenge,
  waitForProcaptcha,
  whileHeld,
  widgetRegions,
  widgetText,
  withCaptcha
} from '../../../rigs/captcha'
import {
  CHALLENGE_TITLE_SELECTOR,
  closeChallenge
} from '../../../rigs/challengeModal'
import { typeUsername } from '../../../rigs/credentials'
import { cliOk } from '../../../rigs/edgeCli'

export default defineHarness({
  id: 'accounts/captcha/procaptcha',
  title: 'Signing up through Procaptcha, and being refused by it',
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
  minutes: { passes: 4, fails: 3 },
  scenarios: {
    async passes(ctx) {
      const credentials = ctx.newCredentials()

      await withCaptcha(ctx, 'procaptcha-pass', async () => {
        const { to: since } = await ctx.stack.control.serverLog('login', 'end')
        // The page closes the moment it is solved. Held open, it shows the
        // widget checked:
        const held = await holdChallenge(ctx, 'procaptcha-pass', 'procaptcha')
        await openChallenge(ctx, 'phone')
        // Its label is up before the widget has loaded, and the golden is of
        // the loaded widget:
        await waitForProcaptcha(ctx, 'phone')
        await ctx.checkpoint('widget', {
          on: 'phone',
          expect: [
            { text: CHALLENGE_TITLE_SELECTOR },
            { text: widgetText('procaptcha') }
          ],
          golden: {
            pointRegions: await widgetRegions(ctx, 'procaptcha', 'phone'),
            mask: [{ text: PROCAPTCHA_NOTICE }]
          }
        })
        await checkWidget(ctx, 'procaptcha', 'phone')
        await whileHeld(ctx, 'procaptcha', since, 'phone', async () => {
          await ctx.checkpoint('checked', {
            on: 'phone',
            expect: [
              { text: CHALLENGE_TITLE_SELECTOR },
              { text: widgetText('procaptcha') }
            ],
            golden: {
              pointRegions: await widgetRegions(ctx, 'procaptcha', 'phone'),
              mask: [{ text: PROCAPTCHA_NOTICE }]
            }
          })
        })
        await releaseChallenge(ctx, 'procaptcha-pass', held)

        // The account is made through a challenge as hard as any other:
        await signUpPastWidget(ctx, 'procaptcha', credentials, 'phone')
        await ctx.checkpoint('home', {
          on: 'phone',
          expect: [{ text: 'Buy Crypto' }, { text: '^Assets$' }]
        })
      })
    },

    /**
     * What the user sees when a provider refuses them is the provider's
     * widget alone. The login server's page and the app show no error and
     * offer no retry of their own (EdgeApp/edge-login-server#208), so this
     * looks for neither. In their place it checks what is there: Prosopo's
     * own message, a second tap and a second challenge, none of them passed;
     * "Incorrect solution" once the challenge is closed; and no new account.
     */
    async fails(ctx) {
      const { username } = ctx.newCredentials()
      const accounts = await accountIds(ctx)

      await withCaptcha(ctx, 'procaptcha-fail', async () => {
        const { to: since } = await ctx.stack.control.serverLog('login', 'end')
        await openChallenge(ctx, 'phone')
        await ctx.checkpoint('widget', {
          on: 'phone',
          expect: [
            { text: CHALLENGE_TITLE_SELECTOR },
            { text: widgetText('procaptcha') }
          ]
        })
        await tapWidget(ctx, 'procaptcha', 'phone')
        await ctx.checkpoint('failed', {
          on: 'phone',
          expect: [
            { text: PROCAPTCHA_REFUSAL },
            { text: CHALLENGE_TITLE_SELECTOR }
          ]
        })
        await requireUnanswered(ctx, since)

        // The first refusal is still on screen, so the rig sees to it that
        // the widget takes this tap:
        await tapRefusedWidget(ctx, 'phone')
        await ctx.checkpoint('failed-again', {
          on: 'phone',
          expect: [
            { text: PROCAPTCHA_REFUSAL },
            { text: CHALLENGE_TITLE_SELECTOR }
          ]
        })
        await requireUnanswered(ctx, since)

        // Another attempt meets another challenge:
        await closeChallenge(ctx, 'phone')
        await typeUsername(ctx, username, 'phone')
        await waitForChallenge(ctx, 'phone')
        await tapWidget(ctx, 'procaptcha', 'phone')
        await ctx.checkpoint('second-challenge', {
          on: 'phone',
          expect: [
            { text: PROCAPTCHA_REFUSAL },
            { text: CHALLENGE_TITLE_SELECTOR }
          ]
        })
        await closeChallenge(ctx, 'phone')
        await ctx.checkpoint('refused', {
          on: 'phone',
          expect: [
            { text: 'Incorrect solution' },
            { text: 'Username available', absent: true }
          ]
        })
        const challenges = await challengeLog(ctx, since)
        ctx.log(`challenges: ${JSON.stringify(challenges)}`)
        if (challenges.length < 2) {
          throw new CheckpointFailure('The second attempt met no new challenge')
        }
        if (challenges.some(({ answers }) => answers.length > 0)) {
          throw new CheckpointFailure(
            'The login server got an answer to a refused challenge'
          )
        }
      })

      // The login server stores a hash of the name, so the documents' ids
      // are what tells a new account:
      const left = await accountIds(ctx)
      if (left.join() !== accounts.join()) {
        throw new CheckpointFailure(
          `login-logins held ${accounts.length} accounts and now holds ${left.length}, not the same ones`
        )
      }
      ctx.log(`login-logins: the same ${left.length} accounts`)
      const { available } = await cliOk(
        ctx,
        ['username-available', `--username=${username}`],
        asObject({ available: asBoolean })
      )
      if (!available) {
        throw new CheckpointFailure('An account holds the refused username')
      }
    }
  }
})

/** A reply's documents, of which only the ids are read. */
const asIds = asArray(asObject({ _id: asString }))

/** The ids of every account the login server holds, in order. */
async function accountIds(ctx: EdgeE2eContext): Promise<string[]> {
  const logins = await ctx.stack.control.find('login-logins', {
    _id: { $gt: null }
  })
  return asIds(logins)
    .map(({ _id }) => _id)
    .sort()
}
