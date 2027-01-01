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
import { goBack, openAssets } from '../../../rigs/navigation'
import {
  peerAddress,
  peerHasType,
  waitForPeer
} from '../../../rigs/peerWallets'
import { logoutAndBack } from '../../../rigs/relogin'
import { openSettingsRow } from '../../../rigs/settings'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'
import type { NamedWallet } from '../../../rigs/walletList'
import {
  archiveWallet,
  buttonNamed,
  chooseInMenu,
  literal,
  namedRow,
  openRestoreWallets,
  openWalletMenu,
  renameWallet,
  togglePause,
  waitForPaused,
  waitForRows
} from '../../../rigs/walletMenu'

const BITCOIN = { name: 'My Bitcoin', code: 'BTC' }
const RENAMED = { name: 'Renamed BTC', code: 'BTC' }
const ETHER = { name: 'My Ether', code: 'ETH' }

/** What My Ether splits to. */
const POLYGON = { name: 'My Polygon (Split from My Ether)', code: 'POL' }
const ARBITRUM = { name: 'My Arbitrum (Split from My Ether)', code: 'ETH' }
const BASE = { name: 'My Base (Split from My Ether)', code: 'ETH' }
/** The types of the two that are archived, in an account with no other of either. */
const POLYGON_TYPE = 'wallet:polygon'
const ARBITRUM_TYPE = 'wallet:arbitrum'

/** The three on the create list, each found by its own search. */
const SPLITS = [
  { search: 'Polygon', rows: ['create-wallet:polygon-polygon'] },
  { search: 'Arbitrum One', rows: ['create-wallet:arbitrum-arbitrum'] },
  { search: 'Base', rows: ['create-wallet:base-base'] }
]

/** The archived list shows an asset's name, and no wallet's own. */
const ARCHIVED = [{ text: 'Polygon' }, { text: 'Arbitrum One' }]

/** Twice the 8.6 s the slower phone took at most for one wallet, rounded up. */
const CREATE_WAIT_MS = 30000
/**
 * For the three splits, which the app makes before it goes back to the list.
 * It is more than twice the 12.8 s that importing 12 wallets took at most: the
 * splits' own time was not measured apart from the steps around them.
 */
const SPLIT_WAIT_MS = 30000
/** Twice the 85 s that 3 split wallets took at most to reach the peer, rounded up. */
const PEER_WAIT_MS = 180000

const row = ({ name, code }: NamedWallet): ElementSelector =>
  namedRow(name, code)

/**
 * A wallet's life in an account that starts with none. No wallet is ever
 * funded, so no balance is read.
 */
