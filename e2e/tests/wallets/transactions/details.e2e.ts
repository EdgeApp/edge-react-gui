import type { ElementSelector } from '../../../core/device'
import { ELEMENT_TIMEOUT_MS } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import {
  cliRequirePlugins,
  cliWaitForTransactions,
  PHONE_SYNC_MS
} from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import { tapFirm } from '../../../rigs/tap'
import {
  openWalletTransactions,
  txRowId,
  waitForTxRow
} from '../../../rigs/txDetails'
import { buttonNamed, literal, namedRow } from '../../../rigs/walletMenu'

/** The standing wallet's type, its plugin and the code its row shows. */
const STANDING_TYPE = 'wallet:bitcoin'
const STANDING_PLUGIN = 'bitcoin'
const STANDING_CODE = 'BTC'

/**
 * What the row of a send with no payee shows, which is its id too
 * (`transaction_sent_1s`): the transaction the old flow opened.
 */
const SENT_ROW = 'Sent Bitcoin'

/** The wallet scene's header, and the link over its recent transactions. */
const WALLET_TITLE = 'Bitcoin Network'
const SEE_ALL = 'See All'

/** The details scene's tiles, from the top, in the three parts the scene is read in. */
const TOP_TILES = [
  'Recipient Name',
  'Bitcoin Amount',
  'Amount in USD',
  'Amount at Current Price',
  'Date',
  'Wallet'
]
const MIDDLE_TILES = [
  'Category',
  'Notes',
  'Transaction ID',
  'Recipient Addresses',
  'View Advanced Transaction Data'
]
/** These four and Device show only for a send an Edge app made. */
const ADVANCED_TILES = [
  'My Receive Addresses',
  'Fee Setting',
  'Fee Used',
  'Raw Transaction Bytes',
  'Device'
]
const DONE = 'Done'

/**
 * How long a phone has to list the standing wallet's first transaction, as in
 * sync/crossDevice/standingKeys: twice the sign-in's sync wait.
 */
const PHONE_HISTORY_MS = 2 * PHONE_SYNC_MS
/** How long a scroll down a scene may take to bring a tile up. */
const SCROLL_WAIT_MS = 60000

/**
 * Case: C999000.
 *
 * Ported from maestro/10-assets/C999000-tx-details.yaml (C999000, "Navigate
 * to tx details and verify Tile headers"). That flow signed in to a tester
 * account whose "My Bitcoin" held a history. No fixture world has one, and
 * none can: a world's wallets are never funded. So this takes the standing
 * Bitcoin wallet, as sync/crossDevice/standingKeys does, and opens the same
 * kind of row the old flow did, a send with no payee.
 *
 * Not ported: the wallet's balance, "0.00003462 BTC", which was the tester
 * account's own and is no recorded fact of the standing wallet.
 *
 * Every checkpoint on the details scene takes `screenshot: false`: the scene
 * shows the real Transaction ID and addresses, which no run file may hold.
 */
export default defineHarness({
  id: 'wallets/transactions/details',
  title:
    "A sent transaction's details show every tile, and Done and back return to the wallet",
  kind: 'e2e',
  covers: [
    'src/components/scenes/TransactionDetailsScene.tsx',
    'src/components/scenes/TransactionListScene.tsx',
    'src/components/scenes/WalletDetailsScene.tsx',
    'src/components/cards/AdvancedDetailsCard.tsx',
    'src/components/rows/TxCryptoAmountRow.tsx',
    'src/components/themed/TransactionListRow.tsx',
    'e2e/runner/standingKeys.ts',
    'e2e/rigs/txDetails.ts',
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
  world: 'fresh',
  cli: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: 9,
  scenarios: {
    async tiles(ctx) {
      const device = ctx.device('phone')
      /** A tile's title and no more: "Date", not a text that holds it. */
      const tiles = (titles: string[]): ElementSelector[] =>
        titles.map(title => buttonNamed(ctx, title, 'phone'))
      const scrollTo = async (text: string): Promise<void> => {
        await device.scrollUntilVisible({
          element: { text },
          direction: 'DOWN',
          timeout: SCROLL_WAIT_MS
        })
        await device.waitForAnimationToEnd({})
      }

      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, [STANDING_PLUGIN])
      const standing = await ctx.standingKeys(STANDING_TYPE)
      const wallet = { name: standing.name, code: STANDING_CODE }
      await cliWaitForTransactions(
        ctx,
        standing.walletId,
        standing.transactions
      )

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await ctx.checkpoint('signed-in', {
        on: 'phone',
        expect: [
          { ...namedRow(wallet.name, wallet.code), timeout: PHONE_SYNC_MS }
        ]
      })

      await openWalletTransactions(ctx, wallet, 'phone')
      await waitForTxRow(ctx, undefined, 'phone', PHONE_HISTORY_MS)
      await ctx.checkpoint('wallet', {
        on: 'phone',
        expect: [{ text: WALLET_TITLE }]
      })

      // The recent transactions lie under the chart, and the whole history
      // behind See All, where an iPhone's rows are found as Android's are:
      await scrollTo(SEE_ALL)
      await tapFirm(device, buttonNamed(ctx, SEE_ALL, 'phone'))
      await device.waitForAnimationToEnd({})
      const sent = { id: literal(txRowId(SENT_ROW)) }
      await device.scrollUntilVisible({
        element: sent,
        direction: 'DOWN',
        timeout: SCROLL_WAIT_MS
      })
      await device.waitForAnimationToEnd({})
      await tapFirm(device, sent)

      await ctx.checkpoint('details', {
        on: 'phone',
        screenshot: false,
        expect: tiles(TOP_TILES).map((tile, i) =>
          i === 0 ? { ...tile, timeout: ELEMENT_TIMEOUT_MS } : tile
        )
      })

      await scrollTo(MIDDLE_TILES[MIDDLE_TILES.length - 1])
      await ctx.checkpoint('details-middle', {
        on: 'phone',
        screenshot: false,
        expect: tiles(MIDDLE_TILES)
      })

      await scrollTo(DONE)
      await ctx.checkpoint('details-advanced', {
        on: 'phone',
        screenshot: false,
        expect: [...tiles(ADVANCED_TILES), buttonNamed(ctx, DONE, 'phone')]
      })

      // Done goes back to the history, and back from there to the wallet:
      await tapFirm(device, buttonNamed(ctx, DONE, 'phone'))
      await device.waitForAnimationToEnd({})
      await ctx.checkpoint('history', {
        on: 'phone',
        expect: [sent, { text: TOP_TILES[0], absent: true }]
      })
      await goBack(ctx, 'phone')
      await ctx.checkpoint('back-at-the-wallet', {
        on: 'phone',
        expect: [{ text: WALLET_TITLE }, { text: SEE_ALL }]
      })
    }
  }
})
