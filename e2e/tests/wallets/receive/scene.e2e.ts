import { isCommandFailure } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { HarnessError } from '../../../core/result'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { tapFirm } from '../../../rigs/tap'
import { buttonNamed, openWallet, RECEIVE } from '../../../rigs/walletMenu'

/** The world's wallet whose Receive scene is checked. */
const WALLET_NAME = 'My Bitcoin'
const CURRENCY_CODE = 'BTC'

/**
 * How many pages the address carousel is swiped at most before the legacy
 * address must show: a Bitcoin wallet lists its segwit, wrapped-segwit and
 * legacy addresses, in that order.
 */
const CAROUSEL_SWIPES = 3

/** A Bitcoin address of the older, base58 kind, whole. */
const LEGACY_ADDRESS = '^[13][1-9A-HJ-NP-Za-km-z]{25,34}$'

/**
 * Case: C999001.
 *
 * Ported from maestro/99-misc/C999001-receive.yaml ("Navigate to Receive
 * scene and verify addresses"). That flow signed in to a funded tester
 * account and read its DigiByte wallet's balance and addresses. A world's
 * wallets are empty and sync against public chains, so this reads the
 * world's Bitcoin wallet, checks the address the world recorded for it, and
 * states no balance.
 */
export default defineHarness({
  id: 'wallets/receive/scene',
  title: 'A wallet shows its receive addresses on the Receive scene',
  kind: 'e2e',
  covers: [
    'src/components/scenes/RequestScene.tsx',
    'src/components/themed/QrCarousel.tsx',
    'src/components/themed/ShareButtons.tsx',
    'src/components/scenes/TransactionListScene.tsx',
    'e2e/rigs/walletMenu.ts'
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
    async addresses(ctx) {
      const device = ctx.device('phone')
      const account = ctx.account('user')
      const wallet = account.wallets.find(w => w.name === WALLET_NAME)
      if (wallet?.receiveAddress == null) {
        throw new HarnessError(
          `The world's account has no ${WALLET_NAME} wallet with a receive address`
        )
      }

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')

      // The wallet's own scene, which `openWallet` proves by its Receive
      // button, then that button, by its whole label: Android finds any text
      // that holds a plain one.
      await openWallet(ctx, { name: WALLET_NAME, code: CURRENCY_CODE }, 'phone')
      await tapFirm(device, buttonNamed(ctx, RECEIVE, 'phone'))

      // The carousel's first page is the segwit address, the one the world
      // recorded when it was built:
      await ctx.checkpoint('segwit-address', {
        on: 'phone',
        expect: [
          { text: `Receive to ${WALLET_NAME}` },
          { text: 'Your Segwit Address' },
          { text: wallet.receiveAddress },
          { text: 'FIO Request' },
          { text: 'Copy' },
          { text: 'Share' }
        ]
      })

      // Swipe the QR carousel on to its last page. The old flow swiped
      // twice, blind; this stops at the page that shows the legacy address:
      let legacy = false
      for (let swipes = 0; swipes < CAROUSEL_SWIPES && !legacy; ++swipes) {
        await device.swipe({ start: '70%, 50%', end: '5%, 50%' })
        await device.waitForAnimationToEnd({})
        try {
          await device.assertVisible({
            text: 'Your Legacy Address',
            timeout: 2000
          })
          legacy = true
        } catch (error: unknown) {
          if (!isCommandFailure(error)) throw error
        }
      }

      // The checkpoint fails here, naming the label, when no swipe reached
      // the page. The world records no legacy address, so its shape is
      // checked instead of its value:
      await ctx.checkpoint('legacy-address', {
        on: 'phone',
        expect: [
          { text: `Receive to ${WALLET_NAME}` },
          { text: 'Your Legacy Address' },
          { text: LEGACY_ADDRESS },
          { text: 'FIO Request' },
          { text: 'Copy' },
          { text: 'Share' }
        ]
      })
    }
  }
})
