import { ELEMENT_TIMEOUT_MS } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { cleanUp } from '../../../rigs/cleanUp'
import { cliWalletChanges } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { outlast } from '../../../rigs/outlast'
import { tapFirm } from '../../../rigs/tap'
import {
  chooseInMenu,
  openWallet,
  openWalletMenu
} from '../../../rigs/walletMenu'

const WALLET = { name: 'Split Me', code: 'BTC' }

/** The card on the Bitcoin wallet (`ecash_split_pending_title`). */
const PENDING_CARD = 'eCash Split Pending'

/** What the modal says that asks before the split. */
const SPLIT_MODAL_TEXT = 'This creates an eCash'

/**
 * The modal's button. The scene behind it has a title and a button with the
 * same words, and an iPhone lists them too: that button lies lower down, over
 * the modal's Cancel.
 */
const CONFIRM_SPLIT = {
  text: '^Split Wallet$',
  below: { text: SPLIT_MODAL_TEXT },
  above: { text: '^Cancel$' }
}

/** Each packet's delay: the new wallet then takes minutes to sync. */
const DELAY_MS = 4000

/**
 * How long the split may take under that delay: about a minute as a rule. An
 * iPhone's open connections once stalled under it for 108 s, after the server
 * had answered the split's first request, until the phone opened new ones.
 */
const SPLIT_MS = 360000

/** How long the card may take to go once the network is restored: 31 and 34 s in two timed runs. */
const CARD_GONE_MS = 60000

/** How long the card must stay while the split is pending. */
const CARD_STAYS_MS = 10000

/**
 * The warning a Bitcoin wallet shows while an eCash wallet split from it has
 * not synced. The wallet is empty, so nothing is ever sent: the split is
 * pending only until the new wallet has synced and is found empty, which a
 * slow network holds off.
 */
export default defineHarness({
  id: 'wallets/split/ecashWarning',
  title:
    'A Bitcoin wallet warns while the eCash wallet split from it has yet to sync, and no longer',
  kind: 'e2e',
  covers: [
    'src/components/cards/EcashSplitWarningCard.tsx',
    'src/hooks/useEcashSplitPending.ts',
    'src/components/scenes/TransactionListScene.tsx',
    'src/components/scenes/CreateWalletEditNameScene.tsx',
    'e2e/core/network.ts',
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
        { role: 'phone', needs: { class: 'android-phone' }, simulator: 'never' }
      ]
    }
  },
  stack: 'isolated',
  world: 'fresh',
  cli: true,
  network: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: 13,
  scenarios: {
    async cardWhilePending(ctx) {
      const device = ctx.device('phone')
      const network = ctx.network('phone')
      const account = await ctx.freshAccount()
      await cliWalletChanges(ctx).create('wallet:bitcoin', WALLET.name)
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')

      await openWalletMenu(ctx, WALLET.name, WALLET.code, 'phone')
      await chooseInMenu(ctx, 'split', 'phone')
      await tapFirm(device, { text: 'eCash' })
      await tapFirm(device, { text: '^Next$' })
      await tapFirm(device, { id: 'splitWalletConfirmButton' })
      await device.assertVisible({
        text: SPLIT_MODAL_TEXT,
        timeout: ELEMENT_TIMEOUT_MS
      })
      await device.waitForAnimationToEnd({})
      let passed = false
      try {
        await network.delay(DELAY_MS)
        await tapFirm(device, CONFIRM_SPLIT)
        await device.assertVisible({
          text: 'Search Wallets',
          timeout: SPLIT_MS
        })
        await openWallet(ctx, WALLET, 'phone')
        await ctx.checkpoint('split-pending', {
          on: 'phone',
          expect: [{ text: PENDING_CARD }]
        })
        await outlast(ctx, { text: PENDING_CARD }, CARD_STAYS_MS, 'phone')
        passed = true
      } finally {
        await cleanUp(ctx, passed, [network.restore])
      }

      await device.assertNotVisible({
        text: PENDING_CARD,
        timeout: CARD_GONE_MS
      })
      await ctx.checkpoint('split-synced', {
        on: 'phone',
        expect: [
          { text: WALLET.name },
          { text: 'No transactions yet' },
          { text: PENDING_CARD, absent: true }
        ]
      })
    }
  }
})
