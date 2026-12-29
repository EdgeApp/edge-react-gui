import { defineHarness } from '../../../core/e2eSpec'
import { launchCleared, WELCOME_TEXT } from '../../../rigs/launch'

/**
 * Cases: C310 (launch), C311 (relaunch).
 *
 * Ported from `maestro/02-launch-login/C310-launch-no-crash.yaml` (C310,
 * "Launch Edge without crashing"), which is `launch`, and
 * `maestro/02-launch-login/C311-relaunch-no-crash.yaml` (C311, "Verify
 * you're able to Re-Launch/Open App"), which is `relaunch`.
 *
 * Neither scenario signs in, so the spec is a `fixture` one that restores no
 * world: the other two kinds need the CLI, which nothing here calls.
 * `launchCleared`
 * is the Maestro `launch-cleared.yaml` and `launch.yaml` both: it kills the
 * app, launches it and waits for the welcome screen. It never clears the
 * app's state, since the runner cleared it before pointing it at the stack.
 * The flows' `assertNotVisible: 'Oops!'` is one of every checkpoint's
 * invariants, along with the app being in front.
 */
export default defineHarness({
  id: 'app/launch/noCrash',
  title: 'The app launches, and relaunches after going home, without crashing',
  kind: 'e2e',
  covers: [
    'src/app.ts',
    'src/components/App.tsx',
    'src/components/Main.tsx',
    'src/components/scenes/GettingStartedScene.tsx'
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
  apps: ['edge-ios', 'edge-android'],
  minutes: 5,
  scenarios: {
    // C310: a fresh install opens to the welcome screen.
    async launch(ctx) {
      await launchCleared(ctx, 'phone')
      await ctx.checkpoint('welcome', {
        on: 'phone',
        expect: [{ text: WELCOME_TEXT }]
      })
    },

    // C311: the app, sent to the background, opens again.
    async relaunch(ctx) {
      const device = ctx.device('phone')

      await launchCleared(ctx, 'phone')
      await ctx.checkpoint('welcome', {
        on: 'phone',
        expect: [{ text: WELCOME_TEXT }]
      })

      // The phone's own home screen, with the app behind it:
      await device.pressKey({ key: 'Home' })
      await device.assertNotVisible({ text: WELCOME_TEXT })

      await launchCleared(ctx, 'phone')
      await ctx.checkpoint('welcome-again', {
        on: 'phone',
        expect: [{ text: WELCOME_TEXT }]
      })

      // The flow ends by stopping the app:
      await device.killApp({ appId: ctx.app('phone') })
    }
  }
})
