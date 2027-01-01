import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import { waitForCard } from '../../../rigs/hiddenBalances'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import {
  declineNotifications,
  dismissWeb3Offer,
  SURVEY_TITLE
} from '../../../rigs/modals'
import { relaunchByPin } from '../../../rigs/savedAccounts'
import {
  dismissOpenSurvey,
  requireNoSurvey,
  surveyShows
} from '../../../rigs/survey'

/**
 * The survey that asks where a user heard of the app. It comes once per
 * install, to an account that was not just made, on the first login that puts
 * up nothing else: the notifications sheet of an iPhone's first login puts it
 * off to the second. The scenario only dismisses it: an answer is the unit
 * test's (`src/__tests__/modals/SurveyModal.test.tsx`).
 */
export default defineHarness({
  id: 'accounts/login/survey',
  title:
    'The install survey comes to an existing account, and does not come again once it is dismissed',
  kind: 'e2e',
  covers: [
    'src/actions/DeviceSettingsActions.ts',
    'src/actions/LoginActions.tsx',
    'src/components/modals/SurveyModal.tsx',
    'e2e/rigs/hiddenBalances.ts',
    'e2e/rigs/survey.ts'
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
  cli: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: 6,
  scenarios: {
    async oncePerInstall(ctx) {
      const account = await ctx.freshAccount()
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await declineNotifications(ctx, 'phone')
      if (!(await surveyShows(ctx, 'phone'))) {
        await relaunchByPin(ctx, account, 'phone')
        if (!(await surveyShows(ctx, 'phone'))) {
          throw new CheckpointFailure(
            'The survey did not come at the first two logins of an install'
          )
        }
      }
      await ctx.checkpoint('survey', {
        on: 'phone',
        expect: [{ text: SURVEY_TITLE }]
      })
      await dismissOpenSurvey(ctx, 'phone')
      // A first login's own offer can come up once the survey has gone:
      await dismissWeb3Offer(ctx, 'phone')
      await waitForCard(ctx, 'Home', false, 'phone')

      await relaunchByPin(ctx, account, 'phone')
      await waitForCard(ctx, 'Home', false, 'phone')
      await requireNoSurvey(ctx, 'phone')
      await ctx.checkpoint('not-asked-again', {
        on: 'phone',
        expect: [{ text: SURVEY_TITLE, absent: true }]
      })
    }
  }
})
