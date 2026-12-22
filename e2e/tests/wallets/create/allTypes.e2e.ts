import { defineHarness } from '../../../core/e2eSpec'
import {
  createSelected,
  NEXT_BUTTON,
  openCreateList,
  selectAssets
} from '../../../rigs/createWallet'
import { cliRequirePlugins } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { type PeerWallet, waitForPeer } from '../../../rigs/peerWallets'
import { tapFirm } from '../../../rigs/tap'
import { findOnWalletList } from '../../../rigs/walletMenu'
import {
  CLI_WALLET_PLUGINS,
  WALLET_TYPE_ROWS,
  walletTypeGroups
} from '../../../rigs/walletTypes'

/** Twice the 51.8 s the slower phone took for these 76 wallets, rounded up. */
const CREATE_WAIT_MS = 120000
/** Twice the 71 s the 71 wallets took at most to reach the peer, rounded up. */
const PEER_WAIT_MS = 150000

/** The wallets the peer must list: one for each row whose type it loads. */
const PEER_ROWS = WALLET_TYPE_ROWS.filter(({ phoneCode }) => phoneCode == null)
/** The others, which only the phone can show. */
const PHONE_WALLETS = WALLET_TYPE_ROWS.flatMap(({ search, name, phoneCode }) =>
  phoneCode == null ? [] : [{ search, name, code: phoneCode }]
)

const countOf = (wallets: Array<{ type: string }>, type: string): number =>
  wallets.filter(wallet => wallet.type === type).length

/** The types the peer lists fewer or more wallets of than were created. */
const wrongTypes = (wallets: PeerWallet[]): string[] =>
  [...new Set(PEER_ROWS.map(({ type }) => type))].filter(
    type => countOf(wallets, type) !== countOf(PEER_ROWS, type)
  )

/**
 * Every wallet type the app offers, found by search and created in one go.
 * `rigs/walletTypes.ts` lists them, and says why the others are not offered.
 */
export default defineHarness({
  id: 'wallets/create/allTypes',
  title: 'Every creatable wallet type is found by search and created',
  kind: 'e2e',
  covers: [
    'src/components/scenes/CreateWalletSelectCryptoScene.tsx',
    'src/components/scenes/CreateWalletEditNameScene.tsx',
    'src/components/scenes/CreateWalletCompletionScene.tsx',
    'src/selectors/getCreateWalletList.ts',
    'src/actions/CreateWalletActions.tsx',
    'src/util/corePluginsTable.ts',
    'src/constants/WalletAndCurrencyConstants.ts'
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
    async dataDriven(ctx) {
      let lapped = Date.now()
      const lap = (part: string): void => {
        const now = Date.now()
        ctx.log(`${part}: ${(now - lapped) / 1000} s`)
        lapped = now
      }

      const account = await ctx.freshAccount()
      await cliRequirePlugins(ctx, CLI_WALLET_PLUGINS)
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      lap('sign-in')

      await openCreateList(ctx, 'phone')
      await selectAssets(ctx, walletTypeGroups(), 'phone')
      lap('selection')

      await createSelected(ctx, { waitMs: CREATE_WAIT_MS }, 'phone')
      await ctx.checkpoint('all-created', {
        on: 'phone',
        expect: [NEXT_BUTTON]
      })
      await tapFirm(ctx.device('phone'), NEXT_BUTTON)
      lap('creation')

      await waitForPeer(
        ctx,
        `${PEER_ROWS.length} created wallets`,
        wallets => wrongTypes(wallets).length === 0,
        { waitMs: PEER_WAIT_MS }
      )
      lap('peer')
      await findOnWalletList(ctx, PHONE_WALLETS, 'phone')
      lap('wallet list')
    }
  }
})
