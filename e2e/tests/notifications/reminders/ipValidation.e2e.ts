import { ELEMENT_TIMEOUT_MS, frontAppOf } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { pickUsername } from '../../../rigs/credentials'
import { launchCleared } from '../../../rigs/launch'
import { dismissSurvey, dismissWeb3Offer } from '../../../rigs/modals'
import { pollUntil } from '../../../rigs/pollUntil'
import { relaunchToPin, typePin } from '../../../rigs/savedAccounts'
import { finishSignUp, landOnHome, openSignUp } from '../../../rigs/signUp'
import { tapFirm } from '../../../rigs/tap'

/** The reminder card's `testID` (`NotificationView.tsx`). */
const CARD_ID = 'notifIp2Fa'

/** How long the phone's browser may take to come in front of the app. */
const BROWSER_MS = 30000

/** The pause between two looks at which app is in front. */
const BROWSER_POLL_MS = 1000

/** How many times the app is killed, launched and signed in to by PIN. */
const RELAUNCHES = 5

/** Home without the reminder card. */
const NO_CARD = [{ text: 'Buy Crypto' }, { id: CARD_ID, absent: true }]

/**
 * Case: C000015.
 *
 * Ported from maestro/12-notifications/C000015-ip-validation-reminder.yaml
 * ("IP Validation Reminder Notification"). As there, the account is made in
 * the app, since a guest account gets no such card. That flow then read the
 * support article's title in the phone's browser; this one checks only that
 * another app came in front, since the article is a page on the public web
 * that no stack serves and whose browser may put its own screens first.
 */
export default defineHarness({
  id: 'notifications/reminders/ipValidation',
  title:
    'A new account gets the IP validation reminder card once, and a tap on it opens its article',
  kind: 'e2e',
  covers: [
    'src/components/notification/NotificationView.tsx',
    'src/components/notification/NotificationCard.tsx',
    'src/components/services/NotificationService.ts',
    'src/actions/LocalSettingsActions.ts',
    'src/util/WebUtils.ts'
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
  minutes: 10,
  scenarios: {
    async shownOnce(ctx) {
      const device = ctx.device('phone')
      const app = ctx.app('phone')
      const { username, password, pin } = ctx.newCredentials()

      await launchCleared(ctx, 'phone')
      await openSignUp(ctx, 'phone')
      await pickUsername(ctx, username, 'phone')
      await finishSignUp(ctx, { password, pin }, 'phone')
      await landOnHome(ctx, 'phone')

      // The card comes on its own schedule, and slides in:
      await device.assertVisible({ id: CARD_ID, timeout: ELEMENT_TIMEOUT_MS })
      await device.waitForAnimationToEnd({})
      await ctx.checkpoint('reminder-shown', {
        on: 'phone',
        expect: [{ id: CARD_ID }]
      })

      // A tap hides the card for good and hands its article to the phone's
      // browser, which comes in front of the app:
      await tapFirm(device, { id: CARD_ID })
      const browser = await pollUntil(
        async () => (await frontAppOf(device)) ?? 'no app',
        front => (front !== app && front !== 'no app' ? front : undefined),
        {
          timeoutMs: BROWSER_MS,
          intervalMs: BROWSER_POLL_MS,
          failure: front =>
            `no other app came in front within ${
              BROWSER_MS / 1000
            } s of the tap on the reminder card: ${front} is in front`
        }
      )
      ctx.log(`the reminder card's article opened in ${browser}`)

      // Back to the app as it was left, still signed in:
      await device.launchApp({ appId: app, stopApp: false })
      await device.assertVisible({
        text: 'Buy Crypto',
        timeout: ELEMENT_TIMEOUT_MS
      })
      await ctx.checkpoint('gone-after-tap', { on: 'phone', expect: NO_CARD })

      // It stays gone over new launches. The survey and the web3 offer are
      // each waited for before the look at Home, which also gives the card
      // the time it took to come the first time:
      for (let launch = 1; launch <= RELAUNCHES; ++launch) {
        await relaunchToPin(ctx, username, 'phone')
        await typePin(ctx, pin, 'phone')
        await dismissSurvey(ctx, 'phone')
        await dismissWeb3Offer(ctx, 'phone')
        await device.assertVisible({
          text: 'Buy Crypto',
          timeout: ELEMENT_TIMEOUT_MS
        })
        await ctx.checkpoint(`gone-after-launch-${launch}`, {
          on: 'phone',
          expect: NO_CARD
        })
      }
    }
  }
})
