import { DAPP_HOST } from '../../../core/appLinks'
import { defineHarness } from '../../../core/e2eSpec'
import {
  askForSignature,
  DAPP_NAME,
  requireDisconnected,
  requireSignedIn
} from '../../../rigs/dapp'
import { cliReceiveAddress, cliWalletChanges } from '../../../rigs/edgeCli'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { tapFirm } from '../../../rigs/tap'
import {
  confirmMessage,
  disconnectDapp,
  launchOnServedKeys,
  MONEY_ROWS,
  pairWithRetry,
  pickWallet,
  PROJECT_ID_SECRET,
  withProjectId
} from '../../../rigs/walletConnect'

const WALLET = 'Dapp Wallet'

/** The WalletConnect scene's button, and its list of sessions. */
const NEW_CONNECTION = 'New Connection'

/**
 * A WalletConnect session with a dapp in a shared Mason browser, from pairing
 * to disconnecting. The dapp gets one message signed, and its server checks
 * the signature. Nothing is ever sent from the account's wallet, which is empty.
 */
export default defineHarness({
  id: 'walletconnect/session/evm',
  title:
    'A dapp connects to an Ethereum wallet, gets a message signed, and is disconnected from the phone',
  kind: 'e2e',
  covers: [
    'src/components/services/WalletConnectService.tsx',
    'src/hooks/useWalletConnect.tsx',
    'src/components/scenes/WcConnectionsScene.tsx',
    'src/components/scenes/WcConnectScene.tsx',
    'src/components/scenes/WcDisconnectScene.tsx',
    'src/components/modals/WcSmartContractModal.tsx',
    'src/util/walletConnectSessionStore.ts',
    'e2e/core/browser.ts',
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
  minutes: 10,
  scenarios: {
    async connectSignDisconnect(ctx) {
      const device = ctx.device('phone')
      const account = await ctx.freshAccount()
      const walletId = await cliWalletChanges(ctx).create(
        'wallet:ethereum',
        WALLET
      )
      const address = await cliReceiveAddress(ctx, walletId)

      await withProjectId(ctx, async () => {
        await launchOnServedKeys(ctx, 'phone')
        await signInWithPassword(ctx, account, 'phone')
        await dismissModals(ctx, 'phone')

        await pairWithRetry(ctx, WALLET, 'phone')
        await pickWallet(ctx, WALLET, 'phone')
        await ctx.checkpoint('confirm-connection', {
          on: 'phone',
          expect: [
            { text: 'Confirm Connection' },
            { text: DAPP_NAME },
            { text: WALLET }
          ]
        })
        await tapFirm(device, { text: '^Connect$' })
        await ctx.checkpoint('connected', {
          on: 'phone',
          expect: [
            { text: NEW_CONNECTION },
            { text: DAPP_HOST },
            { text: WALLET }
          ]
        })

        await askForSignature(ctx)
        await ctx.checkpoint('sign-request', {
          on: 'phone',
          expect: [
            { text: 'Smart Contract Call' },
            { text: DAPP_NAME },
            ...MONEY_ROWS.map(text => ({ text: `^${text}$`, absent: true }))
          ]
        })
        await confirmMessage(ctx, 'phone')
        await requireSignedIn(ctx, address)

        await disconnectDapp(ctx, DAPP_NAME, 'phone')
        await requireDisconnected(ctx)
        await ctx.checkpoint('disconnected', {
          on: 'phone',
          expect: [{ text: NEW_CONNECTION }, { text: DAPP_HOST, absent: true }]
        })
      })
    }
  }
})
