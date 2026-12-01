import { defineSpec } from '../../../core/e2eSpec'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'

export default defineSpec({
  id: 'accounts/login/wallets',
  title: 'A fixture account signs in on a stack and sees its wallets',
  covers: ['password login', 'wallet list after login'],
  surfaces: {
    'ios-app': { devices: [{ role: 'phone', class: 'ios-phone' }] },
    'android-app': { devices: [{ role: 'phone', class: 'android-phone' }] }
  },
  apps: ['edge-ios', 'edge-android'],
  worlds: ['hello'],
  minutes: 5,
  scenarios: {
    // No balance or fiat value: the wallets sync against public chains,
    // whose answers are not this test's to fix.
    async hello(ctx) {
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, ctx.account('user'), 'phone')
      await dismissModals(ctx, 'phone')
      await ctx.checkpoint('wallets-listed', {
        role: 'phone',
        expect: [{ text: 'My Bitcoin' }, { text: 'My Ethereum' }]
      })
    }
  }
})
