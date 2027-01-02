import { bitcoinRequestOf } from '../../../core/appLinks'
import type { EdgeE2eContext, Expectation } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import { cliRequirePlugins, PHONE_SYNC_MS } from '../../../rigs/edgeCli'
import { makeLap } from '../../../rigs/lap'
import { launchCleared } from '../../../rigs/launch'
import {
  acceptScamWarning,
  declineGetCrypto,
  openAppLink
} from '../../../rigs/links'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import { peerAddress } from '../../../rigs/peerWallets'
import { relaunchToPin, typePin } from '../../../rigs/savedAccounts'
import { readScreenQr } from '../../../rigs/screenQr'
import {
  namedRow,
  openWallet,
  openWalletMenu,
  waitForRows
} from '../../../rigs/walletMenu'
import {
  ACCEPT_TITLE,
  acceptOffer,
  CLI_NAME,
  cliApproveRefused,
  cliApproveShare,
  cliMakeWallet,
  cliOfferShare,
  cliSharedWallet,
  cliShareState,
  closeSheet,
  closeWithOk,
  HISTORY_TITLE,
  type MadeWallet,
  NICKNAME_TITLE,
  openReceive,
  openShareChooser,
  openShareHistory,
  openShareLink,
  PHONE_NAME,
  RECEIVE_TITLE,
  RECEIVED_TITLE,
  REQUEST_LINK,
  requireShared,
  type ShareMode,
  typeNickname,
  VIEW_ONLY,
  VIEW_ONLY_WARNING
} from '../../../rigs/walletShare'

const BITCOIN = { name: 'Shared Bitcoin', code: 'BTC' }
const ROW = namedRow(BITCOIN.name, BITCOIN.code)

/**
 * Makes the phone's account, which has no wallet, and the CLI's, which has
 * one, and signs the phone in to its own.
 */
async function signInBoth(ctx: EdgeE2eContext): Promise<{
  pin: string
  username: string
  bitcoin: MadeWallet
}> {
  await cliRequirePlugins(ctx, ['bitcoin'])
  const { pin, username, password } = await ctx.freshAccount()
  // The CLI is signed in to the account made last, which is its own:
  await ctx.freshAccount()
  const bitcoin = await cliMakeWallet(ctx, 'bitcoin', BITCOIN)
  await launchCleared(ctx, 'phone')
  await signInWithPassword(ctx, { username, password }, 'phone')
  await dismissModals(ctx, 'phone')
  await openAssets(ctx, 'phone')
  return { pin, username, bitcoin }
}

/** The CLI offers the wallet, and the phone opens the link and accepts. */
async function receiveOffer(
  ctx: EdgeE2eContext,
  { walletId }: MadeWallet,
  mode: ShareMode,
  isFirst: boolean
): Promise<void> {
  const offer = await cliOfferShare(ctx, [{ walletId, mode }])
  const landing = isFirst ? NICKNAME_TITLE : ACCEPT_TITLE
  await openShareLink(ctx, offer, landing, 'phone')
  if (isFirst) await typeNickname(ctx, 'phone')
  await acceptOffer(ctx, 'phone')
  await closeWithOk(ctx, RECEIVED_TITLE, 'phone')
}

const EXPORT_ITEM = { id: 'walletListMenu.exportWalletTransactions' }

/**
 * The wallet's menu, with or without the item that shows its private key. The
 * items on both sides of that one are there, so it is not merely out of view.
 */
const menuWith = (hasKey: boolean): Expectation[] => [
  EXPORT_ITEM,
  { id: 'walletListMenu.viewXPub' },
  hasKey
    ? { id: 'walletListMenu.getSeed' }
    : { id: 'walletListMenu.getSeed', absent: true }
]

