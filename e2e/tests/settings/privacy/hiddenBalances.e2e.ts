import { routingLinkOf } from '../../../core/appLinks'
import type { EdgeE2eContext, FreshAccount } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  cliCreateForPhone,
  cliReceiveAddress,
  cliRequirePlugins
} from '../../../rigs/edgeCli'
import {
  CARD_HIDDEN,
  readEditorBalance,
  requireHidden,
  tellsAmount,
  toggleCard,
  waitForCard
} from '../../../rigs/hiddenBalances'
import { launchCleared } from '../../../rigs/launch'
import {
  acceptScamWarning,
  declineGetCrypto,
  openAppLink
} from '../../../rigs/links'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openHome, openWalletList } from '../../../rigs/navigation'
import { relaunchPastSurvey } from '../../../rigs/savedAccounts'
import { tapFirm } from '../../../rigs/tap'
import { walletRowId } from '../../../rigs/walletList'
import {
  buttonNamed,
  closeModal,
  openWallet,
  RECEIVE
} from '../../../rigs/walletMenu'
import { chooseSort } from '../../../rigs/walletSort'

/** Both stay empty, so a balance that shows is a zero, and needs no funds. */
const BITCOIN = { name: 'Hidden Bitcoin', code: 'BTC', type: 'wallet:bitcoin' }
const ETHER = { name: 'Hidden Ether', code: 'ETH', type: 'wallet:ethereum' }

/** The app's words (`src/locales/strings/enUS.json`). */
const SEND_CHOICE = 'To Another Wallet/Exchange'
const PICKER_TITLE = 'Select Wallet to Send From'
const SHOW_BALANCE = 'Show Balance'
const ENTER_VALUE = 'Enter Value'
/** Receive's line with the wallet's name, which it has whatever it does with the balance. */
const RECEIVE_TO = `Receive to ${BITCOIN.name}`
/** Receive's balance. The amount to ask for, under it, is a "0 BTC" of its own. */
const RECEIVE_BALANCE = /^You have /

/** Makes the account's wallets, and signs the phone in to it, on Home. */
async function setUp(
  ctx: EdgeE2eContext
): Promise<{ account: FreshAccount; bitcoinId: string }> {
  const account = await ctx.freshAccount()
  await cliRequirePlugins(ctx, ['bitcoin', 'ethereum'])
  const ids: string[] = []
  for (const { name, type } of [BITCOIN, ETHER]) {
    ids.push(await cliCreateForPhone(ctx, type, name))
  }
  await launchCleared(ctx, 'phone')
  await signInWithPassword(ctx, account, 'phone')
  await dismissModals(ctx, 'phone')
  await waitForCard(ctx, 'Home', false, 'phone')
  return { account, bitcoinId: ids[0] }
}

/**
 * The switch that hides the account's balances, which a tap on the balance turns
 * on the card of Home and Assets, on a wallet's own scene and on Receive. It is
 * the account's setting on this phone, kept apart from what the account syncs,
 * and each scene that draws a balance should read it.
 */
