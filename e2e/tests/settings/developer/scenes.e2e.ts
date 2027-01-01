import { defineHarness } from '../../../core/e2eSpec'
import { CHECK_BUDGET_USD } from '../../../rigs/aiCheck'
import {
  DEBUG,
  pickTheme,
  requireInSection,
  requireTheme,
  turnDeveloperOn
} from '../../../rigs/developer'
import { cliCreateForPhone, cliRequirePlugins } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { relaunchPastSurvey } from '../../../rigs/savedAccounts'
import { openSettingsRow } from '../../../rigs/settings'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'

const WALLET = 'Debug Bitcoin'

/**
 * What Developer Mode adds to Settings: the theme and the Debug scene. The
 * scene lists a wallet's addresses, so it is read and never pictured. Its logs
 * are not read: a fresh install may have no activity yet, and the other log
 * says what the account is.
 */
export default defineHarness({
  id: 'settings/developer/scenes',
  title:
    'Developer Mode picks a theme that a restart keeps, and its Debug scene shows servers and a wallet dump, and opens its logs',
  kind: 'e2e',
  covers: [
    'src/actions/DeviceSettingsActions.ts',
    'src/app.ts',
    'src/components/modals/RadioListModal.tsx',
    'src/components/scenes/DebugScene.tsx',
    'src/components/scenes/SettingsScene.tsx',
    'src/components/services/ThemeContext.ts',
    'e2e/rigs/developer.ts',
    'e2e/rigs/settings.ts'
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
  minutes: 8,
  scenarios: {
    async debugAndTheme(ctx) {
      const device = ctx.device('phone')
      const looksLight = {
        on: 'phone',
        compare: 'ai',
        prompt:
          'A settings screen of a wallet app in a light theme: dark text on a white or pale background',
        budgetUsd: CHECK_BUDGET_USD
      } as const
      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, ['bitcoin'])
      await cliCreateForPhone(ctx, 'wallet:bitcoin', WALLET)
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone')

      await turnDeveloperOn(ctx, 'phone')
      await pickTheme(ctx, 'Light', 'phone')
      await ctx.checkpoint('light-theme', looksLight)

      await relaunchPastSurvey(ctx, account, 'phone')
      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone')
      // The row says what was stored, and the app draws its theme from that in a
      // step of its own as it starts:
      await ctx.checkpoint('light-after-restart', looksLight)
      await requireTheme(ctx, 'Light', 'phone')

      await openSettingsRow(device, DEBUG)
      await requireInSection(
        ctx,
        'Nodes & Servers',
        { wallet: WALLET, text: 'Active Servers' },
        'phone'
      )
      await requireInSection(
        ctx,
        'Engine dataDump',
        { wallet: WALLET, text: 'wallet:bitcoin' },
        'phone'
      )
      await requireInSection(
        ctx,
        'Info/Activity Logs',
        // Its header has the words of the logs inside it, and not this button's:
        { text: 'Refresh' },
        'phone'
      )
      await ctx.checkpoint('debug-scene', { on: 'phone', screenshot: false })
    }
  }
})
