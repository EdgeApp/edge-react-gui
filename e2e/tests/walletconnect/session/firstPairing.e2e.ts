import { defineHarness } from '../../../core/e2eSpec'
import { cliWalletChanges } from '../../../rigs/edgeCli'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { outlast } from '../../../rigs/outlast'
import {
  launchOnServedKeys,
  pairFirstTime,
  PICKER_TITLE,
  PROJECT_ID_SECRET,
  withProjectId
} from '../../../rigs/walletConnect'

const WALLET = 'Dapp Wallet'

/** Longer than the 10 s after which the relay drops a client that is idle. */
const IDLE_MS = 20000

/**
 * The first WalletConnect pairing of an app that has been open for a while,
 * with one link. It fails most of the time today, in the app or in the
 * WalletConnect library (`FIRST_PAIRING_ISSUE` in core/appLinks.ts). The
 * scenario stays strict, in a lane of its own whose note says so, until that is
 * fixed.
 */
export default defineHarness({
  id: 'walletconnect/session/firstPairing',
  title: 'The first dapp link opens the wallet picker in an app that was idle',
  kind: 'e2e',
  covers: [
    'src/components/services/WalletConnectService.tsx',
    'src/hooks/useWalletConnect.tsx',
    'src/components/scenes/WcConnectionsScene.tsx',
    'e2e/rigs/dapp.ts',
    'e2e/rigs/walletConnect.ts'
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
  browser: true,
  secrets: [PROJECT_ID_SECRET],
  apps: ['edge-ios', 'edge-android'],
  minutes: 6,
  scenarios: {
    async afterIdle(ctx) {
      const account = await ctx.freshAccount()
      await cliWalletChanges(ctx).create('wallet:ethereum', WALLET)
      await withProjectId(ctx, async () => {
        await launchOnServedKeys(ctx, 'phone')
        await signInWithPassword(ctx, account, 'phone')
        await dismissModals(ctx, 'phone')
        await openAssets(ctx, 'phone')
        await outlast(ctx, { text: WALLET }, IDLE_MS, 'phone')
        await pairFirstTime(ctx, WALLET, 'phone')
        await ctx.checkpoint('wallet-picker', {
          on: 'phone',
          expect: [{ text: PICKER_TITLE }, { text: WALLET }]
        })
      })
    }
  }
})
