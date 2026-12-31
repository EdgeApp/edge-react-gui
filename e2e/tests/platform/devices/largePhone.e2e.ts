import { defineHarness } from '../../../core/e2eSpec'
import { syncLineRegions } from '../../../rigs/goldenMasks'
import { launchCleared } from '../../../rigs/launch'
import { SIGN_IN_TEXT, signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { WALLET_PRICES } from '../../../rigs/prices'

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
    'e2e/runner/capabilities.ts',
    'e2e/runner/goldens.ts',
    'e2e/core/e2eSpec.ts',
    'e2e/core/validate.ts',
    'e2e/core/goldens.ts',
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
  world: 'fixture',
  fixtures: ['hello'],
  apps: ['edge-ios'],
  minutes: 5,
  scenarios: {
    async walletList(ctx) {
      const { control } = ctx.stack
      // Fixed prices, so the rows draw the same figures each run:
      await control.setFixedRates(WALLET_PRICES)
      try {
        await launchCleared(ctx, 'phone')
        await signInWithPassword(ctx, ctx.account('user'), 'phone')
        await dismissModals(ctx, 'phone')
        await openAssets(ctx, 'phone')
        // Its own golden, keyed by the class, model, size and OS major,
        // so it is never compared with an iPhone 15's. The notification
        // cards stacked above the tabs, and the count on the side menu's
        // badge, change with the account's age (the 2FA reminder appears 7
        // days after the world's account was created), so the golden
        // compares only the screen's top, which the card stack stays below:
        // the header, the balance card and the Bitcoin row, less the side
        // menu button and the line under the header that shows how far the
        // wallets have synced. The boxes in `regions` are in the Plus's
        // 1290×2796 pixels:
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
            regions: [
              { include: { x: 0, y: 0, width: 1290, height: 1400 } },
              { exclude: { x: 1140, y: 150, width: 150, height: 180 } }
            ],
            pointRegions: await syncLineRegions(ctx, 'phone'),
            maxDifferingPercent: 0.5,
            reason:
              'the Bitcoin row’s sync indicator can still be turning when the screen is taken'
          }
        })
      } finally {
        await control.setFixedRates(null)
      }
    }
  }
})
