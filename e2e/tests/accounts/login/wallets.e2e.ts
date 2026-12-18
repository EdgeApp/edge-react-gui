import { defineHarness } from '../../../core/e2eSpec'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'

export default defineHarness({
  id: 'accounts/login/wallets',
  title: 'A fixture account signs in on a stack and sees its wallets',
  kind: 'e2e',
  covers: [
    'src/components/scenes/WalletListScene.tsx',
    'src/components/scenes/LoginScene.tsx',
    'src/util/e2eStack.ts'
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
  apps: ['edge-ios', 'edge-android'],
  minutes: 5,
  scenarios: {
    // No balance or fiat value: the wallets sync against public chains,
    // whose answers are not this test's to fix.
    async hello(ctx) {
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, ctx.account('user'), 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await ctx.checkpoint('wallets-listed', {
        on: 'phone',
        expect: [{ text: 'My Bitcoin' }, { text: 'My Ethereum' }]
      })
    }
  }
})
