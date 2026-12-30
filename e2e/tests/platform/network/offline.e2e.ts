import { defineHarness } from '../../../core/e2eSpec'
import { HarnessError } from '../../../core/result'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals, dismissSurvey } from '../../../rigs/modals'
import {
  closeNoInternet,
  PIN_NEEDS_NETWORK,
  requireSilence,
  restoreAndHear,
  waitForPinRefusal
} from '../../../rigs/offline'
import {
  exitPin,
  outlastSceneSave,
  relaunchToPin,
  requireNoBiometrics,
  signInAs,
  typePin
} from '../../../rigs/savedAccounts'
import { tapFirm } from '../../../rigs/tap'

const BITCOIN = 'My Bitcoin'
const ETHEREUM = 'My Ethereum'

/**
 * A phone that loses its network and gets it back. Mason's conditioner drops
 * all of the phone's traffic at the gateway, and the phone's own settings are
 * never touched: these phones are shared, and one that leaves airplane mode
 * joins whichever saved Wi-Fi it likes.
 *
 * "No Internet connection" is closed when it shows, and not waited for. The app
 * shows it when the phone has no network at all (`NetworkActivity.ts`). An
 * Android phone stays on its Wi-Fi during a cut, so it never comes there, and
 * an iPhone gives its Wi-Fi up after anything from 12 s to more than four
 * minutes.
 *
 * Sending is not checked: the app disables nothing in it without a network.
 */
export default defineHarness({
  id: 'platform/network/offline',
  title:
    'Without a network, PIN login says why it cannot, a password opens the account, and the app recovers',
  kind: 'e2e',
  covers: [
    'src/components/services/NetworkActivity.ts',
    'src/reducers/NetworkReducer.ts',
    'src/components/navigation/AlertDropdown.tsx',
    'src/components/scenes/LoginScene.tsx',
    'src/actions/LoginActions.tsx',
    'e2e/core/network.ts',
    'e2e/rigs/offline.ts'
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
  network: true,
  minutes: 9,
  scenarios: {
    async loginAndRecover(ctx) {
      const device = ctx.device('phone')
      const user = ctx.account('user')
      const { pin } = user
      if (pin == null) throw new HarnessError('The world gives user no PIN')
      const network = ctx.network('phone')
      const wallets = [{ text: BITCOIN }, { text: ETHEREUM }]

      // Leave Assets as the scene the next login opens:
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, user, 'phone')
      await dismissModals(ctx, 'phone')
      await tapFirm(device, { text: '^Assets$' })
      await outlastSceneSave(ctx, { text: BITCOIN }, 'phone')
      await ctx.checkpoint('online', { on: 'phone', expect: wallets })

      try {
        const cutAt = await network.cut()
        await relaunchToPin(ctx, user.username, 'phone')
        await requireNoBiometrics(ctx, 'phone')
        await typePin(ctx, pin, 'phone')
        const silentFrom = await waitForPinRefusal(ctx, cutAt, 'phone')
        await ctx.checkpoint('pin-refused', {
          on: 'phone',
          expect: [{ text: PIN_NEEDS_NETWORK }, { text: 'Exit PIN' }]
        })

        await exitPin(ctx, 'phone')
        await signInAs(ctx, user, 'phone')
        // This is the install's second login, where an iPhone shows the
        // survey:
        await dismissSurvey(ctx, 'phone')
        await closeNoInternet(ctx, 'phone')
        await requireSilence(ctx, silentFrom, 'phone')
        await ctx.checkpoint('signed-in-offline', {
          on: 'phone',
          expect: wallets
        })
        await requireSilence(ctx, silentFrom, 'phone')
        await restoreAndHear(ctx, 'phone')
      } finally {
        await network.restore()
      }

      await relaunchToPin(ctx, user.username, 'phone')
      await typePin(ctx, pin, 'phone')
      await ctx.checkpoint('back-online', { on: 'phone', expect: wallets })

      if (ctx.platform('phone') === 'ios') {
        const appId = ctx.app('phone')
        await network.proveReached(async () => {
          await device.killApp({ appId })
          await device.launchApp({ appId })
        })
      }
    }
  }
})