export default defineHarness({
  id: 'settings/privacy/hiddenBalances',
  title:
    'Balances hidden on Home stay hidden on every screen and after a restart, until they are shown again',
  kind: 'e2e',
  covers: [
    'src/actions/LocalSettingsActions.ts',
    'src/components/cards/BalanceCard.tsx',
    'src/components/modals/FlipInputModal2.tsx',
    'src/components/modals/WalletListModal.tsx',
    'src/components/scenes/RequestScene.tsx',
    'src/components/scenes/WalletListScene.tsx',
    'src/components/text/CryptoText.tsx',
    'src/components/text/FiatText.tsx',
    'src/components/themed/TransactionListTop.tsx',
    'src/components/themed/WalletListCurrencyRow.tsx',
    'src/components/themed/WalletListSortableRow.tsx',
    'src/hooks/useCryptoText.ts',
    'src/hooks/useFiatText.ts',
    'src/util/cryptoTextUtils.ts',
    'e2e/rigs/hiddenBalances.ts',
    'e2e/rigs/navigation.ts',
    'e2e/rigs/walletMenu.ts',
    'e2e/rigs/walletSort.ts'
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
  minutes: { everyScreen: 9, amountEditor: 5 },
  scenarios: {
    async everyScreen(ctx) {
      const device = ctx.device('phone')
      const { account } = await setUp(ctx)
      const button = (label: string): ReturnType<typeof buttonNamed> =>
        buttonNamed(ctx, label, 'phone')

      await toggleCard(ctx, 'Home', true, 'phone')
      await ctx.checkpoint('hidden-on-home', {
        on: 'phone',
        expect: [{ text: CARD_HIDDEN }]
      })

      await tapFirm(device, button('Send'))
      await tapFirm(device, { text: SEND_CHOICE })
      const picked = `walletPickerRow.${BITCOIN.name}.${BITCOIN.code}`
      await requireHidden(
        ctx,
        'The wallet picker',
        { shows: [{ id: picked }], within: picked, hidden: 1 },
        'phone'
      )
      await ctx.checkpoint('hidden-in-picker', {
        on: 'phone',
        expect: [{ text: PICKER_TITLE }]
      })
      await closeModal(ctx, PICKER_TITLE, 'phone')

      await openWalletList(ctx, 'phone')
      await waitForCard(ctx, 'Assets', true, 'phone')
      for (const { name, code } of [BITCOIN, ETHER]) {
        const row = walletRowId(name, code)
        await requireHidden(
          ctx,
          `The wallet list's row of ${name}`,
          { shows: [{ id: row }], within: row, hidden: 1 },
          'phone'
        )
      }
      await ctx.checkpoint('hidden-on-assets', { on: 'phone' })

      await chooseSort(ctx, 'manual', 'phone')
      // Its rows leave the amounts out, and "Done" shows before they do. The
      // list it takes the place of has the same names, and ids besides:
      await requireHidden(
        ctx,
        'The list that is sorted by hand',
        {
          shows: [
            { text: 'Done' },
            { text: BITCOIN.name },
            { text: ETHER.name }
          ],
          gone: { id: walletRowId(BITCOIN.name, BITCOIN.code) }
        },
        'phone'
      )
      await ctx.checkpoint('hidden-while-sorting', { on: 'phone' })
      await tapFirm(device, button('Done'))
      await device.waitForAnimationToEnd({})

      await openWallet(ctx, BITCOIN, 'phone')
      await requireHidden(
        ctx,
        "The wallet's own scene",
        { shows: [{ id: 'gearIcon' }], hidden: 2 },
        'phone'
      )
      await ctx.checkpoint('hidden-in-wallet', { on: 'phone' })
      await tapFirm(device, button(RECEIVE))
      await requireHidden(
        ctx,
        'Receive',
        {
          shows: [{ text: RECEIVE_TO }],
          hidden: 1,
          mark: SHOW_BALANCE,
          balancePatterns: [RECEIVE_BALANCE]
        },
        'phone'
      )
      await ctx.checkpoint('hidden-on-receive', {
        on: 'phone',
        expect: [{ text: SHOW_BALANCE }]
      })
      await goBack(ctx, 'phone')

      // The account keeps the choice on this phone, so a new start has it:
      await relaunchPastSurvey(ctx, account, 'phone')
      await openHome(ctx, 'phone')
      await waitForCard(ctx, 'Home after a restart', true, 'phone')
      await ctx.checkpoint('hidden-after-restart', {
        on: 'phone',
        expect: [{ text: CARD_HIDDEN }]
      })

      // Shown again from another screen, which Home follows:
      await openWalletList(ctx, 'phone')
      await toggleCard(ctx, 'Assets', false, 'phone')
      await openHome(ctx, 'phone')
      await waitForCard(ctx, 'Home', false, 'phone')
      await ctx.checkpoint('shown-again', {
        on: 'phone',
        expect: [{ text: CARD_HIDDEN, absent: true }]
      })
    },

    /**
     * Fails until the editor reads the setting
     * (github.com/EdgeApp/edge-react-gui/issues/6440), so a red run
     * that names the editor's balance is that bug. It is the last of its lane,
     * after all that can pass.
     */
    async amountEditor(ctx) {
      const device = ctx.device('phone')
      const { bitcoinId } = await setUp(ctx)
      const address = await cliReceiveAddress(ctx, bitcoinId)
      await toggleCard(ctx, 'Home', true, 'phone')

      // A payment link fills in the address, without which Send has no amount:
      const link = routingLinkOf('pay', { address })
      await openAppLink(ctx, link, address, 'phone')
      // The account's first Send warns, over an offer to fund the empty wallet:
      await acceptScamWarning(ctx, 'phone')
      await declineGetCrypto(ctx, 'phone')
      await tapFirm(device, { text: ENTER_VALUE })
      await device.waitForAnimationToEnd({})
      await ctx.checkpoint('amount-editor', { on: 'phone' })
      const said = await readEditorBalance(ctx, 'phone')
      if (tellsAmount(said)) {
        throw new CheckpointFailure(
          `Send's amount editor shows the balance "${said}" while balances are hidden`
        )
      }
    }
  }
})
