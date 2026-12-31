import type { EdgeE2eContext } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import { BlockedError, HarnessError } from '../../../core/result'
import { openHelp } from '../../../rigs/help'
import { launchCleared } from '../../../rigs/launch'
import { openPasswordSignIn, signInWithPassword } from '../../../rigs/login'
import { dismissModals, dismissSurvey } from '../../../rigs/modals'
import {
  outlastSceneSave,
  relaunchToPin,
  typePin
} from '../../../rigs/savedAccounts'
import { tapFirm } from '../../../rigs/tap'

/** What Help says of the build the runner put on the phone. */
function buildLine(ctx: EdgeE2eContext): string {
  const { name, buildNumber } = ctx.build('phone')
  if (buildNumber == null) {
    throw new BlockedError(`Mason has no build number for the build ${name}`)
  }
  return `Build ${buildNumber}`
}

/**
 * A build installed over another keeps the app's data. By default both are
 * the run's own build; `--build app=<old> --build upgrade=<new>` tries a real
 * upgrade between two commits.
 */
export default defineHarness({
  id: 'platform/install/upgrade',
  title: 'A build installed over another keeps the account and its settings',
  kind: 'e2e',
  covers: [
    'e2e/rigs/help.ts',
    'e2e/runner/appFile.ts',
    'e2e/runner/namedBuilds.ts',
    'e2e/runner/run.ts',
    'e2e/tests/platform/install/**'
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
  fixtures: ['hello'],
  builds: { app: 'run', upgrade: 'run' },
  apps: ['edge-ios', 'edge-android'],
  minutes: 10,
  scenarios: {
    async keepsAccount(ctx) {
      const user = ctx.account('user')
      if (user.pin == null)
        throw new HarnessError('The world gives user no PIN')
      await launchCleared(ctx, 'phone')
      await openPasswordSignIn(ctx, 'phone')
      const oldLine = buildLine(ctx)
      await openHelp(ctx, oldLine, 'phone')
      await ctx.checkpoint('old-build', {
        on: 'phone',
        expect: [{ text: oldLine }]
      })

      // The tab the next login opens is saved on the phone alone, and a fresh
      // install opens Home. The tab goes by its whole label, since `openAssets`
      // may tap Home's "View Assets", which saves nothing:
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, user, 'phone')
      await dismissModals(ctx, 'phone')
      await tapFirm(ctx.device('phone'), { text: '^Assets$' })
      await outlastSceneSave(ctx, { text: 'My Bitcoin' }, 'phone')

      await ctx.installOver('upgrade', 'phone')

      // Only the login saved on the phone makes the app ask for a PIN:
      await relaunchToPin(ctx, user.username, 'phone')
      await ctx.checkpoint('kept-login', {
        on: 'phone',
        expect: [{ text: user.username }, { text: 'Exit PIN' }]
      })
      const newLine = buildLine(ctx)
      await openHelp(ctx, newLine, 'phone')
      await ctx.checkpoint('new-build', {
        on: 'phone',
        expect: [{ text: newLine }]
      })

      await relaunchToPin(ctx, user.username, 'phone')
      await typePin(ctx, user.pin, 'phone')
      // The install's second login, where an iPhone shows the survey:
      await dismissSurvey(ctx, 'phone')
      await ctx.checkpoint('kept-tab', {
        on: 'phone',
        expect: [{ text: 'My Bitcoin' }, { text: 'My Ethereum' }]
      })
    }
  }
})
