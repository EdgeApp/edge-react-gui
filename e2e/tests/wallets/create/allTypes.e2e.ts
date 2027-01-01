import type { EdgeE2eContext } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  createSelected,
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
  peerFormat,
  type PeerWallets,
  waitForPeer
} from '../../../rigs/peerWallets'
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

/**
 * The types the peer has loaded fewer or more wallets of than were created,
 * or has one of that it could not load.
 */
const wrongTypes = ({ loaded, unloaded }: PeerWallets): string[] =>
  [...new Set(PEER_ROWS.map(({ type }) => type))].flatMap(type => {
    const has = countOf(loaded, type)
    const wanted = countOf(PEER_ROWS, type)
    if (has === wanted && !unloaded.includes(type)) return []
    return [`${has} of ${wanted} ${type} loaded`]
  })

/**
 * Fails when the peer's wallets of a type with two rows, Segwit and not, are
 * not one of each: they share a type, so `wrongTypes` cannot tell them apart.
 */
async function requireFormats(
  ctx: EdgeE2eContext,
  { loaded }: PeerWallets
): Promise<void> {
  const rows = PEER_ROWS.filter(({ format }) => format != null)
  const wrong: string[] = []
  for (const type of new Set(rows.map(row => row.type))) {
    const wanted = rows.flatMap(row => (row.type === type ? row.format : []))
    const has: string[] = []
    for (const wallet of loaded)
      if (wallet.type === type) has.push(await peerFormat(ctx, wallet.id))
    const isEach =
      has.length === wanted.length &&
      wanted.every(format => format != null && has.includes(format))
    if (!isEach)
      wrong.push(`${type} in ${has.join(' and ')}, not ${wanted.join(' and ')}`)
  }
  if (wrong.length > 0)
    throw new CheckpointFailure(
      `Wallets were created in the wrong format: ${wrong.join('; ')}`
    )
}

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
    'src/constants/WalletAndCurrencyConstants.ts',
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
  minutes: 18,
  scenarios: {
    async dataDriven(ctx) {
      const lap = makeLap(ctx)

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

      const names = WALLET_TYPE_ROWS.map(({ name }) => name)
      await createSelected(ctx, { names, waitMs: CREATE_WAIT_MS }, 'phone')
      await ctx.checkpoint('all-created', {
        on: 'phone',
        expect: [NEXT_BUTTON]
      })
      await tapFirm(ctx.device('phone'), NEXT_BUTTON)
      lap('creation')

      const peer = await waitForPeer(
        ctx,
        `${PEER_ROWS.length} created wallets`,
        wrongTypes,
        { waitMs: PEER_WAIT_MS }
      )
      await requireFormats(ctx, peer)
      lap('peer')
      await findOnWalletList(ctx, PHONE_WALLETS, 'phone')
      lap('wallet list')
    }
  }
})
