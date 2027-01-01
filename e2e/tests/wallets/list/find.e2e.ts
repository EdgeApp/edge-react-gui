import { defineHarness } from '../../../core/e2eSpec'
import { dismissCard } from '../../../rigs/cards'
import { cliCreateForPhone, cliRequirePlugins } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openWalletList } from '../../../rigs/navigation'
import { logoutAndBack } from '../../../rigs/relogin'
import { tapFirm } from '../../../rigs/tap'
import { closeRow, walletRowId } from '../../../rigs/walletList'
import {
  chooseInMenu,
  closeSearch,
  confirmResync,
  openWallet,
  openWalletMenu,
  searchWalletList,
  waitForOrder,
  waitForRows,
  WALLET_LIST_SEARCH
} from '../../../rigs/walletMenu'
import { chooseSort, dragFirstBelowSecond } from '../../../rigs/walletSort'

/**
 * The wallets in the order they are made. Their orders by name, by code and by
 * asset all differ from it and from each other, so that a sort that does
 * nothing shows.
 */
const ZEBRA = { name: 'Zebra Fund', code: 'BTC', pluginId: 'bitcoin' }
const PIE = { name: 'Apple Pie', code: 'ETH', pluginId: 'ethereum' }
const MANGO = { name: 'Mango Two', code: 'BCH', pluginId: 'bitcoincash' }
const TART = { name: 'Apple Tart', code: 'DOGE', pluginId: 'dogecoin' }
const MADE = [ZEBRA, PIE, MANGO, TART]
const BY_NAME = [PIE, TART, MANGO, ZEBRA]
const BY_CODE = [MANGO, ZEBRA, TART, PIE]
const BY_ASSET = [ZEBRA, MANGO, TART, PIE]
const DRAGGED = [PIE, ZEBRA, MANGO, TART]

/** What only the export scene says: its title is the menu's own row, too. */
const EXPORT_RANGE = 'Date Range'
const RECEIVE_BALANCE = 'You have 0'
const EXPLORER = { id: 'walletListMenu.viewInExplorer' }
const MENU = { id: 'walletListMenu.walletSettings' }

/**
 * Finding a wallet in the list and what its row offers. No wallet is ever
 * funded, so sorting by value is a unit test's
 * (`src/__tests__/components/SortedWalletList.test.tsx`).
 */
export default defineHarness({
  id: 'wallets/list/find',
  title:
    'The wallet list is searched, sorted three ways and by hand, and a row offers what its chain has',
  kind: 'e2e',
  covers: [
    'src/actions/WalletListActions.tsx',
    'src/actions/WalletListMenuActions.tsx',
    'src/components/modals/WalletListMenuModal.tsx',
    'src/components/modals/WalletListSortModal.tsx',
    'src/components/scenes/TransactionsExportScene.tsx',
    'src/components/scenes/WalletListScene.tsx',
    'src/components/services/SortedWalletList.ts',
    'src/components/themed/SearchFooter.tsx',
    'src/components/themed/WalletListSortable.tsx',
    'src/components/themed/WalletListSortableRow.tsx',
    'src/components/themed/WalletListSwipeable.tsx',
    'src/components/themed/WalletListSwipeableCurrencyRow.tsx',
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
  minutes: 14,
  scenarios: {
    async searchSortOptions(ctx) {
      const device = ctx.device('phone')
      const account = await ctx.freshAccount()
      await cliRequirePlugins(
        ctx,
        MADE.map(({ pluginId }) => pluginId)
      )
      for (const { name, pluginId } of MADE) {
        await cliCreateForPhone(ctx, `wallet:${pluginId}`, name)
      }
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openWalletList(ctx, 'phone')
      // It lies over the foot of the list:
      await dismissCard(ctx, 'notifIp2Fa', 'phone')
      await waitForOrder(ctx, MADE, 'phone')
      await ctx.checkpoint('as-made', { on: 'phone' })

      // Every word must match, in the wallet's name or its asset's:
      await searchWalletList(ctx, 'apple', [PIE, TART], 'phone')
      await searchWalletList(ctx, 'apple doge', [TART], 'phone')
      await searchWalletList(ctx, 'apple btc', [], 'phone')
      await closeSearch(ctx, WALLET_LIST_SEARCH, 'phone')
      await waitForOrder(ctx, MADE, 'phone')
      // A wallet that was just opened comes first:
      await openWallet(ctx, TART, 'phone')
      await goBack(ctx, 'phone')
      await searchWalletList(ctx, 'apple', [TART, PIE], 'phone')
      await closeSearch(ctx, WALLET_LIST_SEARCH, 'phone')
      await ctx.checkpoint('searched', { on: 'phone' })

      for (const [sort, order] of [
        ['name', BY_NAME],
        ['currencyCode', BY_CODE],
        ['currencyName', BY_ASSET]
      ] as const) {
        await chooseSort(ctx, sort, 'phone')
        await waitForOrder(ctx, order, 'phone')
        await ctx.checkpoint(`sorted-by-${sort}`, { on: 'phone' })
      }

      await chooseSort(ctx, 'manual', 'phone')
      await dragFirstBelowSecond(
        ctx,
        MADE.map(({ name }) => name),
        'phone'
      )
      await waitForOrder(ctx, DRAGGED, 'phone')
      await ctx.checkpoint('sorted-by-hand', { on: 'phone' })

      await openWalletMenu(ctx, ZEBRA.name, ZEBRA.code, 'phone')
      await ctx.checkpoint('no-explorer-for-bitcoin', {
        on: 'phone',
        expect: [MENU, { ...EXPLORER, absent: true }]
      })
      await chooseInMenu(ctx, 'resync', 'phone')
      await confirmResync(ctx, 'phone')
      await waitForRows(ctx, { listed: MADE }, 'phone')

      await openWalletMenu(ctx, PIE.name, PIE.code, 'phone')
      await ctx.checkpoint('explorer-for-ethereum', {
        on: 'phone',
        expect: [MENU, EXPLORER]
      })
      await chooseInMenu(ctx, 'exportWalletTransactions', 'phone')
      await ctx.checkpoint('export-scene', {
        on: 'phone',
        expect: [{ ...MENU, absent: true }, { text: EXPORT_RANGE }]
      })
      await goBack(ctx, 'phone')

      // From a row at rest, the swipe that closes the Send side opens the
      // Request side:
      const row = walletRowId(PIE.name, PIE.code)
      await closeRow(ctx, PIE.name, PIE.code, 'phone')
      await ctx.checkpoint('request-side', {
        on: 'phone',
        expect: [{ id: `${row}.request` }, { id: `${row}.request.menu` }]
      })
      await tapFirm(device, { id: `${row}.request` })
      await ctx.checkpoint('receive-scene', {
        on: 'phone',
        expect: [{ text: RECEIVE_BALANCE }]
      })
      await goBack(ctx, 'phone')

      // The app reads the order from the account's storage again:
      await logoutAndBack(ctx, account, 'phone')
      await openWalletList(ctx, 'phone')
      await waitForOrder(ctx, DRAGGED, 'phone')
      await ctx.checkpoint('order-kept', { on: 'phone' })
    }
  }
})
