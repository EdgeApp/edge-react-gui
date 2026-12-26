import {
  ASSET_LINKS,
  assetUriOf,
  type PayeePlugin,
  shownAddressOf,
  USDC_TOKEN_ID
} from '../../../core/appLinks'
import { defineHarness } from '../../../core/e2eSpec'
import { cliRequirePlugins, PHONE_SYNC_MS } from '../../../rigs/edgeCli'
import { makeLap } from '../../../rigs/lap'
import { launchCleared } from '../../../rigs/launch'
import { acceptScamWarning, declineGetCrypto } from '../../../rigs/links'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import {
  openScanner,
  payeeWallets,
  SCANNER_OPEN,
  scanPhoto,
  scanPhotoWithoutCode,
  scanText
} from '../../../rigs/scan'
import { escapePattern } from '../../../rigs/tap'

const PLUGINS: PayeePlugin[] = [
  ...new Set(ASSET_LINKS.map(({ pluginId }) => pluginId))
]

/** The image that holds no QR code. */
const NO_QR = 'noQr'

export default defineHarness({
  id: 'scan/assets/qr',
  title: "Each asset's QR code opens its Send scene, from a photo and typed",
  kind: 'e2e',
  covers: [
    'src/actions/ScanActions.tsx',
    'src/actions/DeepLinkingActions.tsx',
    'src/actions/ScamWarningActions.tsx',
    'src/util/DeepLinkParser.ts',
    'src/util/memoUtils.ts',
    'src/components/modals/ScanModal.tsx',
    'src/components/scenes/SendScene2.tsx',
    'src/components/tiles/AddressTile2.tsx',
    'src/components/tiles/EditableAmountTile.tsx',
    'src/components/themed/SideMenu.tsx',
    'src/cli/engine/routes/account.ts',
    'e2e/core/appLinks.ts',
    'e2e/rigs/links.ts',
    'e2e/rigs/scan.ts',
    'e2e/runner/photos.ts'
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
  photos: true,
  apps: ['edge-ios', 'edge-android'],
  // Alone in its lane, LANE21: LANE26 has the other scans, since a lane takes
  // at most 30 minutes. The slowest iPhone run took 25.3; the rest is for a
  // busy computer.
  minutes: 27,
  scenarios: {
    async photoAndText(ctx) {
      const lap = makeLap(ctx)
      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, PLUGINS)
      // The peer's work goes beside the launch, and the sign-in after both,
      // so that the phone's login already has the wallets. Both end before a
      // failure of one goes on:
      const [made, launched] = await Promise.allSettled([
        // Send shows an unexpected error for a token its wallet has off:
        payeeWallets(ctx, PLUGINS, { ethereum: USDC_TOKEN_ID }),
        launchCleared(ctx, 'phone')
      ])
      if (made.status === 'rejected') {
        if (launched.status === 'rejected')
          ctx.log(`the launch failed too: ${String(launched.reason)}`)
        throw made.reason
      }
      if (launched.status === 'rejected') throw launched.reason
      const payees = made.value
      lap('wallets made')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      lap('signed in')

      const uriOf = Object.fromEntries(
        ASSET_LINKS.map(link => [
          link.row,
          assetUriOf(link, payees[link.pluginId].address)
        ])
      )
      const images = await ctx.photoLibrary.addAll(
        { ...uriOf, [NO_QR]: null },
        'phone'
      )
      lap('images added')

      const offered = new Set<PayeePlugin>()
      for (const link of ASSET_LINKS) {
        const { row, pluginId, amount, code, memo } = link
        const { name, address } = payees[pluginId]

        /** Checks the Send scene the request opened, and leaves it. */
        const checkSend = async (by: string): Promise<void> => {
          // Each wallet's first Send scene offers once to fund it, the
          // account's first under its warning:
          if (offered.size === 0) await acceptScamWarning(ctx, 'phone')
          if (!offered.has(pluginId)) await declineGetCrypto(ctx, 'phone')
          offered.add(pluginId)
          await ctx.checkpoint(`${row}-${by}`, {
            on: 'phone',
            screenshot: false,
            expect: [
              { text: shownAddressOf(link, address) },
              { text: amount },
              // The wallet's name reaches the phone by its first sync:
              {
                text: escapePattern(`${name} (${code})`),
                timeout: PHONE_SYNC_MS
              },
              ...(memo == null
                ? []
                : [{ text: memo.title }, { text: memo.value }])
            ]
          })
          await goBack(ctx, 'phone')
          lap(`${row}-${by}`)
        }

        await openScanner(ctx, 'phone')
        await scanPhoto(ctx, images[row], 'phone')
        await checkSend('photo')
        await openScanner(ctx, 'phone')
        await scanText(ctx, uriOf[row], 'phone')
        await checkSend('text')
      }

      await openScanner(ctx, 'phone')
      await scanPhotoWithoutCode(ctx, images[NO_QR], 'phone')
      // The rig has seen the toast; the scanner is still there:
      await ctx.checkpoint('no-qr', {
        on: 'phone',
        screenshot: false,
        expect: [SCANNER_OPEN]
      })
      lap('no-qr')
    }
  }
})
