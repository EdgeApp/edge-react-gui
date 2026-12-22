import {
  bitcoinLinkOf,
  ROUTING_LINKS,
  type RoutingLink,
  routingLinkOf
} from '../../../core/appLinks'
import type { EdgeE2eContext } from '../../../core/context'
import { ELEMENT_TIMEOUT_MS, type ElementSelector } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { HarnessError } from '../../../core/result'
import {
  cliReceiveAddress,
  cliRequirePlugins,
  cliWalletChanges,
  PHONE_SYNC_MS
} from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import {
  acceptScamWarning,
  openAppLink,
  SCAM_WARNING,
  settleWalletConnect
} from '../../../rigs/links'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import {
  PASSWORD_RECOVERY,
  RECOVER_BY_USERNAME,
  typeRecoveryUsername
} from '../../../rigs/recovery'
import { LOGOUT_MS } from '../../../rigs/securitySettings'
import { tapFirm, tapOneOf } from '../../../rigs/tap'

const BITCOIN = 'wallet:bitcoin'

/** The peer's wallet, whose address the payment links carry. */
const WALLET = 'Link Wallet'

/** The Send scene's source tile (`send_scene_send_from_wallet`). */
const SEND_FROM = 'Send from Wallet'

/** The wallet picker the send link opens first (`select_wallet_to_send_from`). */
const SELECT_SEND_WALLET = 'Select Wallet to Send From'

/** The swap scene's source tile before a wallet is picked (`select_src_wallet`). */
const SELECT_SOURCE_WALLET = 'Select Source Wallet'

/** The Buy scene's title (`buy_crypto`). */
const BUY_CRYPTO = 'Buy Crypto'

/** The swap settings scene's header (`swap_preferred_header`). */
const PREFERRED_EXCHANGE = 'Preferred Exchange'

/** The WalletConnect scene's title (`wc_walletconnect_title`). */
const WALLETCONNECT = 'WalletConnect'

/**
 * The wallet's row in the wallet picker: by the id the picker gives it, else
 * by its name below the picker's own search field, since the wallet list
 * behind the picker has a row of the same name, which comes first in the
 * hierarchy. Not by its whole name: an iPhone joins the row's texts in one
 * label.
 */
const PICKER_WALLET: ElementSelector[] = [
  { id: `walletPickerRow.${WALLET}.BTC` },
  { text: WALLET, below: { id: 'walletPickerSearch' } }
]

/** The close button of the app's modals (`EdgeModal.tsx`). */
const MODAL_CLOSE = 'modal-close-button'

/** Buy's steps for an account with no region (`trade_region_select_start_steps`). */
const REGION_STEPS = 'Start in 4 Easy Steps'

/** The offer a Send scene makes once per wallet with no funds (`buy_crypto_modal_title`). */
const WALLET_EMPTY = 'Wallet Empty'

/**
 * Declines the offer to buy or exchange into the empty wallet, which the
 * app's first Send scene for it raises once per launch, under the scam
 * warning (`checkAndShowGetCryptoModal`).
 */
async function declineGetCrypto(ctx: EdgeE2eContext): Promise<void> {
  const device = ctx.device('phone')
  await tapFirm(device, {
    text: '^Not at this time$',
    below: { text: WALLET_EMPTY }
  })
  await device.assertNotVisible({
    text: WALLET_EMPTY,
    timeout: ELEMENT_TIMEOUT_MS
  })
}

/**
 * Opens one signed-in link, checks the scene it reaches, and goes back to
 * the wallet list the way that scene leaves.
 */
