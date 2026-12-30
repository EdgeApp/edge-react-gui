import { defineHarness } from '../../../core/e2eSpec'
import { cleanUp } from '../../../rigs/cleanUp'
import {
  openShortcut,
  SAVE_2FA_SHORTCUT,
  waitForUninstallArticle
} from '../../../rigs/homeScreen'
import { launchCleared } from '../../../rigs/launch'

/**
 * The shortcut that warns before Edge is uninstalled, on the phone's own home
 * screen. The phones are shared, so nothing is pictured there, and the run
 * ends on the home screen.
 */
export default defineHarness({
  id: 'navigation/home/quickAction',
  title:
    'Holding the app’s icon offers "Save 2FA First!", which opens the support article on uninstalling',
  kind: 'e2e',
  covers: [
    'src/components/services/QuickActionsManager.tsx',
    'src/theme/edgeConfig.ts',
    'e2e/rigs/homeScreen.ts'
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
  world: 'fixture',
  fixtures: ['hello'],
  apps: ['edge-ios', 'edge-android'],
  minutes: 3,
  scenarios: {
    async saveTwoFactor(ctx) {
      // The app registers its shortcuts as it starts:
      await launchCleared(ctx, 'phone')
      let passed = false
      try {
        await openShortcut(ctx, SAVE_2FA_SHORTCUT, 'phone')
        await waitForUninstallArticle(ctx, 'phone')
        passed = true
      } finally {
        await cleanUp(ctx, passed, [
          async () => {
            await ctx.device('phone').pressKey({ key: 'Home' })
          }
        ])
      }
    }
  }
})
