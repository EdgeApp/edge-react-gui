import { defineHarness } from '../../../core/e2eSpec'
import { BlockedError } from '../../../core/result'
import { balanceText, cliSyncedBalance } from '../../../rigs/balances'
import {
  cliRequirePlugins,
  cliWaitForTransactions,
  PHONE_SYNC_MS
} from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import type { NamedWallet } from '../../../rigs/walletList'
import { openWallet, waitForRows } from '../../../rigs/walletMenu'

/** A UTXO chain of the old flow: its plugin, its wallet type and its code. */
interface UtxoChain {
  pluginId: string
  type: string
  /** The currency code, which is also the name of its display denomination. */
  code: string
}

const chain = (pluginId: string, code: string): UtxoChain => ({
  pluginId,
  type: `wallet:${pluginId}`,
  code
})

/**
 * The twelve chains the old flow read, in its order. Firo's plugin keeps its
 * old name, zcoin.
 */
const CHAINS: UtxoChain[] = [
  chain('zcoin', 'FIRO'),
  chain('digibyte', 'DGB'),
  chain('dogecoin', 'DOGE'),
  chain('ravencoin', 'RVN'),
  chain('bitcoincash', 'BCH'),
  chain('dash', 'DASH'),
  chain('qtum', 'QTUM'),
  chain('bitcoingold', 'BTG'),
  chain('litecoin', 'LTC'),
  chain('bitcoin', 'BTC'),
  chain('vertcoin', 'VTC'),
  chain('pivx', 'PIVX')
]

/** A standing wallet the phone is to show, with what the CLI says it holds. */
interface Held {
  chain: UtxoChain
  wallet: NamedWallet
  /** The CLI's balance, a plain decimal in the display denomination. */
  balance: string
}

/**
 * How long a wallet's own scene has to show the balance the CLI read: the
 * phone's engine reads the chain's own servers, which this stack does not
 * run, and the old flow gave its first wallet 50 s. Twice the sign-in's sync
 * wait, as `sync/crossDevice/standingKeys` gives a history. Not measured:
 * this spec has not run.
 */
const PHONE_BALANCE_MS = 2 * PHONE_SYNC_MS

/**
 * Case: C184035.
 *
 * Ported from maestro/10-assets/C184035-utxo-01.yaml (C184035, "UTXO Assets
 * balances load and show correctly"). That flow signed in to a funded tester
 * account and compared each of twelve wallets' balances with a number
 * written in the flow, which went stale whenever the account moved. A stack
 * serves no chain data, a world's wallets are empty, and a secret world takes
 * only Bitcoin, Litecoin and Dogecoin of these chains (`SPEND_READERS`). So
 * this reads standing wallets, which hold real transactions and come from
 * the same tester accounts, and takes each expected balance from the CLI,
 * signed in to the same account, once its own wallet has synced.
 *
 * Not ported: the written amounts themselves. The phone and the CLI run the
 * same currency plugins, so this proves that the app shows the balance its
 * engine worked out, and not that the engine is right about the chain.
 *
 * It sends nothing: the old flow only read, and `ctx.standingKeys` refuses
 * every spend from its first call on.
 */
export default defineHarness({
  id: 'assets/balances/utxo',
  title:
    "Each UTXO standing wallet's own scene shows the balance the CLI reads for it",
  kind: 'e2e',
  covers: [
    'src/components/themed/TransactionListTop.tsx',
    'src/components/scenes/TransactionListScene.tsx',
    'src/components/scenes/WalletListScene.tsx',
    'src/components/themed/WalletListCurrencyRow.tsx',
    'src/util/corePluginsTable.ts',
    'src/cli/commands/wallet.ts',
    'src/cli/engine/routes/wallets.ts',
    'e2e/runner/standingKeys.ts',
    'e2e/rigs/balances.ts',
    'e2e/rigs/edgeCli.ts',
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
  minutes: 20,
  scenarios: {
    async standingWallets(ctx) {
      const account = await ctx.freshAccount()
      await cliRequirePlugins(
        ctx,
        CHAINS.map(({ pluginId }) => pluginId)
      )

      // Each chain's standing wallet goes into the account before the phone
      // signs in, so its first sync brings them all. A chain with no stored
      // key is the testing Space's to mend: the others are still read, and
      // the scenario ends blocked, naming every such chain.
      const held: Held[] = []
      const blocked: string[] = []
      for (const chain of CHAINS) {
        let standing
        try {
          standing = await ctx.standingKeys(chain.type)
        } catch (error: unknown) {
          if (!(error instanceof BlockedError)) throw error
          blocked.push(`${chain.code}: ${error.message}`)
          continue
        }
        // The peer has the stored history, and has finished its sync, before
        // its balance is taken as the one to expect:
        await cliWaitForTransactions(
          ctx,
          standing.walletId,
          standing.transactions
        )
        held.push({
          chain,
          wallet: { name: standing.name, code: chain.code },
          balance: await cliSyncedBalance(ctx, standing.walletId)
        })
      }
      // With none at all there is nothing for a phone to show:
      if (held.length === 0) {
        throw new BlockedError(
          `No UTXO chain has a standing wallet: ${blocked.join('; ')}`
        )
      }

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      // The old flow waited for its first row and scrolled to each of the
      // others. Android lists only the rows on the screen, so the list is
      // read whole, with no checkpoint `expect` of a row that is off it:
      await waitForRows(
        ctx,
        { listed: held.map(({ wallet }) => wallet) },
        'phone',
        {
          waitMs: PHONE_SYNC_MS
        }
      )
      await ctx.checkpoint('wallets-listed', { on: 'phone' })

      // Each wallet's own scene, as the old flow opened it by a tap on its
      // row, shows the balance above its transactions. The first has the
      // whole wait; the others have synced meanwhile, and get it all the
      // same. Back is the header's, where the old flow tapped the Assets tab:
      for (const { chain, wallet, balance } of held) {
        await openWallet(ctx, wallet, 'phone')
        await ctx.checkpoint(`${chain.code.toLowerCase()}-balance`, {
          on: 'phone',
          expect: [
            {
              ...balanceText(balance, chain.code),
              timeout: PHONE_BALANCE_MS
            }
          ]
        })
        await goBack(ctx, 'phone')
      }

      if (blocked.length > 0) {
        throw new BlockedError(
          `${held.length} of ${CHAINS.length} UTXO chains were read, and ${
            blocked.length
          } have no standing wallet: ${blocked.join('; ')}`
        )
      }
    }
  }
})
