import { defineHarness } from '../../../core/e2eSpec'
import { launchCleared } from '../../../rigs/launch'
import { SIGN_IN_TEXT, signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'

/**
 * Fixed prices for the golden, so the rows draw the same figures each run:
 * one bitcoin is $10,000 and one ether $2,500.
 */
const FIXED_RATES = {
  default: 10000,
  overrides: [{ rate: 2500, pluginId: 'ethereum', tokenId: null }]
}

/**
 * The larger iPhone (class `ios-phone-plus`, an iPhone 15 Plus): a test
 * that asks for it runs on it, and no other test does. The starting point
 * for large-screen checks.
 */
export default defineHarness({
  id: 'platform/devices/largePhone',
  title: 'The wallet list on the larger iPhone',
  kind: 'e2e',
  covers: [
    'e2e/runner/classes.json',
    'e2e/core/e2eSpec.ts',
    'src/components/scenes/WalletListScene.tsx'
  ],
  surfaces: {
    'ios-app': {
      devices: [
        {
          role: 'phone',
          needs: { class: 'ios-phone-plus' },
          simulator: 'never'
        }
      ]
    }
  },
  stack: 'isolated',
  fixtures: ['hello'],
  apps: ['edge-ios'],
  minutes: 5,
  scenarios: {
    async walletList(ctx) {
      const { control } = ctx.stack
      await control.setFixedRates(FIXED_RATES)
      try {
        await launchCleared(ctx, 'phone')
        await signInWithPassword(ctx, ctx.account('user'), 'phone')
        await dismissModals(ctx, 'phone')
        await openAssets(ctx, 'phone')
        await ctx.device('phone').waitForAnimationToEnd({ timeout: 5000 })
        // Its own golden, keyed by the class (…-ios-phone-plus-ios<major>),
        // so it is never compared with an iPhone 15's:
        await ctx.checkpoint('wallet-list', {
          on: 'phone',
          expect: [
            { text: 'My Bitcoin' },
            { text: 'My Ethereum' },
            { text: '$10,000' },
            { text: '$2,500' },
            { text: SIGN_IN_TEXT, absent: true }
          ],
          golden: {
            maxDifferingPercent: 0.5,
            reason:
              'each row’s sync indicator can still be turning when the screen is taken'
          }
        })
      } finally {
        await control.setFixedRates(null)
      }
    }
  }
})
