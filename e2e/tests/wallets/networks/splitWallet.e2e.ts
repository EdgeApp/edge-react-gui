import { ONE_RUN_WALLET } from '../../../core/context'
import type { ElementSelector } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  importSelected,
  leaveCreateList,
  NEXT_BUTTON,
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
import { seedWallets } from '../../../rigs/seedAddresses'
import { tapFirm } from '../../../rigs/tap'
import type { NamedWallet } from '../../../rigs/walletList'
import {
  chooseInMenu,
  literal,
  namedRow,
  openWalletMenu,
  waitForRows
} from '../../../rigs/walletMenu'

/** The wallet `ctx.oneRunSeed` makes, as the app lists it. */
const ONE_RUN_ROW = namedRow(ONE_RUN_WALLET, 'BTC')
/** As in `wallets/import/seed`: over twice the 22.9 s its name took at most. */
const NAME_WAIT_MS = 60000

/** The wallet the seed is imported into, and what it splits to. */
const BASE = { name: 'My Base', code: 'ETH' }
const SPLIT_ETHER = { name: 'My Ether (Split from My Base)', code: 'ETH' }
const ETHEREUM_TYPE = 'wallet:ethereum'

/** A name typed into the rename modal and then given up. */
const DISCARDED_NAME = 'Not kept'

/** Over twice the 12.8 s the slower phone took to import 12 wallets. */
const IMPORT_WAIT_MS = 30000
/** As `wallets/manage/lifecycle` gives its three splits. */
const SPLIT_WAIT_MS = 30000
/** As `wallets/manage/lifecycle` gives its splits to reach the peer. */
const PEER_WAIT_MS = 180000

const row = ({ name, code }: NamedWallet): ElementSelector =>
  namedRow(name, code)

/**
 * Case: C000037.
 *
 * Ported from maestro/07-wallets/C000037-split-wallets.yaml ("Split
 * wallets"). That flow signed up in the app, imported the suite's funded
 * tester seed into Base, split My Base to Ethereum, opened the new wallet's
 * rename modal and closed it, split, and then waited, without failing, for
 * the Ether the seed holds to show as the new wallet's balance.
 *
 * Here the seed is made for the run and is never funded, so no balance is
 * read. In its place the peer says that the split wallet has the address of
 * My Base, and that it is the address the seed gives an Ethereum wallet. The
 * flow's Litecoin to Bitcoin split was commented out there, and is not here.
 *
 * The seed is on the screen during `importSelected` alone; no checkpoint is
 * taken there, and with `showsKeys` Mason captures nothing of a step that
 * fails.
 */
