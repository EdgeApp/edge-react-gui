import type { ElementSelector } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  createSelected,
  openCreateList,
  selectAssets
} from '../../../rigs/createWallet'
import { cliRequirePlugins } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import { peerAddress, waitForPeer } from '../../../rigs/peerWallets'
import { logoutAndBack } from '../../../rigs/relogin'
import { openSettingsRow } from '../../../rigs/settings'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'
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
  waitForRows,
  type WalletName
} from '../../../rigs/walletMenu'

const BITCOIN = { name: 'My Bitcoin', code: 'BTC' }
const RENAMED = { name: 'Renamed BTC', code: 'BTC' }
const ETHER = { name: 'My Ether', code: 'ETH' }

/** What My Ether splits to, each found by its own search. */
const POLYGON = { name: 'My Polygon (Split from My Ether)', code: 'POL' }
const ARBITRUM = { name: 'My Arbitrum (Split from My Ether)', code: 'ETH' }
const BASE = { name: 'My Base (Split from My Ether)', code: 'ETH' }
const SPLITS = [
  { search: 'Polygon', rows: ['create-wallet:polygon-polygon'] },
  { search: 'Arbitrum One', rows: ['create-wallet:arbitrum-arbitrum'] },
  { search: 'Base', rows: ['create-wallet:base-base'] }
]

/** The archived list shows an asset's name, and no wallet's own. */
const ARCHIVED = [{ text: 'Polygon' }, { text: 'Arbitrum One' }]

/** Twice the 8.4 s the slower phone took at most for one wallet, rounded up. */
const CREATE_WAIT_MS = 30000
/** Twice the 81.4 s that 3 split wallets took at most to reach the peer, rounded up. */
const PEER_WAIT_MS = 180000

const row = ({ name, code }: WalletName): ElementSelector =>
  namedRow(name, code)

/**
 * A wallet's life in an account that starts with none. No wallet is ever
 * funded, so no balance is read.
 */
export default defineHarness({
  id: 'wallets/manage/lifecycle',
  title:
    'A wallet is created, renamed, paused, split, archived and restored, and a new login keeps it so',
  kind: 'e2e',
  covers: [
    'src/components/scenes/CreateWalletSelectCryptoScene.tsx',
    'src/components/scenes/CreateWalletEditNameScene.tsx',
    'src/components/scenes/CreateWalletCompletionScene.tsx',
    'src/selectors/getCreateWalletList.ts',
    'src/actions/CreateWalletActions.tsx',
    'src/actions/WalletListMenuActions.tsx',
    'src/components/modals/WalletListMenuModal.tsx',
    'src/components/modals/WalletSettingsModal.tsx',
    'src/components/scenes/WalletRestoreScene.tsx',
    'src/components/scenes/WalletListScene.tsx',
    'src/components/cards/WalletRestoreCard.tsx',
    'src/components/themed/WalletListCurrencyRow.tsx'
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
  minutes: 14,
  scenarios: {
    async createRenameArchiveRestore(ctx) {
      let lapped = Date.now()
      const lap = (part: string): void => {
        const now = Date.now()
        ctx.log(`${part}: ${(now - lapped) / 1000} s`)
        lapped = now
      }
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

      const create = async (search: string, key: string): Promise<void> => {
        await openCreateList(ctx, 'phone')
        await selectAssets(ctx, [{ search, rows: [key] }], 'phone')
        await createSelected(ctx, { waitMs: CREATE_WAIT_MS }, 'phone')
      }
      await create('Bitcoin Segwit', 'create-wallet:bitcoin-bip49-bitcoin')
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

      await create('Ethereum', 'create-wallet:ethereum-ethereum')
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
      await tapFirm(device, { id: 'nextButton' })
      await ctx.checkpoint('split-explained', {
        on: 'phone',
        expect: [
          {
            text: 'EVM-compatible networks share the same keys and public address'
          },
          { id: 'splitWalletConfirmButton' }
        ]
      })
      await tapFirm(device, { id: 'splitWalletConfirmButton' })
      await waitForRows(ctx, { listed: [POLYGON, ARBITRUM, BASE] }, 'phone')
      await ctx.checkpoint('split', { on: 'phone', expect: [row(ETHER)] })
      lap('split')

      const evm = [ETHER, POLYGON, ARBITRUM, BASE].map(({ name }) => name)
      const split = await waitForPeer(
        ctx,
        'wallet of each split',
        wallets =>
          evm.every(name => wallets.some(wallet => wallet.name === name)),
        { waitMs: PEER_WAIT_MS }
      )
      const addresses = new Set<string>()
      for (const { id, name } of split) {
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
        wallets => {
          const names = wallets.map(({ name }) => name)
          return (
            names.includes(RENAMED.name) &&
            !names.includes(POLYGON.name) &&
            !names.includes(ARBITRUM.name)
          )
        },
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
      await tapFirm(device, { text: '^Restore$' })
      await tapFirm(device, { text: '^Confirm$' })
      await waitForRows(
        ctx,
        { listed: [POLYGON, BASE], notListed: [ARBITRUM] },
        'phone'
      )
      await ctx.checkpoint('one-restored', {
        on: 'phone',
        expect: [row(RENAMED)]
      })
      // Android lists only the rows on the screen, so the peer says it too:
      const restored = await waitForPeer(
        ctx,
        'restored wallet',
        wallets => wallets.some(({ name }) => name === POLYGON.name),
        { waitMs: PEER_WAIT_MS }
      )
      if (restored.some(({ type }) => type === 'wallet:arbitrum')) {
        throw new CheckpointFailure(
          'The peer lists My Arbitrum again, which was not chosen to be restored'
        )
      }
      lap('restore')
    }
  }
})
