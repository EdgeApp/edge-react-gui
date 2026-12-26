import { ONE_RUN_WALLET } from '../../../core/context'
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
import { goBack, openAssets } from '../../../rigs/navigation'
import {
  peerAddress,
  type PeerWallet,
  type PeerWallets,
  peerWallets,
  waitForPeer
} from '../../../rigs/peerWallets'
import { SEED_WALLET_TYPES, seedWallets } from '../../../rigs/seedAddresses'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'
import {
  answerPassword,
  chooseInMenu,
  namedRow,
  openWalletMenu,
  readSecretModal
} from '../../../rigs/walletMenu'
import { SEED_IMPORTS } from '../../../rigs/walletTypes'

/** The wallet `ctx.oneRunSeed` makes, as the app lists it. */
const ONE_RUN_ROW = namedRow(ONE_RUN_WALLET, 'BTC')
/**
 * Over twice the 22.9 s its name took at most to reach a new phone, whose row
 * shows the default name until then.
 */
const NAME_WAIT_MS = 60000

/** Above the field's least height, 419200, and below the chain's own. */
const BIRTHDAY_HEIGHT = '2500000'

/** Twice the 12.8 s the slower phone took for these 12 wallets, rounded up. */
const IMPORT_WAIT_MS = 30000
/** Twice the 57 s the 12 wallets took at most to reach the peer, rounded up. */
const PEER_WAIT_MS = 120000

/**
 * A 24-word phrase, at the start of a text or under a heading. The app has
 * sentences with as many lower-case words, which all follow a capital.
 */
const PHRASE = /(?:^|[:\n])\s*(?:[a-z]+\s+){23}[a-z]+/

/**
 * Any other text that can only be a key: one under a heading the plugins give
 * it, 12 or more lower-case words alone, or 28 or more letters and digits
 * alone, which is less than any private key and more than the 24 of the
 * account's password.
 */
const OTHER_KEY =
  /^(?:(?:Seed Phrase|Private Key):\s[^]*|[a-z]+(?:\s+[a-z]+){11,}|[A-Za-z0-9]{28,})$/

/**
 * Whether a text of the screen is the wallet's key, right or wrong, so that a
 * wrong one is compared too. A 24-word phrase goes before any other text.
 */
const isKey = (text: string, texts: string[]): boolean =>
  PHRASE.test(text) ||
  (OTHER_KEY.test(text.trim()) && !texts.some(other => PHRASE.test(other)))

/** Whether a text is raw keys, whichever they hold: the app shows them as JSON. */
const isRawKeys = (text: string): boolean => text.trimStart().startsWith('{')

/**
 * What "Get Seed" must show for each wallet, given the seed. Some chains show
 * it alone, and some under a heading with more below.
 */
const KEY_TEXTS: Array<{
  name: string
  code: string
  shows: (seed: string) => RegExp
}> = [
  { name: 'My Bitcoin Cash', code: 'BCH', shows: seed => alone(seed) },
  { name: 'My Doge', code: 'DOGE', shows: seed => alone(seed) },
  { name: 'My XRP', code: 'XRP', shows: seed => alone(seed) },
  {
    name: 'My Ether',
    code: 'ETH',
    shows: seed => new RegExp(`^Seed Phrase:\\s+${seed}\\s`)
  },
  {
    name: 'My Zcash',
    code: 'ZEC',
    shows: seed =>
      new RegExp(
        `^Seed Phrase:\\s+${seed}\\s+Birthday Height:\\s+${BIRTHDAY_HEIGHT}$`
      )
  }
]

const alone = (seed: string): RegExp => new RegExp(`^${seed}$`)

/** Whether the raw keys are those of an Ethereum wallet imported from the seed. */
function areImportedKeys(text: string, seed: string): boolean {
  try {
    const keys = JSON.parse(text)
    return keys.ethereumMnemonic === seed && keys.imported === true
  } catch {
    return false
  }
}

/**
 * A seed made for this run alone, typed into the app and imported into twelve
 * of the chains that take it. No checkpoint is taken, and no step but those the
 * rigs name runs, while a key is on the screen; a mismatch never quotes one.
 * With `showsKeys`, Mason captures nothing when a step fails.
 */
