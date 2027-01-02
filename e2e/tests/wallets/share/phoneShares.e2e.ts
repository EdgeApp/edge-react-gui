import type { EdgeE2eContext, Expectation } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import { cliRequirePlugins } from '../../../rigs/edgeCli'
import { makeLap } from '../../../rigs/lap'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import { relaunchToPin, typePin } from '../../../rigs/savedAccounts'
import { scanPhoto } from '../../../rigs/scan'
import { openWallet, RECEIVE } from '../../../rigs/walletMenu'
import {
  allowSpending,
  cancelConfirmation,
  CLI_NAME,
  cliCancelShare,
  cliCanSign,
  cliMakeWallet,
  cliRequestShare,
  cliRequireNone,
  cliSharedWallet,
  cliShareState,
  cliWaitForShare,
  closeWithOk,
  CONFIRM_SLIDE,
  HISTORY_TITLE,
  type MadeWallet,
  NICKNAME_TITLE,
  openShareChooser,
  openShareHistory,
  openShareLink,
  openShareScanner,
  type PendingShare,
  PHONE_NAME,
  requireShared,
  SELECT_TITLE,
  selectShared,
  SHARED_PILL,
  SHARED_TITLE,
  slideToShare,
  SPEND,
  typeNickname,
  VIEW_ONLY,
  waitForClosedRequest
} from '../../../rigs/walletShare'

const BITCOIN = { name: 'Shared Bitcoin', code: 'BTC' }
const ETHEREUM = { name: 'Shared Ether', code: 'ETH' }

/**
 * Makes the phone's account, with a wallet of each kind, and the CLI's, and
 * signs the phone in to its own.
 */
async function signInBoth(ctx: EdgeE2eContext): Promise<{
  pin: string
  username: string
  bitcoin: MadeWallet
  ethereum: MadeWallet
}> {
  await cliRequirePlugins(ctx, ['bitcoin', 'ethereum'])
  const { pin, username, password } = await ctx.freshAccount()
  const bitcoin = await cliMakeWallet(ctx, 'bitcoin', BITCOIN)
  const ethereum = await cliMakeWallet(ctx, 'ethereum', ETHEREUM)
  // The CLI is signed in to the account made last, which is its own:
  await ctx.freshAccount()
  await launchCleared(ctx, 'phone')
  await signInWithPassword(ctx, { username, password }, 'phone')
  await dismissModals(ctx, 'phone')
  await openAssets(ctx, 'phone')
  return { pin, username, bitcoin, ethereum }
}

/** The screen of a wallet that has never been shared. */
const NOT_SHARED: Expectation[] = [
  { text: RECEIVE },
  { ...SHARED_PILL, absent: true }
]

const DAY_FORMAT = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeZone: 'UTC'
})

/**
 * The days that a share made now can be dated, as its history writes them. The
 * phone goes by its own time zone, and the zones span 12 hours back and 14
 * ahead.
 */
const today = (): string[] =>
  [-12, 0, 14].map(hours => DAY_FORMAT.format(Date.now() + hours * 3600000))