export default defineHarness({
  id: 'wallets/networks/splitWallet',
  title:
    'An imported Base wallet splits to an Ethereum wallet with its address',
  kind: 'e2e',
  covers: [
    'src/components/scenes/CreateWalletSelectCryptoScene.tsx',
    'src/components/scenes/CreateWalletEditNameScene.tsx',
    'src/components/scenes/CreateWalletImportScene.tsx',
    'src/components/scenes/CreateWalletCompletionScene.tsx',
    'src/components/modals/WalletListMenuModal.tsx',
    'src/components/modals/WalletSettingsModal.tsx',
    'src/actions/WalletListMenuActions.tsx',
    'src/selectors/getCreateWalletList.ts',
    'e2e/runner/oneRun.ts',
    'e2e/rigs/createWallet.ts',
    'e2e/rigs/lap.ts',
    'e2e/rigs/peerWallets.ts',
    'e2e/rigs/readHierarchy.ts',
    'e2e/rigs/readUntil.ts',
    'e2e/rigs/seedAddresses.ts',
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
  showsKeys: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: 12,
  scenarios: {
    async baseToEthereum(ctx) {
      const lap = makeLap(ctx)
      const device = ctx.device('phone')

      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, ['bitcoin', 'base', 'ethereum'])
      const seed = await ctx.oneRunSeed('wallet:bitcoin')
      lap('account and seed')

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await ctx.checkpoint('one-run-wallet-listed', {
        on: 'phone',
        expect: [{ ...ONE_RUN_ROW, timeout: NAME_WAIT_MS }]
      })
      lap('sign-in')

      await openCreateList(ctx, 'phone')
      await selectAssets(
        ctx,
        [{ search: 'Base', rows: ['create-wallet:base-base'] }],
        'phone'
      )
      await importSelected(
        ctx,
        { names: [BASE.name], importText: seed, waitMs: IMPORT_WAIT_MS },
        'phone'
      )
      await ctx.checkpoint('import-complete', {
        on: 'phone',
        expect: [
          { text: 'Migrate' },
          NEXT_BUTTON,
          { text: 'Import Key Failed', absent: true }
        ]
      })
      await tapFirm(device, NEXT_BUTTON)
      await waitForRows(ctx, { listed: [BASE] }, 'phone')
      lap('import')

      await openWalletMenu(ctx, BASE.name, BASE.code, 'phone')
      await chooseInMenu(ctx, 'split', 'phone')
      await ctx.checkpoint('split-list', {
        on: 'phone',
        expect: [{ text: 'Split Wallet' }, { text: 'Search Wallets' }]
      })
      await selectAssets(
        ctx,
        [{ search: 'Ethereum', rows: ['create-wallet:ethereum-ethereum'] }],
        'phone'
      )
      await leaveCreateList(device)
      await ctx.checkpoint('split-explained', {
        on: 'phone',
        expect: [
          { text: 'Split Wallet' },
          {
            text: 'EVM-compatible networks share the same keys and public address'
          },
          { text: 'Tap on wallet to edit name' },
          { text: literal(SPLIT_ETHER.name) },
          { id: 'splitWalletConfirmButton' }
        ]
      })
      await requirePicked(ctx, [SPLIT_ETHER.name], 'phone')
      lap('selection')

      // The old flow could not read the field, so it typed a name and closed
      // the modal without Done. The name must then be the one it was:
      await tapFirm(device, { text: literal(SPLIT_ETHER.name) })
      await ctx.checkpoint('rename-modal', {
        on: 'phone',
        expect: [
          { text: 'Wallet Settings' },
          { id: 'walletSettingsNameInput.textInput' },
          { id: 'walletSettingsDoneButton' }
        ]
      })
      await tapFirm(device, { id: 'walletSettingsNameInput.clearIcon' })
      await tapFirm(device, { id: 'walletSettingsNameInput.textInput' })
      await device.inputText({ text: DISCARDED_NAME })
      // Puts the keyboard away, and only leaves the field:
      await device.pressKey({ key: 'Enter' })
      await tapFirm(device, { id: 'modal-close-button' })
      await ctx.checkpoint('rename-given-up', {
        on: 'phone',
        expect: [
          { text: literal(SPLIT_ETHER.name) },
          { text: DISCARDED_NAME, absent: true },
          { id: 'splitWalletConfirmButton' }
        ]
      })
      lap('rename modal')

      await tapFirm(device, { id: 'splitWalletConfirmButton' })
      await waitForRows(ctx, { listed: [BASE, SPLIT_ETHER] }, 'phone', {
        waitMs: SPLIT_WAIT_MS
      })
      await ctx.checkpoint('split', { on: 'phone', expect: [row(BASE)] })
      lap('split')

      const names = [BASE.name, SPLIT_ETHER.name]
      const peer = await waitForPeer(
        ctx,
        'My Base and the wallet split from it',
        ({ loaded }) =>
          names
            .filter(name => !loaded.some(wallet => wallet.name === name))
            .map(name => `no ${name} loaded`),
        { waitMs: PEER_WAIT_MS }
      )
      const addresses: Record<string, string> = {}
      for (const { id, name, type } of peer.loaded) {
        if (!names.includes(name)) continue
        if (name === SPLIT_ETHER.name && type !== ETHEREUM_TYPE) {
          throw new CheckpointFailure(
            `${SPLIT_ETHER.name} is a ${type} on the peer, not a ${ETHEREUM_TYPE}`
          )
        }
        addresses[name] = await peerAddress(ctx, id)
      }
      // Never quoted: they are the one-run seed's.
      const base = addresses[BASE.name] ?? ''
      const ether = addresses[SPLIT_ETHER.name] ?? ''
      if (base === '' || base.toLowerCase() !== ether.toLowerCase()) {
        throw new CheckpointFailure(
          `${SPLIT_ETHER.name} does not have the address of ${BASE.name}`
        )
      }
      if (!seedWallets(seed).isAddress(ETHEREUM_TYPE, ether)) {
        throw new CheckpointFailure(
          `${SPLIT_ETHER.name} does not have the address the imported seed gives an Ethereum wallet`
        )
      }
      lap('split on the peer')
    }
  }
})
