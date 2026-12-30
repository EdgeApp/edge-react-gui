import type { EdgeE2eContext } from '../../../core/context'
import { ELEMENT_TIMEOUT_MS } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import {
  CONFIRM_REQUEST,
  giveAddresses,
  NO_WALLETS_SELECTED,
  openAddressRequest,
  POST_REFUSED,
  type RequestedWallet,
  requireAddresses,
  requireNoRequest,
  waitForBrowserInFront,
  waitForRequest
} from '../../../rigs/addressRequest'
import { cliPublicAddress, cliWalletChanges } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { closeErrorDropdown } from '../../../rigs/links'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { tapFirm } from '../../../rigs/tap'

/** Who asks, as the modal names it. */
const PAYER = 'E2E Shop'

/** The assets of a request, as its `codes`, with a wallet for each. */
interface Asked {
  codes: string
  wallets: Array<{ type: string; code: string; name: string }>
}

/** Two assets whose codes only one chain has. */
const PLAIN: Asked = {
  codes: 'LTC-DOGE_DOGE',
  wallets: [
    { type: 'wallet:litecoin', code: 'LTC', name: 'Paid Litecoin' },
    { type: 'wallet:dogecoin', code: 'DOGE', name: 'Paid Dogecoin' }
  ]
}

/**
 * Two assets whose codes other chains have too, as their own coins'. The app
 * offers those chains' wallets instead, or none (`SHARED_CODES_ISSUE` in
 * core/appLinks.ts). The scenario stays strict, in a lane of its own whose note
 * says so, until that is fixed.
 */
const SHARED: Asked = {
  codes: 'BTC-ETH_ETH',
  wallets: [
    { type: 'wallet:bitcoin', code: 'BTC', name: 'Paid Bitcoin' },
    { type: 'wallet:ethereum', code: 'ETH', name: 'Paid Ether' }
  ]
}

/** Makes the wallets, and signs a phone in to their account. */
async function signInWithWallets(
  ctx: EdgeE2eContext,
  { wallets }: Asked
): Promise<RequestedWallet[]> {
  const account = await ctx.freshAccount()
  const out: RequestedWallet[] = []
  for (const { type, code, name } of wallets) {
    const walletId = await cliWalletChanges(ctx).create(type, name)
    const address = await cliPublicAddress(ctx, walletId)
    out.push({ code, name, address })
  }
  await launchCleared(ctx, 'phone')
  await signInWithPassword(ctx, account, 'phone')
  await dismissModals(ctx, 'phone')
  return out
}

/**
 * Another app or site asks for the user's addresses by a link. The three
 * requests name a page of the stack that nothing serves, so the stack's web
 * log shows whether the addresses were given, and which ones. The log holds
 * no bodies, so of a `post` only that it was sent is checked, not what.
 *
 * No address is pictured, or quoted in a failure. The run's own `cli.log` and
 * the stack's web log have them: they are those of an empty account made for
 * the run.
 */
export default defineHarness({
  id: 'deeplinks/requestAddress/link',
  title:
    "A link that asks for addresses gets the picked wallets' own, and none after a No",
  kind: 'e2e',
  covers: [
    'src/actions/ScanActions.tsx',
    'src/actions/DeepLinkingActions.tsx',
    'src/util/DeepLinkParser.ts',
    'src/components/modals/WalletListModal.tsx',
    'e2e/rigs/addressRequest.ts'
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
  minutes: { returnsAddress: 7, bitcoinAndEther: 5 },
  scenarios: {
    async returnsAddress(ctx) {
      const device = ctx.device('phone')
      const request = { codes: PLAIN.codes, payer: PAYER }
      const wallets = await signInWithWallets(ctx, PLAIN)

      const redirected = await openAddressRequest(
        ctx,
        'redir',
        request,
        'phone'
      )
      await ctx.checkpoint('confirm-request', {
        on: 'phone',
        screenshot: false,
        expect: [
          { text: CONFIRM_REQUEST },
          { text: `${PAYER} is requesting a payment address for LTC and DOGE` }
        ]
      })
      await giveAddresses(ctx, wallets, 'phone')
      requireAddresses(await waitForRequest(ctx, redirected, 'GET'), wallets)
      await waitForBrowserInFront(ctx, 'phone')

      // The next link brings the app back to the front by itself:
      const posted = await openAddressRequest(ctx, 'post', request, 'phone')
      await giveAddresses(ctx, wallets, 'phone')
      await waitForRequest(ctx, posted, 'POST')
      // The log has the request before the app has its answer:
      await device.assertVisible({
        text: POST_REFUSED,
        timeout: ELEMENT_TIMEOUT_MS
      })
      await ctx.checkpoint('post-refused', {
        on: 'phone',
        screenshot: false,
        expectError: POST_REFUSED
      })
      await closeErrorDropdown(ctx, POST_REFUSED, 'phone')

      const declined = await openAddressRequest(ctx, 'redir', request, 'phone')
      await tapFirm(device, { text: '^No$' })
      await device.assertVisible({
        text: NO_WALLETS_SELECTED,
        timeout: ELEMENT_TIMEOUT_MS
      })
      await ctx.checkpoint('declined', {
        on: 'phone',
        screenshot: false,
        expect: [
          { text: NO_WALLETS_SELECTED },
          { text: CONFIRM_REQUEST, absent: true }
        ],
        expectError: NO_WALLETS_SELECTED
      })
      await closeErrorDropdown(ctx, NO_WALLETS_SELECTED, 'phone')
      await requireNoRequest(ctx, declined)
    },

    async bitcoinAndEther(ctx) {
      const request = { codes: SHARED.codes, payer: PAYER }
      const wallets = await signInWithWallets(ctx, SHARED)
      const asked = await openAddressRequest(ctx, 'redir', request, 'phone')
      await giveAddresses(ctx, wallets, 'phone')
      requireAddresses(await waitForRequest(ctx, asked, 'GET'), wallets)
    }
  }
})