export default defineHarness({
  id: 'wallets/import/seed',
  title: 'A seed imports into many chains at once, and the app shows its keys',
  kind: 'e2e',
  covers: [
    'src/components/scenes/CreateWalletSelectCryptoScene.tsx',
    'src/components/scenes/CreateWalletEditNameScene.tsx',
    'src/components/scenes/CreateWalletCompletionScene.tsx',
    'src/components/scenes/CreateWalletImportScene.tsx',
    'src/selectors/getCreateWalletList.ts',
    'src/actions/CreateWalletActions.tsx',
    'src/actions/WalletListMenuActions.tsx',
    'src/components/modals/WalletListMenuModal.tsx',
    'src/components/modals/ButtonsModal.tsx',
    'src/components/modals/RawTextModal.tsx',
    'src/components/modals/TextInputModal.tsx',
    'e2e/runner/oneRun.ts',
    'e2e/rigs/createWallet.ts',
    'e2e/rigs/lap.ts',
    'e2e/rigs/peerWallets.ts',
    'e2e/rigs/readHierarchy.ts',
    'e2e/rigs/readUntil.ts',
    'e2e/rigs/seedAddresses.ts',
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
  minutes: 18,
  scenarios: {
    async perRunSeedKeys(ctx) {
      const lap = makeLap(ctx)
      const device = ctx.device('phone')

      const account = await ctx.freshAccount()
      await cliRequirePlugins(
        ctx,
        SEED_WALLET_TYPES.map(type => type.replace('wallet:', ''))
      )
      const seed = await ctx.oneRunSeed('wallet:bitcoin')
      const before = (await peerWallets(ctx)).loaded.map(({ id }) => id)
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
        SEED_IMPORTS.map(({ search, key }) => ({ search, rows: [key] })),
        'phone'
      )
      lap('selection')
      await importSelected(
        ctx,
        {
          names: SEED_IMPORTS.map(({ name }) => name),
          importText: seed,
          birthdayHeight: BIRTHDAY_HEIGHT,
          waitMs: IMPORT_WAIT_MS
        },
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
      lap('import')
      await tapFirm(device, NEXT_BUTTON)

      // Zcash is not among them, since the CLI never loads it. The one-run
      // wallet is a Bitcoin wallet too, with another address:
      const importedOf = ({ loaded }: PeerWallets): PeerWallet[] =>
        loaded.filter(({ id }) => !before.includes(id))
      const imported = importedOf(
        await waitForPeer(
          ctx,
          'wallet of each imported type',
          peer => {
            const types = importedOf(peer).map(({ type }) => type)
            return SEED_WALLET_TYPES.filter(type => !types.includes(type)).map(
              type => `no imported ${type} loaded`
            )
          },
          { waitMs: PEER_WAIT_MS }
        )
      )
      lap('peer')
      const given = seedWallets(seed)
      const wrong: string[] = []
      for (const { id, type } of imported) {
        const address = await peerAddress(ctx, id)
        if (!given.isAddress(type, address)) wrong.push(type)
      }
      if (wrong.length > 0) {
        throw new CheckpointFailure(
          `The imported ${wrong.join(
            ', '
          )} wallets do not have the address their seed gives`
        )
      }
      lap('addresses')

      for (const [i, { name, code, shows }] of KEY_TEXTS.entries()) {
        await openWalletMenu(ctx, name, code, 'phone')
        await chooseInMenu(ctx, 'getSeed', 'phone')
        if (i === 0) {
          await answerPassword(ctx, 'not the password', {}, 'phone')
          await ctx.checkpoint('wrong-password-refused', {
            on: 'phone',
            expect: [
              { text: 'Reveal Master Private Key' },
              { text: 'Sharing your master private key may put you at risk' },
              { text: 'Invalid Password' }
            ]
          })
        }
        await answerPassword(ctx, account.password, { again: i === 0 }, 'phone')
        const text = await readSecretModal(ctx, 'Get Seed', isKey, 'phone')
        if (text == null) {
          throw new CheckpointFailure(
            `${name} showed nothing in the form of a master private key`
          )
        }
        if (!shows(seed).test(text.trim())) {
          throw new CheckpointFailure(
            `${name} showed another master private key than it was imported from`
          )
        }
      }
      lap('master private keys')

      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone', 'Developer Mode', { atFoot: true })
      await goBack(ctx, 'phone')
      await openWalletMenu(ctx, 'My Ether', 'ETH', 'phone')
      await chooseInMenu(ctx, 'getRawKeys', 'phone')
      await answerPassword(ctx, account.password, {}, 'phone')
      const rawKeys = await readSecretModal(ctx, 'Raw Keys', isRawKeys, 'phone')
      if (rawKeys == null) {
        throw new CheckpointFailure(
          'My Ether showed no JSON object as its raw keys'
        )
      }
      if (!areImportedKeys(rawKeys, seed)) {
        throw new CheckpointFailure(
          'My Ether showed other raw keys than those of a wallet imported from the seed'
        )
      }
      lap('raw keys')

      // The app asks for no password for either of these:
      await openWalletMenu(ctx, 'My Doge', 'DOGE', 'phone')
      await chooseInMenu(ctx, 'viewXPub', 'phone')
      const xpub = await readSecretModal(
        ctx,
        'View XPub Address',
        text => /^[A-Za-z0-9]{100,}$/.test(text.trim()),
        'phone'
      )
      if (xpub == null) throw new CheckpointFailure('My Doge showed no xpub')
      if (xpub.trim() !== given.dogecoinXpub()) {
        throw new CheckpointFailure(
          'My Doge showed another xpub than its seed gives'
        )
      }
      await openWalletMenu(ctx, 'My Zcash', 'ZEC', 'phone')
      await chooseInMenu(ctx, 'viewPrivateViewKey', 'phone')
      const viewKey = await readSecretModal(
        ctx,
        'Private View Key',
        (text, texts) =>
          /^[A-Za-z0-9]{64,}$/.test(text.trim()) &&
          texts.some(other =>
            other.includes('Do not share this key unless necessary')
          ),
        'phone'
      )
      if (viewKey == null) {
        throw new CheckpointFailure(
          'My Zcash did not show its private view key with its warning'
        )
      }
      lap('xpub and view key')
    }
  }
})