export default defineHarness({
  id: 'wallets/share/phoneShares',
  title: 'The phone shares wallets with another account, which the CLI holds',
  kind: 'e2e',
  covers: [
    'src/actions/WalletShareActions.tsx',
    'src/actions/WalletShareNickname.tsx',
    'src/actions/DeepLinkingActions.tsx',
    'src/actions/ScanActions.tsx',
    'src/util/DeepLinkParser.ts',
    'src/components/common/WalletSharedPill.tsx',
    'src/components/modals/WalletShareChooserModal.tsx',
    'src/components/modals/WalletShareConfirmModal.tsx',
    'src/components/modals/WalletShareHistoryModal.tsx',
    'src/components/modals/WalletShareModeModal.tsx',
    'src/components/modals/WalletShareReceivedModal.tsx',
    'src/components/modals/WalletShareSelectModal.tsx',
    'src/components/rows/WalletShareSelectRow.tsx',
    'src/components/rows/WalletShareSummaryRow.tsx',
    'src/components/themed/SafeSlider.tsx',
    'src/components/themed/WalletListHeader.tsx',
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
  photos: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: 9,
  scenarios: {
    async byLink(ctx) {
      const lap = makeLap(ctx)
      const { bitcoin, ethereum, pin, username } = await signInBoth(ctx)
      const days = new Set(today())
      lap('signed in')

      const first = await cliRequestShare(ctx)
      await openShareLink(ctx, first, NICKNAME_TITLE, 'phone')
      await typeNickname(ctx, 'phone')
      await selectShared(ctx, [bitcoin, ethereum], 'phone')
      await allowSpending(ctx, [ethereum], 'phone')
      await ctx.checkpoint('confirm', {
        on: 'phone',
        expect: [{ text: BITCOIN.name }, { text: ETHEREUM.name }].concat([
          { text: VIEW_ONLY },
          { text: SPEND }
        ])
      })
      await ctx.recordScreen('phone', 'share-slide', async () => {
        await slideToShare(ctx, 'phone')
        await ctx.device('phone').assertVisible({
          text: SHARED_TITLE,
          timeout: 15000
        })
        await ctx.device('phone').waitForAnimationToEnd({})
      })
      await cliWaitForShare(ctx, first)
      await closeWithOk(ctx, SHARED_TITLE, 'phone')
      const viewOnly = { name: PHONE_NAME, mode: 'viewOnly' }
      const spend = { name: PHONE_NAME, mode: 'spend' }
      requireShared(
        "edge-cli's Bitcoin wallet",
        await cliSharedWallet(ctx, bitcoin.walletId),
        {
          canSign: false,
          viewOnly: true,
          sharedFrom: [viewOnly],
          sharedWith: []
        }
      )
      requireShared(
        "edge-cli's Ethereum wallet",
        await cliSharedWallet(ctx, ethereum.walletId),
        { canSign: true, viewOnly: false, sharedFrom: [spend], sharedWith: [] }
      )
      requireShared(
        'whether edge-cli signs with the view-only wallet',
        await cliCanSign(ctx, bitcoin.walletId),
        false
      )
      lap('shared two wallets')

      // The phone has its nickname now, so the link opens the list at once:
      const second = await cliRequestShare(ctx)
      await openShareLink(ctx, second, SELECT_TITLE, 'phone')
      await selectShared(ctx, [bitcoin], 'phone')
      await allowSpending(ctx, [bitcoin], 'phone')
      await slideToShare(ctx, 'phone')
      await cliWaitForShare(ctx, second)
      await closeWithOk(ctx, SHARED_TITLE, 'phone')
      for (const day of today()) days.add(day)
      requireShared(
        "edge-cli's Bitcoin wallet, shared again",
        await cliSharedWallet(ctx, bitcoin.walletId),
        {
          canSign: true,
          viewOnly: false,
          sharedFrom: [viewOnly, spend],
          sharedWith: []
        }
      )
      requireShared(
        'whether edge-cli signs with the wallet it may spend from',
        await cliCanSign(ctx, bitcoin.walletId),
        true
      )
      lap('shared one again, with spending')

      const history = {
        on: 'phone',
        expect: [
          { text: HISTORY_TITLE },
          { text: `Shared with ${CLI_NAME}` },
          { text: VIEW_ONLY },
          { text: SPEND },
          { text: [...days].join('|') }
        ]
      }
      await openWallet(ctx, bitcoin, 'phone')
      await openShareHistory(ctx, 'phone')
      await ctx.checkpoint('history', history)
      await closeWithOk(ctx, HISTORY_TITLE, 'phone')
      await relaunchToPin(ctx, username, 'phone')
      await typePin(ctx, pin, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await openWallet(ctx, bitcoin, 'phone')
      await openShareHistory(ctx, 'phone')
      await ctx.checkpoint('share-history', history)
      lap('history after a relaunch')
    },

    async byQr(ctx) {
      const { bitcoin, ethereum } = await signInBoth(ctx)
      const share = await cliRequestShare(ctx)
      const image = await ctx.photoLibrary.add('share', share.uri, 'phone')
      await openShareChooser(ctx, 'phone')
      await typeNickname(ctx, 'phone')
      await openShareScanner(ctx, 'phone')
      await scanPhoto(ctx, image, 'phone')
      await selectShared(ctx, [bitcoin], 'phone')
      await allowSpending(ctx, [], 'phone')
      await ctx.checkpoint('confirm-view-only', {
        on: 'phone',
        expect: [
          { text: BITCOIN.name },
          { text: VIEW_ONLY },
          { text: SPEND, absent: true }
        ]
      })
      await slideToShare(ctx, 'phone')
      await cliWaitForShare(ctx, share)
      await ctx.checkpoint('shared', {
        on: 'phone',
        expect: [{ text: SHARED_TITLE }, { text: BITCOIN.name }]
      })
      const { canSign, viewOnly } = await cliSharedWallet(ctx, bitcoin.walletId)
      requireShared(
        "edge-cli's Bitcoin wallet",
        { canSign, viewOnly },
        { canSign: false, viewOnly: true }
      )
      await cliRequireNone(ctx, [ethereum])
    },

    async cancelled(ctx) {
      const { bitcoin, ethereum } = await signInBoth(ctx)
      const toConfirm = async (landing: string): Promise<PendingShare> => {
        const share = await cliRequestShare(ctx)
        await openShareLink(ctx, share, landing, 'phone')
        if (landing === NICKNAME_TITLE) await typeNickname(ctx, 'phone')
        await selectShared(ctx, [bitcoin], 'phone')
        await allowSpending(ctx, [], 'phone')
        return share
      }

      const closed = await toConfirm(NICKNAME_TITLE)
      await cliCancelShare(ctx, closed)
      await slideToShare(ctx, 'phone')
      await waitForClosedRequest(ctx, 'phone')
      // The slider is back for another try, or for the way out:
      await ctx.checkpoint('slider-back', {
        on: 'phone',
        expect: [{ text: CONFIRM_SLIDE }, { text: SHARED_TITLE, absent: true }]
      })
      await cancelConfirmation(ctx, 'phone')
      await openWallet(ctx, bitcoin, 'phone')
      await ctx.checkpoint('not-shared', { on: 'phone', expect: NOT_SHARED })
      await cliRequireNone(ctx, [bitcoin, ethereum])

      await goBack(ctx, 'phone')
      const open = await toConfirm(SELECT_TITLE)
      await cancelConfirmation(ctx, 'phone')
      await openWallet(ctx, bitcoin, 'phone')
      await ctx.checkpoint('backed-out', { on: 'phone', expect: NOT_SHARED })
      const { state } = await cliShareState(ctx, open)
      requireShared("the state of edge-cli's request", state, 'pending')
      await cliRequireNone(ctx, [bitcoin, ethereum])
    }
  }
})