export default defineHarness({
  id: 'wallets/share/phoneReceives',
  title: 'The phone receives wallets that another account shares, the CLI',
  kind: 'e2e',
  covers: [
    'src/actions/WalletShareActions.tsx',
    'src/actions/WalletShareNickname.tsx',
    'src/actions/DeepLinkingActions.tsx',
    'src/util/DeepLinkParser.ts',
    'src/components/common/WalletSharedPill.tsx',
    'src/components/modals/WalletListMenuModal.tsx',
    'src/components/modals/WalletShareChooserModal.tsx',
    'src/components/modals/WalletShareHistoryModal.tsx',
    'src/components/modals/WalletShareReceiveModal.tsx',
    'src/components/modals/WalletShareReceivedModal.tsx',
    'src/components/scenes/SendScene2.tsx',
    'src/components/themed/QrCode.tsx',
    'e2e/rigs/screenQr.ts',
    'e2e/rigs/walletShare.ts'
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
  showsKeys: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: 7,
  scenarios: {
    async offer(ctx) {
      const { bitcoin } = await signInBoth(ctx)
      const { walletId } = bitcoin
      const offer = await cliOfferShare(ctx, [{ walletId, mode: 'viewOnly' }])

      await openShareLink(ctx, offer, NICKNAME_TITLE, 'phone')
      await typeNickname(ctx, 'phone')
      await closeSheet(ctx, { text: ACCEPT_TITLE }, 'phone')
      await ctx.checkpoint('declined', {
        on: 'phone',
        expect: [{ id: 'shareButton' }, { ...ROW, absent: true }]
      })
      const { state } = await cliShareState(ctx, offer)
      requireShared("the state of edge-cli's offer", state, 'pending')

      await openShareLink(ctx, offer, ACCEPT_TITLE, 'phone')
      await acceptOffer(ctx, 'phone')
      await ctx.checkpoint('received', {
        on: 'phone',
        expect: [{ text: RECEIVED_TITLE }, { text: VIEW_ONLY }]
      })
      await closeWithOk(ctx, RECEIVED_TITLE, 'phone')
      await waitForRows(ctx, { listed: [bitcoin] }, 'phone', {
        waitMs: PHONE_SYNC_MS
      })
      const { sharedWith } = await cliSharedWallet(ctx, walletId)
      requireShared("the history of edge-cli's wallet", sharedWith, [
        { name: PHONE_NAME, mode: 'viewOnly' }
      ])
    },

    async viewOnlyWarning(ctx) {
      const lap = makeLap(ctx)
      const { bitcoin, pin, username } = await signInBoth(ctx)
      const address = await peerAddress(ctx, bitcoin.walletId)
      const request = bitcoinRequestOf(address, '0.0001')
      await receiveOffer(ctx, bitcoin, 'viewOnly', true)
      await waitForRows(ctx, { listed: [bitcoin] }, 'phone', {
        waitMs: PHONE_SYNC_MS
      })
      lap('received the wallet view-only')

      const checkViewOnly = async (part: string): Promise<void> => {
        await ctx.checkpoint(`send-view-only${part}`, {
          on: 'phone',
          expect: [
            { text: VIEW_ONLY_WARNING, timeout: PHONE_SYNC_MS },
            // The slider's own text, and not the card's title:
            { text: VIEW_ONLY, below: { text: VIEW_ONLY_WARNING } }
          ]
        })
        await goBack(ctx, 'phone')
        await openAssets(ctx, 'phone')
        await openWalletMenu(ctx, bitcoin.name, bitcoin.code, 'phone')
        await ctx.checkpoint(`menu-view-only${part}`, {
          on: 'phone',
          expect: menuWith(false)
        })
        await closeSheet(ctx, EXPORT_ITEM, 'phone')
      }

      await openAppLink(ctx, request, address, 'phone')
      await acceptScamWarning(ctx, 'phone')
      await declineGetCrypto(ctx, 'phone')
      await checkViewOnly('')
      await relaunchToPin(ctx, username, 'phone')
      await typePin(ctx, pin, 'phone')
      await dismissModals(ctx, 'phone')
      await openAppLink(ctx, request, address, 'phone')
      // Each launch offers once to fund the empty wallet:
      await declineGetCrypto(ctx, 'phone')
      await checkViewOnly('-relaunched')
      lap('checked the view-only wallet')

      await receiveOffer(ctx, bitcoin, 'spend', false)
      await openAppLink(ctx, request, address, 'phone')
      await ctx.checkpoint('send-with-spending', {
        on: 'phone',
        expect: [
          { text: address, timeout: PHONE_SYNC_MS },
          { text: VIEW_ONLY_WARNING, absent: true },
          { text: VIEW_ONLY, absent: true }
        ]
      })
      await goBack(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await openWalletMenu(ctx, bitcoin.name, bitcoin.code, 'phone')
      await ctx.checkpoint('menu-with-spending', {
        on: 'phone',
        expect: menuWith(true)
      })
      lap('checked it with spending')
    },

    async byQr(ctx) {
      const { bitcoin } = await signInBoth(ctx)
      const { walletId } = bitcoin
      await openShareChooser(ctx, 'phone')
      await typeNickname(ctx, 'phone')
      await openReceive(ctx, 'phone')
      const link = await readScreenQr(ctx, {
        match: REQUEST_LINK,
        role: 'phone'
      })
      await cliApproveShare(ctx, link, [{ walletId, mode: 'spend' }])
      await ctx.device('phone').assertVisible({
        text: RECEIVED_TITLE,
        timeout: PHONE_SYNC_MS
      })
      await closeWithOk(ctx, RECEIVED_TITLE, 'phone')
      await waitForRows(ctx, { listed: [bitcoin] }, 'phone', {
        waitMs: PHONE_SYNC_MS
      })
      await openWallet(ctx, bitcoin, 'phone')
      await openShareHistory(ctx, 'phone')
      await ctx.checkpoint('history', {
        on: 'phone',
        expect: [{ text: HISTORY_TITLE }, { text: `Shared by ${CLI_NAME}` }]
      })
    },

    async cancelled(ctx) {
      const { bitcoin } = await signInBoth(ctx)
      const { walletId } = bitcoin
      await openShareChooser(ctx, 'phone')
      await typeNickname(ctx, 'phone')
      await openReceive(ctx, 'phone')
      const wanted = { match: REQUEST_LINK, role: 'phone' }
      const link = await readScreenQr(ctx, wanted)
      await closeSheet(ctx, { text: RECEIVE_TITLE }, 'phone')

      // The phone tells the server in the background that it closed the
      // request. Making another one gives that time to arrive, but does not
      // prove that it has:
      await openShareChooser(ctx, 'phone')
      await openReceive(ctx, 'phone')
      await readScreenQr(ctx, { ...wanted, not: link })
      await closeSheet(ctx, { text: RECEIVE_TITLE }, 'phone')

      await cliApproveRefused(ctx, link, [{ walletId, mode: 'spend' }])
      const { sharedWith } = await cliSharedWallet(ctx, walletId)
      requireShared("the history of edge-cli's wallet", sharedWith, [])
      await ctx.checkpoint('nothing-arrived', {
        on: 'phone',
        expect: [{ id: 'shareButton' }, { ...ROW, absent: true }]
      })
    }
  }
})
