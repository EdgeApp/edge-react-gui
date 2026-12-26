import type { OneRunKey } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  importSelected,
  NEXT_BUTTON,
  openCreateList,
  selectAssets
} from '../../../rigs/createWallet'
import { cliRequirePlugins } from '../../../rigs/edgeCli'
import { makeLap } from '../../../rigs/lap'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import {
  peerAddress,
  type PeerWallet,
  type PeerWallets,
  peerWallets,
  waitForPeer
} from '../../../rigs/peerWallets'
import { checkReceive } from '../../../rigs/receive'
import { tapFirm } from '../../../rigs/tap'
import type { NamedWallet } from '../../../rigs/walletList'
import {
  PRIVATE_KEY_IMPORTS,
  walletTypeGroups
} from '../../../rigs/walletTypes'

/** One key of each kind, and the wallet whose Receive scene is opened for it. */
const KEYS: Array<{
  name: string
  walletType: string
  receive: NamedWallet & { walletType: string }
  /** An empty wallet's Receive scene says the chain's least balance first. */
  hasMinimum?: boolean
}> = [
  {
    name: 'evm',
    walletType: 'wallet:ethereum',
    // Not Ethereum, whose key it is; and a phrase gives Avalanche another key:
    receive: {
      name: 'My Avalanche',
      code: 'AVAX',
      walletType: 'wallet:avalanche'
    }
  },
  {
    name: 'solana',
    walletType: 'wallet:solana',
    receive: { name: 'My Solana', code: 'SOL', walletType: 'wallet:solana' }
  },
  {
    name: 'stellar',
    walletType: 'wallet:stellar',
    receive: { name: 'My Stellar', code: 'XLM', walletType: 'wallet:stellar' },
    hasMinimum: true
  },
  {
    name: 'fio',
    walletType: 'wallet:fio',
    receive: { name: 'My FIO', code: 'FIO', walletType: 'wallet:fio' }
  },
  {
    name: 'xrp',
    walletType: 'wallet:ripple',
    receive: { name: 'My XRP', code: 'XRP', walletType: 'wallet:ripple' },
    hasMinimum: true
  }
]

const TYPES = PRIVATE_KEY_IMPORTS.map(({ type }) => type)

/** As S42's for twelve wallets of one seed; the most here is eight of one key. */
const IMPORT_WAIT_MS = 30000
/** As S42's, for as many wallets. */
const PEER_WAIT_MS = 120000

/**
 * Private keys made for this run alone, typed into the app and imported into
 * every kind of chain that takes one, but for Tron and the other EVM chains
 * (`PRIVATE_KEY_IMPORTS` says why). No checkpoint is taken, and no step but
 * those the rigs name runs, while a key is on the screen, and none on a screen
 * with an address. With `showsKeys`, Mason captures neither when a step fails.
 */
export default defineHarness({
  id: 'wallets/import/privateKey',
  title: 'A private key imports into every kind of chain that takes one',
  kind: 'e2e',
  covers: [
    'src/components/scenes/CreateWalletSelectCryptoScene.tsx',
    'src/components/scenes/CreateWalletEditNameScene.tsx',
    'src/components/scenes/CreateWalletCompletionScene.tsx',
    'src/components/scenes/CreateWalletImportScene.tsx',
    'src/components/scenes/RequestScene.tsx',
    'src/selectors/getCreateWalletList.ts',
    'src/actions/CreateWalletActions.tsx',
    'e2e/runner/oneRun.ts',
    'e2e/rigs/createWallet.ts',
    'e2e/rigs/lap.ts',
    'e2e/rigs/peerWallets.ts',
    'e2e/rigs/readHierarchy.ts',
    'e2e/rigs/receive.ts',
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
  showsKeys: true,
  apps: ['edge-ios', 'edge-android'],
  // In LANE26 after the QR login, not in LANE21 with the asset QR codes,
  // which leave a lane no room under its 30 iPhone minutes.
  // The slowest iPhone run took 17.5; the rest is for a busy computer.
  minutes: 19,
  scenarios: {
    async nonPrivacy(ctx) {
      const lap = makeLap(ctx)
      const device = ctx.device('phone')

      const account = await ctx.freshAccount()
      await cliRequirePlugins(
        ctx,
        TYPES.map(type => type.replace('wallet:', ''))
      )
      const before = (await peerWallets(ctx)).loaded.map(({ id }) => id)
      lap('account')

      const signIn = async (): Promise<void> => {
        await launchCleared(ctx, 'phone')
        await signInWithPassword(ctx, account, 'phone')
        await dismissModals(ctx, 'phone')
        await openAssets(ctx, 'phone')
      }
      const makeKeys = async (): Promise<OneRunKey[]> => {
        const made: OneRunKey[] = []
        for (const { walletType } of KEYS) {
          made.push(await ctx.oneRunPrivateKey(walletType))
        }
        return made
      }
      // The keys come from an account and a session of their own, so they are
      // made beside the sign-in. Both end before a failure of one goes on:
      const [signedIn, made] = await Promise.allSettled([signIn(), makeKeys()])
      if (signedIn.status === 'rejected') {
        if (made.status === 'rejected')
          ctx.log(`the keys failed too: ${String(made.reason)}`)
        throw signedIn.reason
      }
      if (made.status === 'rejected') throw made.reason
      const keys = made.value
      lap('sign-in and keys')

      for (const [i, { key, importsInto }] of keys.entries()) {
        const rows = PRIVATE_KEY_IMPORTS.filter(({ type }) =>
          importsInto.includes(type)
        )
        await openCreateList(ctx, 'phone')
        await selectAssets(ctx, walletTypeGroups(rows), 'phone')
        await importSelected(
          ctx,
          {
            names: rows.map(({ name }) => name),
            importText: key,
            waitMs: IMPORT_WAIT_MS
          },
          'phone'
        )
        const { name } = KEYS[i]
        await ctx.checkpoint(`${name}-imported`, {
          on: 'phone',
          expect: [
            { text: 'Migrate' },
            NEXT_BUTTON,
            { text: 'Import Key Failed', absent: true }
          ]
        })
        await tapFirm(device, NEXT_BUTTON)
        await openAssets(ctx, 'phone')
        lap(`${name} import`)
      }

      const importedOf = ({ loaded }: PeerWallets): PeerWallet[] =>
        loaded.filter(({ id }) => !before.includes(id))
      const imported = importedOf(
        await waitForPeer(
          ctx,
          'wallet of each imported type',
          peer => {
            const types = importedOf(peer).map(({ type }) => type)
            return TYPES.filter(type => !types.includes(type)).map(
              type => `no imported ${type} loaded`
            )
          },
          { waitMs: PEER_WAIT_MS }
        )
      )
      lap('peer')
      const wrong: string[] = []
      for (const { id, type } of imported) {
        const address = await peerAddress(ctx, id)
        if (!keys.some(key => key.isAddress(type, address))) wrong.push(type)
      }
      if (wrong.length > 0) {
        throw new CheckpointFailure(
          `The imported ${wrong.join(
            ', '
          )} wallets do not have the address their key gives`
        )
      }
      lap('addresses')

      for (const [i, { receive, hasMinimum }] of KEYS.entries()) {
        const { walletType, ...wallet } = receive
        await checkReceive(
          ctx,
          wallet,
          {
            isAddress: text => keys[i].isAddress(walletType, text),
            hasMinimum
          },
          'phone'
        )
      }
      lap('receive scenes')
    }
  }
})
