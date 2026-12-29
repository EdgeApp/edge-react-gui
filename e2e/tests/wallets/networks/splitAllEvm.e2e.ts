import type { ElementSelector } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  createSelected,
  leaveCreateList,
  openCreateList,
  requirePicked,
  selectAssets
} from '../../../rigs/createWallet'
import { cliRequirePlugins } from '../../../rigs/edgeCli'
import { makeLap } from '../../../rigs/lap'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { peerAddress, waitForPeer } from '../../../rigs/peerWallets'
import { tapFirm } from '../../../rigs/tap'
import type { NamedWallet } from '../../../rigs/walletList'
import {
  chooseInMenu,
  namedRow,
  openWalletMenu,
  waitForRows
} from '../../../rigs/walletMenu'
import {
  WALLET_TYPES,
  walletTypeGroups,
  type WalletTypeRow
} from '../../../rigs/walletTypes'

const ETHER = { name: 'My Ether', code: 'ETH' }

/**
 * The networks C000048 split an Ethereum wallet to, in its order, each with
 * the currency code its wallet's row has. Robinhood Chain's is ETH, by the
 * `currencyInfo` of edge-currency-accountbased 4.111.1
 * (`src/ethereum/info/robinhoodInfo.ts`), a version `package.json` allows.
 */
const EVM_SPLITS: Array<{ pluginId: string; code: string }> = [
  { pluginId: 'zksync', code: 'ETH' },
  { pluginId: 'optimism', code: 'ETH' },
  { pluginId: 'ethereumclassic', code: 'ETC' },
  { pluginId: 'rsk', code: 'RBTC' },
  { pluginId: 'fantom', code: 'FTM' },
  { pluginId: 'polygon', code: 'POL' },
  { pluginId: 'avalanche', code: 'AVAX' },
  { pluginId: 'binancesmartchain', code: 'BNB' },
  { pluginId: 'bobevm', code: 'ETH' },
  { pluginId: 'robinhood', code: 'ETH' },
  { pluginId: 'abstract', code: 'ETH' },
  { pluginId: 'arbitrum', code: 'ETH' },
  { pluginId: 'base', code: 'ETH' },
  { pluginId: 'celo', code: 'CELO' },
  { pluginId: 'ethereumpow', code: 'ETHW' },
  { pluginId: 'filecoinfevm', code: 'FIL' },
  { pluginId: 'hyperevm', code: 'HYPE' },
  { pluginId: 'pulsechain', code: 'PLS' },
  { pluginId: 'sonic', code: 'S' }
]

/** A network's one row of the create list, which the split list has too. */
function rowOf(pluginId: string): WalletTypeRow {
  const entry = WALLET_TYPES[pluginId]
  if (!Array.isArray(entry) || entry.length !== 1) {
    throw new Error(`${pluginId} has not one row in rigs/walletTypes.ts`)
  }
  return entry[0]
}

const SPLIT_ROWS = EVM_SPLITS.map(({ pluginId }) => rowOf(pluginId))

/** What the app calls each wallet split from My Ether. */
const SPLIT_WALLETS: NamedWallet[] = EVM_SPLITS.map(({ pluginId, code }) => ({
  name: `${rowOf(pluginId).name} (Split from ${ETHER.name})`,
  code
}))

/** Twice the 8.6 s the slower phone took at most for one wallet, rounded up. */
const CREATE_WAIT_MS = 30000
/**
 * For the nineteen splits, which the app makes before it goes back to the
 * list. Not measured: the old flow gave the wallet list 60 s to come back,
 * and this is twice that.
 */
const SPLIT_WAIT_MS = 120000
/** Not measured: over twice the 71 s that 71 created wallets took to reach the peer. */
const PEER_WAIT_MS = 180000

const row = ({ name, code }: NamedWallet): ElementSelector =>
  namedRow(name, code)

