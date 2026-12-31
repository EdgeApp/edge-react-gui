import { defineHarness } from '../../../core/e2eSpec'
import {
  cliRequirePlugins,
  cliWaitForWalletName,
  cliWalletChanges,
  PHONE_SYNC_MS
} from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { renameWallet } from '../../../rigs/walletList'

const BITCOIN = 'wallet:bitcoin'

export default defineHarness({
  id: 'sync/crossDevice/cli',
  title:
    'Wallet changes cross between a signed-in phone and the CLI without a new login',
  kind: 'e2e',
  covers: [
    'src/actions/WalletListMenuActions.tsx',
    'src/cli/engine/routes/account.ts',
    'src/cli/engine/routes/keys.ts',
    'src/cli/engine/routes/wallets.ts',
    'src/components/modals/WalletListMenuModal.tsx',
    'src/components/modals/WalletSettingsModal.tsx',
    'src/components/scenes/WalletListScene.tsx',
    'src/components/themed/WalletListCurrencyRow.tsx',
    'src/components/themed/WalletListSwipeableCurrencyRow.tsx',
    'e2e/rigs/edgeCli.ts',
    'e2e/rigs/pollUntil.ts',
    'e2e/rigs/walletList.ts'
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
  world: 'fresh',
  cli: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: 8,
  scenarios: {
    async walletsAndSettings(ctx) {
      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, ['bitcoin'])
      const peer = cliWalletChanges(ctx)
      await peer.create(BITCOIN, 'Phone Wallet')

      // The phone's only sign-in:
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await ctx.checkpoint('signed-in', {
        on: 'phone',
        expect: [{ text: 'Phone Wallet', timeout: PHONE_SYNC_MS }]
      })

      const peerWalletId = await peer.create(BITCOIN, 'Peer Wallet')
      await ctx.checkpoint('created', {
        on: 'phone',
        expect: [{ text: 'Peer Wallet', timeout: PHONE_SYNC_MS }]
      })

      await peer.rename(peerWalletId, 'Peer Renamed')
      await ctx.checkpoint('renamed', {
        on: 'phone',
        expect: [
          { text: 'Peer Renamed', timeout: PHONE_SYNC_MS },
          { text: 'Peer Wallet', absent: true }
        ]
      })

      await renameWallet(
        ctx,
        { from: 'Phone Wallet', to: 'Phone Renamed', currencyCode: 'BTC' },
        'phone'
      )
      await ctx.checkpoint('phone-renamed', {
        on: 'phone',
        expect: [
          { text: 'Phone Renamed' },
          { text: 'Phone Wallet', absent: true }
        ]
      })
      await cliWaitForWalletName(ctx, 'Phone Renamed')

      await peer.archive(peerWalletId)
      await ctx.checkpoint('archived', {
        on: 'phone',
        expect: [
          { text: 'Peer Renamed', absent: true, timeout: PHONE_SYNC_MS },
          { text: 'Phone Renamed' }
        ]
      })
    }
  }
})