export default defineHarness({
  id: 'wallets/manage/lifecycle',
  title:
    'A wallet is created, renamed, paused and split, its splits are archived, a new login keeps it so, and one is restored',
  kind: 'e2e',
  covers: [
    'src/components/scenes/CreateWalletSelectCryptoScene.tsx',
    'src/components/scenes/CreateWalletEditNameScene.tsx',
    'src/components/scenes/CreateWalletCompletionScene.tsx',
    'src/selectors/getCreateWalletList.ts',
    'src/actions/CreateWalletActions.tsx',
    'src/actions/WalletListMenuActions.tsx',
    'src/actions/DeleteWalletModalActions.tsx',
    'src/components/modals/ButtonsModal.tsx',
    'src/components/modals/WalletListMenuModal.tsx',
    'src/components/modals/WalletSettingsModal.tsx',
    'src/components/scenes/WalletRestoreScene.tsx',
    'src/components/scenes/WalletListScene.tsx',
    'src/components/cards/WalletRestoreCard.tsx',
    'src/components/themed/WalletListCurrencyRow.tsx',
    'e2e/rigs/createWallet.ts',
    'e2e/rigs/lap.ts',
    'e2e/rigs/peerWallets.ts',
    'e2e/rigs/readHierarchy.ts',
    'e2e/rigs/readUntil.ts',
    'e2e/rigs/relogin.ts',
    'e2e/rigs/settings.ts',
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
  minutes: 18,
  scenarios: {
    async createRenameArchiveRestore(ctx) {
      const lap = makeLap(ctx)
      const device = ctx.device('phone')

      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, [
        'bitcoin',
        'ethereum',
        'polygon',
        'arbitrum',
        'base'
      ])
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      lap('sign-in')

      const create = async (
        search: string,
        key: string,
        name: string
      ): Promise<void> => {
        await openCreateList(ctx, 'phone')
        await selectAssets(ctx, [{ search, rows: [key] }], 'phone')
        await createSelected(
          ctx,
          { names: [name], waitMs: CREATE_WAIT_MS },
          'phone'
        )
      }
      await create(
        'Bitcoin Segwit',
        'create-wallet:bitcoin-bip49-bitcoin',
        BITCOIN.name
      )
      await ctx.checkpoint('first-wallet-created', {
        on: 'phone',
        expect: [row(BITCOIN)]
      })
      lap('first wallet')

      await openWalletMenu(ctx, BITCOIN.name, BITCOIN.code, 'phone')
      await chooseInMenu(ctx, 'delete', 'phone')
      await ctx.checkpoint('last-wallet-refused', {
        on: 'phone',
        expect: [
          { text: 'Cannot Archive Wallet' },
          { text: literal('At least one wallet required in this account.') }
        ]
      })
      await tapFirm(device, buttonNamed(ctx, 'OK', 'phone'))
      await waitForRows(ctx, { listed: [BITCOIN] }, 'phone')
      await ctx.checkpoint('last-wallet-kept', {
        on: 'phone',
        expect: [row(BITCOIN), { text: 'Cannot Archive Wallet', absent: true }]
      })
      lap('last wallet')

      await create('Ethereum', 'create-wallet:ethereum-ethereum', ETHER.name)
      await renameWallet(ctx, BITCOIN, RENAMED.name, 'phone')
      await ctx.checkpoint('renamed', {
        on: 'phone',
        expect: [row(RENAMED), row(ETHER)]
      })
      lap('second wallet and rename')

      await togglePause(ctx, RENAMED, true, 'phone')
      await ctx.checkpoint('paused', {
        on: 'phone',
        expect: [row(RENAMED), { text: 'Wallet Paused' }]
      })
      lap('pause')

      await openWalletMenu(ctx, ETHER.name, ETHER.code, 'phone')
      await chooseInMenu(ctx, 'split', 'phone')
      await selectAssets(ctx, SPLITS, 'phone')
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
        [POLYGON, ARBITRUM, BASE].map(({ name }) => name),
        'phone'
      )
      await tapFirm(device, { id: 'splitWalletConfirmButton' })
      await waitForRows(ctx, { listed: [POLYGON, ARBITRUM, BASE] }, 'phone', {
        waitMs: SPLIT_WAIT_MS
      })
      await ctx.checkpoint('split', { on: 'phone', expect: [row(ETHER)] })
      lap('split')

      const evm = [ETHER, POLYGON, ARBITRUM, BASE].map(({ name }) => name)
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
          `My Ether and its splits have ${addresses.size} addresses, not one`
        )
      }
      lap('split on the peer')

      await archiveWallet(ctx, POLYGON, {}, 'phone')
      await archiveWallet(
        ctx,
        ARBITRUM,
        { listed: [BASE, ETHER], notListed: [POLYGON] },
        'phone'
      )
      await ctx.checkpoint('archived', { on: 'phone', expect: [row(ETHER)] })
      lap('archive')

      // The pause went to the same repository before the archiving did, so
      // once the peer has the one, the server has the other:
      await waitForPeer(
        ctx,
        'renamed wallet without the archived ones',
        peer => [
          ...(peer.loaded.some(({ name }) => name === RENAMED.name)
            ? []
            : [`no ${RENAMED.name} loaded`]),
          ...[POLYGON_TYPE, ARBITRUM_TYPE]
            .filter(type => peerHasType(peer, type))
            .map(type => `${type} still active`)
        ],
        { waitMs: PEER_WAIT_MS }
      )
      lap('archive on the peer')
      await logoutAndBack(ctx, account, 'phone')
      await openAssets(ctx, 'phone')
      await waitForPaused(ctx, RENAMED, true, 'phone')
      await waitForRows(
        ctx,
        {
          listed: [RENAMED, ETHER, BASE],
          notListed: [BITCOIN, POLYGON, ARBITRUM]
        },
        'phone'
      )
      await ctx.checkpoint('kept-by-a-new-login', {
        on: 'phone',
        expect: [row(RENAMED), { text: 'Wallet Paused' }]
      })
      await togglePause(ctx, RENAMED, false, 'phone')
      lap('new login')

      await openRestoreWallets(ctx, 'phone')
      await ctx.checkpoint('archived-list-from-assets', {
        on: 'phone',
        expect: ARCHIVED
      })
      await goBack(ctx, 'phone')
      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone')
      await openSettingsRow(device, 'Restore Wallets')
      await ctx.checkpoint('archived-list-from-settings', {
        on: 'phone',
        expect: ARCHIVED
      })
      await tapFirm(device, { text: 'Polygon' })
      await tapFirm(device, buttonNamed(ctx, 'Restore', 'phone'))
      await tapFirm(device, buttonNamed(ctx, 'Confirm', 'phone'))
      await waitForRows(
        ctx,
        { listed: [POLYGON, BASE], notListed: [ARBITRUM] },
        'phone'
      )
      await ctx.checkpoint('one-restored', {
        on: 'phone',
        expect: [row(RENAMED)]
      })
      // The phone's row of a wallet still loading has no name, so the peer
      // says that Arbitrum is not active. It counts from the one answer that
      // has Polygon back: the app writes every wallet it restores in one
      // change, and the peer lists each active wallet, loaded or not, by type.
      const restored = await waitForPeer(
        ctx,
        'restored wallet',
        ({ loaded, unloaded }) => [
          ...(loaded.some(({ name }) => name === POLYGON.name)
            ? []
            : [`no ${POLYGON.name} loaded`]),
          ...(unloaded.includes('') ? ['a wallet of unknown type'] : [])
        ],
        { waitMs: PEER_WAIT_MS }
      )
      if (peerHasType(restored, ARBITRUM_TYPE)) {
        throw new CheckpointFailure(
          'My Arbitrum is active again on the peer, which was not chosen to be restored'
        )
      }
      lap('restore')
    }
  }
})