/**
 * Case: C000048.
 *
 * Ported from maestro/07-wallets/C000048-split-all-evm.yaml ("Split EVM
 * networks available"). That flow signed up in the app with one Ethereum
 * wallet, opened its menu's Split Wallet, scrolled to and tapped each of
 * nineteen EVM networks, split, and checked that the wallet list came back
 * with no error on it. Here the account is made for the run, the wallet is
 * created in the app, each network is found by search, and the split wallets
 * are then proved by name on the phone and by address on the peer.
 */
export default defineHarness({
  id: 'wallets/networks/splitAllEvm',
  title:
    'An Ethereum wallet splits to every EVM network of the old suite at once',
  kind: 'e2e',
  covers: [
    'src/components/scenes/CreateWalletSelectCryptoScene.tsx',
    'src/components/scenes/CreateWalletEditNameScene.tsx',
    'src/components/modals/WalletListMenuModal.tsx',
    'src/actions/WalletListMenuActions.tsx',
    'src/selectors/getCreateWalletList.ts',
    'src/constants/WalletAndCurrencyConstants.ts',
    'src/util/corePluginsTable.ts',
    'e2e/rigs/createWallet.ts',
    'e2e/rigs/lap.ts',
    'e2e/rigs/peerWallets.ts',
    'e2e/rigs/readHierarchy.ts',
    'e2e/rigs/readUntil.ts',
    'e2e/rigs/walletMenu.ts',
    'e2e/rigs/walletTypes.ts'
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
  minutes: 15,
  scenarios: {
    async everyNetwork(ctx) {
      const lap = makeLap(ctx)
      const device = ctx.device('phone')

      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, [
        'ethereum',
        ...EVM_SPLITS.map(({ pluginId }) => pluginId)
      ])
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      lap('sign-in')

      await openCreateList(ctx, 'phone')
      await selectAssets(
        ctx,
        [{ search: 'Ethereum', rows: ['create-wallet:ethereum-ethereum'] }],
        'phone'
      )
      await createSelected(
        ctx,
        { names: [ETHER.name], waitMs: CREATE_WAIT_MS },
        'phone'
      )
      await ctx.checkpoint('ethereum-created', {
        on: 'phone',
        expect: [row(ETHER)]
      })
      lap('ethereum wallet')

      await openWalletMenu(ctx, ETHER.name, ETHER.code, 'phone')
      await chooseInMenu(ctx, 'split', 'phone')
      await ctx.checkpoint('split-list', {
        on: 'phone',
        expect: [{ text: 'Split Wallet' }, { text: 'Search Wallets' }]
      })
      await selectAssets(ctx, walletTypeGroups(SPLIT_ROWS), 'phone')
      lap('selection')

      await leaveCreateList(device)
      await ctx.checkpoint('split-explained', {
        on: 'phone',
        expect: [
          {
            text: 'EVM-compatible networks share the same keys and public address'
          },
          { id: 'splitWalletConfirmButton' }
        ]
      })
      await requirePicked(
        ctx,
        SPLIT_WALLETS.map(({ name }) => name),
        'phone'
      )
      await tapFirm(device, { id: 'splitWalletConfirmButton' })
      await waitForRows(ctx, { listed: [ETHER, ...SPLIT_WALLETS] }, 'phone', {
        waitMs: SPLIT_WAIT_MS
      })
      // Its invariants are the old flow's look for an error on the list:
      await ctx.checkpoint('split', { on: 'phone', expect: [row(ETHER)] })
      lap('split')

      const evm = [ETHER, ...SPLIT_WALLETS].map(({ name }) => name)
      const split = await waitForPeer(
        ctx,
        'wallet of each split',
        ({ loaded }) =>
          evm
            .filter(name => !loaded.some(wallet => wallet.name === name))
            .map(name => `no ${name} loaded`),
        { waitMs: PEER_WAIT_MS }
      )
      const addresses = new Set<string>()
      for (const { id, name } of split.loaded) {
        if (evm.includes(name)) {
          addresses.add((await peerAddress(ctx, id)).toLowerCase())
        }
      }
      if (addresses.size !== 1) {
        throw new CheckpointFailure(
          `My Ether and its ${SPLIT_WALLETS.length} splits have ${addresses.size} addresses, not one`
        )
      }
      lap('split on the peer')
    }
  }
})
