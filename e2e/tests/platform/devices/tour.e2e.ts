import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  cliLogout,
  cliRequirePlugins,
  cliSignIn,
  cliWalletNames
} from '../../../rigs/edgeCli'
import { navigationBarRegions } from '../../../rigs/goldenMasks'
import { launchCleared } from '../../../rigs/launch'
import { SIGN_IN_TEXT, signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets, scrollToEnd } from '../../../rigs/navigation'
import {
  openSettings,
  openSideMenu,
  SETTINGS_SCROLL_MS
} from '../../../rigs/sideMenu'
import { closeRow, openRowActions, sendActions } from '../../../rigs/walletList'

/** A row near the bottom of Settings, below the first screen on any phone. */
const LAST_SETTINGS_ROW = { text: 'Clear Logs' }

/** The world's wallets, as the app's wallet list and the CLI both name them. */
const WALLETS = ['My Bitcoin', 'My Ethereum']

/**
 * The sample test that proves the framework: every device tool once, and the
 * checkout's own CLI, on the hello world. It asserts no balance or fiat value.
 */
export default defineHarness({
  id: 'platform/devices/tour',
  title:
    "A tour of every device tool on the wallet list and Settings, and of the checkout's CLI",
  kind: 'e2e',
  covers: ['e2e/core/**', 'e2e/rigs/**', 'e2e/runner/edgeCli.ts', 'src/cli/**'],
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
  cli: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: 10,
  scenarios: {
    async tour(ctx) {
      // tapOn, inputText and pressKey, through the login rig:
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, ctx.account('user'), 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')

      await ctx.checkpoint('wallets-listed', {
        on: 'phone',
        expect: [
          ...WALLETS.map(text => ({ text })),
          { text: SIGN_IN_TEXT, absent: true }
        ],
        // This screen takes no golden image, since its rows show live
        // exchange rates and the notification cards below them change with
        // the account's age (the 2FA reminder appears 7 days after the
        // world's account was created):
        compare: 'ai',
        prompt:
          'A wallet list with a Bitcoin wallet named My Bitcoin and an Ethereum wallet below it, and no error message; notification cards may cover part of the list'
      })

      // The CLI, built from this checkout, signs in to the same account on
      // the same stack and lists the wallets the app shows, once the app has
      // shown them:
      await cliRequirePlugins(ctx, ['bitcoin', 'ethereum'])
      await cliSignIn(ctx, ctx.account('user'))
      const names = await cliWalletNames(ctx)
      for (const name of WALLETS) {
        if (!names.includes(name))
          throw new CheckpointFailure(
            `edge-cli lists ${JSON.stringify(names)}, without ${name}`
          )
      }
      await cliLogout(ctx)

      // swipe and waitForAnimationToEnd, recorded:
      await ctx.recordScreen('phone', 'tour-swipe', async () => {
        await openRowActions(ctx, 'My Bitcoin', 'BTC', 'phone')
        await ctx.checkpoint('wallet-row-actions', {
          on: 'phone',
          expect: sendActions('My Bitcoin', 'BTC')
        })
        await closeRow(ctx, 'My Bitcoin', 'BTC', 'phone')
      })

      // The live stream, while the side menu opens:
      await ctx.streamScreen(
        'phone',
        'tour-stream',
        { seconds: 5 },
        async () => {
          await openSideMenu(ctx, 'phone')
        }
      )

      // scrollUntilVisible and scroll:
      await openSettings(ctx, 'phone')
      const device = ctx.device('phone')
      await device.scrollUntilVisible({
        element: LAST_SETTINGS_ROW,
        direction: 'DOWN',
        timeout: SETTINGS_SCROLL_MS
      })
      // Where that stops varies by a few points each run; the golden needs
      // the list at rest at its end. The tour's only golden is this screen,
      // signed in and showing no prices from the live rates servers:
      await scrollToEnd(ctx, 'phone')
      await ctx.checkpoint('settings-scrolled', {
        on: 'phone',
        expect: [LAST_SETTINGS_ROW],
        // The harness leaves the status bar out of every golden. Android's
        // navigation bar is the phone's own too, and moves by some pixels:
        golden: { pointRegions: await navigationBarRegions(ctx, 'phone') }
      })
      await device.scroll({ direction: 'UP' })

      // back to the wallet list: the system back on Android, the header's
      // chevron on an iPhone:
      await goBack(ctx, 'phone')
      await ctx.checkpoint('back-home', {
        on: 'phone',
        compare: 'ai',
        prompt: 'The wallet list is on screen again'
      })
    }
  }
})
