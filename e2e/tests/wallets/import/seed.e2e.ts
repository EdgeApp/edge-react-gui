import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  type AssetGroup,
  importSelected,
  NEXT_BUTTON,
  openCreateList,
  selectAssets
} from '../../../rigs/createWallet'
import { cliRequirePlugins } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import {
  peerAddress,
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

/** The wallet `ctx.oneRunSeed` makes, as the app lists it. */
const ONE_RUN_ROW = namedRow('One-run seed', 'BTC')
/**
 * Over twice the 22.9 s its name took at most to reach a new phone, whose row
 * shows the default name until then.
 */
const NAME_WAIT_MS = 60000

/** The chains a 24-word phrase imports into, each found by its own search. */
const IMPORTS: AssetGroup[] = [
  {
    search: 'Bitcoin no Segwit',
    rows: ['create-wallet:bitcoin-bip44-bitcoin']
  },
  {
    search: 'Litecoin no Segwit',
    rows: ['create-wallet:litecoin-bip44-litecoin']
  },
  {
    search: 'DigiByte no Segwit',
    rows: ['create-wallet:digibyte-bip44-digibyte']
  },
  { search: 'Bitcoin Cash', rows: ['create-wallet:bitcoincash-bitcoincash'] },
  { search: 'Dogecoin', rows: ['create-wallet:dogecoin-dogecoin'] },
  { search: 'Dash', rows: ['create-wallet:dash-dash'] },
  { search: 'PIVX', rows: ['create-wallet:pivx-pivx'] },
  { search: 'Ethereum', rows: ['create-wallet:ethereum-ethereum'] },
  {
    search: 'Ethereum Classic',
    rows: ['create-wallet:ethereumclassic-ethereumclassic']
  },
  { search: 'XRP', rows: ['create-wallet:ripple-ripple'] },
  { search: 'Osmosis', rows: ['create-wallet:osmosis-osmosis'] },
  { search: 'Zcash', rows: ['create-wallet:zcash-zcash'] }
]

/** Above the field's least height, 419200, and below the chain's own. */
const BIRTHDAY_HEIGHT = '2500000'

/** Twice the 12.5 s the slower phone took for these 12 wallets, rounded up. */
const IMPORT_WAIT_MS = 30000
/** Twice the 57 s the 12 wallets took at most to reach the peer, rounded up. */
const PEER_WAIT_MS = 120000

/** A 24-word phrase, and no sentence of the app's: those have capitals and stops. */
const PHRASE = /(?:[a-z]+\s+){23}[a-z]+/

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
 * A seed made for this run alone, typed into the app and imported into every
 * chain that takes it. No checkpoint is taken, and no step but those the rigs
 * name runs, while a key is on the screen; a mismatch never quotes one.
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
    'src/components/modals/RawTextModal.tsx',
    'src/components/modals/TextInputModal.tsx',
    'e2e/runner/oneRun.ts'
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
    async perRunSeedKeys(ctx) {
      let lapped = Date.now()
      const lap = (part: string): void => {
        const now = Date.now()
        ctx.log(`${part}: ${(now - lapped) / 1000} s`)
        lapped = now
      }
      const device = ctx.device('phone')

      const account = await ctx.freshAccount()
      const seed = await ctx.oneRunSeed('wallet:bitcoin')
      await cliRequirePlugins(
        ctx,
        SEED_WALLET_TYPES.map(type => type.replace('wallet:', ''))
      )
      const before = (await peerWallets(ctx)).map(({ id }) => id)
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
      await selectAssets(ctx, IMPORTS, 'phone')
      lap('selection')
      await importSelected(
        ctx,
        { seed, birthdayHeight: BIRTHDAY_HEIGHT, waitMs: IMPORT_WAIT_MS },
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
      const imported = (
        await waitForPeer(
          ctx,
          'wallet of each imported type',
          wallets =>
            SEED_WALLET_TYPES.every(type =>
              wallets.some(
                wallet => wallet.type === type && !before.includes(wallet.id)
              )
            ),
          { waitMs: PEER_WAIT_MS }
        )
      ).filter(({ id }) => !before.includes(id))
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

      const isPhrase = (text: string): boolean => PHRASE.test(text)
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
        const text = await readSecretModal(ctx, 'Get Seed', isPhrase, 'phone')
        if (text == null || !shows(seed).test(text.trim())) {
          throw new CheckpointFailure(
            `${name} did not show the master private key it was imported from`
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
      const rawKeys = await readSecretModal(
        ctx,
        'Raw Keys',
        text => text.includes('"ethereumMnemonic"'),
        'phone'
      )
      if (rawKeys == null || !areImportedKeys(rawKeys, seed)) {
        throw new CheckpointFailure(
          'My Ether did not show the raw keys of a wallet imported from the seed'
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
      if (xpub?.trim() !== given.dogecoinXpub()) {
        throw new CheckpointFailure(
          'My Doge did not show the xpub its seed gives'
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