async function followLink(
  ctx: EdgeE2eContext,
  row: RoutingLink,
  address: string,
  username: string
): Promise<void> {
  const { kind } = row
  const link = routingLinkOf(kind, { address })
  switch (kind) {
    case 'pay':
      await openAppLink(ctx, link, address, 'phone')
      await ctx.checkpoint(kind, {
        on: 'phone',
        expect: [{ text: address }, { text: SEND_FROM }]
      })
      await goBack(ctx, 'phone')
      return

    case 'send':
      await openAppLink(ctx, link, SELECT_SEND_WALLET, 'phone')
      await ctx.checkpoint(kind, {
        on: 'phone',
        expect: [{ text: SELECT_SEND_WALLET }]
      })
      await tapOneOf(ctx.device('phone'), PICKER_WALLET)
      await ctx.checkpoint('send-scene', {
        on: 'phone',
        expect: [
          { text: SEND_FROM },
          { text: SELECT_SEND_WALLET, absent: true }
        ]
      })
      await goBack(ctx, 'phone')
      return

    case 'swap':
      await openAppLink(ctx, link, SELECT_SOURCE_WALLET, 'phone')
      await ctx.checkpoint(kind, {
        on: 'phone',
        expect: [{ text: SELECT_SOURCE_WALLET }]
      })
      await openAssets(ctx, 'phone')
      return

    case 'buy':
      // An account with no region lands on Buy's region steps, which open
      // the region picker over themselves:
      await openAppLink(ctx, link, BUY_CRYPTO, 'phone')
      await tapFirm(ctx.device('phone'), { id: MODAL_CLOSE })
      await ctx.checkpoint(kind, {
        on: 'phone',
        expect: [{ text: BUY_CRYPTO }, { text: REGION_STEPS }]
      })
      await openAssets(ctx, 'phone')
      return

    case 'scene':
      await openAppLink(ctx, link, PREFERRED_EXCHANGE, 'phone')
      await ctx.checkpoint(kind, {
        on: 'phone',
        expect: [{ text: PREFERRED_EXCHANGE }]
      })
      await goBack(ctx, 'phone')
      return

    case 'edgeWc':
    case 'wc': {
      // No dapp answers the pairing: the app gives up on it 20 s after the
      // link, with an error that `settleWalletConnect` clears:
      const openedAt = await openAppLink(ctx, link, WALLETCONNECT, 'phone')
      await ctx.checkpoint(kind, {
        on: 'phone',
        expect: [{ text: WALLETCONNECT }]
      })
      await goBack(ctx, 'phone')
      await settleWalletConnect(ctx, openedAt, 'phone')
      return
    }

    case 'promotion':
      // A promotion opens no scene: give the app the chooser's whole wait,
      // then check it raised no error and stayed on the wallet list:
      await openAppLink(ctx, link, undefined, 'phone')
      await ctx.checkpoint(kind, {
        on: 'phone',
        expect: [{ text: WALLET }]
      })
      return

    case 'recovery':
      // The phone signs out, which takes up to a logout's time, and asks
      // for the account to recover, which has no recovery key of this
      // link's:
      await openAppLink(ctx, link, PASSWORD_RECOVERY, 'phone')
      await typeRecoveryUsername(ctx, username, 'refused', 'phone', LOGOUT_MS)
      await ctx.checkpoint(kind, {
        on: 'phone',
        expect: [{ text: RECOVER_BY_USERNAME }]
      })
      return

    default: {
      const unhandled: never = kind
      throw new HarnessError(`followLink has no case for ${String(unhandled)}`)
    }
  }
}

export default defineHarness({
  id: 'deeplinks/routing/all',
  title: 'Each link kind opens its scene, before and after login',
  kind: 'e2e',
  covers: [
    'src/actions/DeepLinkingActions.tsx',
    'src/util/DeepLinkParser.ts',
    'src/components/services/DeepLinkingManager.tsx',
    'src/actions/ScanActions.tsx',
    'src/actions/LoginActions.tsx',
    'src/actions/AccountReferralActions.ts',
    'src/actions/ScamWarningActions.tsx',
    'src/components/modals/ConfirmContinueModal.tsx',
    'src/components/scenes/SendScene2.tsx',
    'src/components/scenes/SwapCreateScene.tsx',
    'src/components/scenes/RampCreateScene.tsx',
    'src/components/scenes/RampCreateScene/RampRegionSelect.tsx',
    'src/components/scenes/SwapSettingsScene.tsx',
    'src/components/scenes/WcConnectionsScene.tsx',
    'src/hooks/useWalletConnect.tsx',
    'src/components/navigation/AlertDropdown.tsx',
    'src/components/modals/WalletListModal.tsx',
    'src/cli/engine/routes/wallets.ts',
    'e2e/core/appLinks.ts',
    'e2e/rigs/edgeCli.ts',
    'e2e/rigs/links.ts',
    'e2e/rigs/recovery.ts'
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
  minutes: 6.5,
  scenarios: {
    async links(ctx) {
      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, ['bitcoin'])
      const walletId = await cliWalletChanges(ctx).create(BITCOIN, WALLET)
      const address = await cliReceiveAddress(ctx, walletId)

      // A link opened before login is followed once the wallets load. The
      // address cannot show before then, so the link waits its whole time:
      await launchCleared(ctx, 'phone')
      await openAppLink(ctx, bitcoinLinkOf(address), address, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      // The account's first Send scene warns once, before it shows, and
      // offers once to fund the empty wallet:
      await ctx.checkpoint('scam-warning', {
        on: 'phone',
        expect: [{ text: SCAM_WARNING, timeout: PHONE_SYNC_MS }]
      })
      await acceptScamWarning(ctx, 'phone')
      await declineGetCrypto(ctx)
      // The warning can come over the first login's modals before they
      // are answered:
      await dismissModals(ctx, 'phone')
      await ctx.checkpoint('before-login', {
        on: 'phone',
        expect: [{ text: address, timeout: PHONE_SYNC_MS }, { text: SEND_FROM }]
      })
      await goBack(ctx, 'phone')
      await openAssets(ctx, 'phone')

      const platform = ctx.platform('phone')
      for (const row of ROUTING_LINKS) {
        if (!row.platforms.includes(platform)) continue
        await followLink(ctx, row, address, account.username)
      }
    }
  }
})
