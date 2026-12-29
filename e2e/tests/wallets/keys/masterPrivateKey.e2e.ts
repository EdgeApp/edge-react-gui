import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import {
  isSeedPhrase,
  opensWallet,
  phraseOf,
  showsPhrase
} from '../../../rigs/walletKeys'
import {
  answerPassword,
  chooseInMenu,
  namedRow,
  openWalletMenu,
  readSecretModal
} from '../../../rigs/walletMenu'

/** The world's wallets, as the wallet list names them. */
const BITCOIN = { name: 'My Bitcoin', code: 'BTC', type: 'wallet:bitcoin' }
const ETHEREUM = { name: 'My Ethereum', code: 'ETH', type: 'wallet:ethereum' }

/** How many words the phrase of a Bitcoin wallet the app's core made has. */
const BITCOIN_WORDS = 24

/** The title of the modal that shows the key, and the label of its question's button. */
const GET_SEED = 'Get Seed'
const CLOSE_BUTTON = 'modal-close-button'

/**
 * What the password question says before the key shows: its title, and the
 * warning's three paragraphs, each of which a phone finds as a part of the
 * warning's one text.
 */
const PASSWORD_QUESTION = [
  { text: 'Reveal Master Private Key' },
  { text: 'Warning' },
  {
    text: 'Sharing your master private key may put you at risk of fraudulent tokens and loss of funds'
  },
  { text: 'Do not share your key with anyone' },
  {
    text: 'By entering your password, you are confirming that you understand the risks'
  },
  { text: GET_SEED }
]

/**
 * C000018, ported from `maestro/07-wallets/C000018-master-private-key.yaml`,
 * which read the master private key of a Bitcoin wallet made with a new
 * account, and of a Bitcoin Cash wallet imported from a seed.
 *
 * The imported half is `wallets/import/seed`, which imports a seed made for
 * its run, has a wrong password refused and compares what "Get Seed" shows for
 * the Bitcoin Cash wallet with that seed, so it is not repeated here. This is
 * the other half, on the wallets the `hello` world made with its account: no
 * seed was typed into them, so what they show is checked against the world
 * and never against a phrase written here.
 *
 * No checkpoint is taken, and no step but those the rigs name runs, while a
 * key is on the screen; a mismatch never quotes one. With `showsKeys`, Mason
 * captures nothing when a step fails.
 */
export default defineHarness({
  id: 'wallets/keys/masterPrivateKey',
  title:
    "A wallet's menu shows its master private key once the password is given (C000018)",
  kind: 'e2e',
  covers: [
    'src/actions/WalletListMenuActions.tsx',
    'src/actions/AccountActions.tsx',
    'src/components/modals/WalletListMenuModal.tsx',
    'src/components/modals/ButtonsModal.tsx',
    'src/components/modals/TextInputModal.tsx',
    'e2e/rigs/readHierarchy.ts',
    'e2e/rigs/seedAddresses.ts',
    'e2e/rigs/walletKeys.ts',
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
  world: 'fixture',
  fixtures: ['hello'],
  showsKeys: true,
  apps: ['edge-ios', 'edge-android'],
  // Not measured: the spec has not run on a phone yet.
  minutes: 6,
  scenarios: {
    // The key comes from the wallet's own keys, so nothing here waits on a
    // public chain.
    async created(ctx) {
      const account = ctx.account('user')
      const listed = (
        type: string
      ): { type: string; receiveAddress?: string } =>
        account.wallets.find(wallet => wallet.type === type) ?? { type }

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await ctx.checkpoint('wallets-listed', {
        on: 'phone',
        expect: [
          namedRow(BITCOIN.name, BITCOIN.code),
          namedRow(ETHEREUM.name, ETHEREUM.code)
        ]
      })

      // The Bitcoin wallet, whose key is its phrase alone:
      await openWalletMenu(ctx, BITCOIN.name, BITCOIN.code, 'phone')
      await chooseInMenu(ctx, 'getSeed', 'phone')
      // The key is not shown yet, so this one is safe to keep:
      await ctx.checkpoint('password-asked', {
        on: 'phone',
        expect: PASSWORD_QUESTION
      })
      await answerPassword(ctx, account.password, {}, 'phone')
      const bitcoinKey = await readSecretModal(
        ctx,
        GET_SEED,
        showsPhrase,
        'phone'
      )
      const bitcoinPhrase =
        bitcoinKey == null ? undefined : phraseOf(bitcoinKey)
      if (bitcoinPhrase == null) {
        throw new CheckpointFailure(
          `${BITCOIN.name} showed nothing in the form of a master private key`
        )
      }
      if (!isSeedPhrase(bitcoinPhrase, BITCOIN_WORDS)) {
        throw new CheckpointFailure(
          `${BITCOIN.name} showed a master private key that is not a recovery phrase of ${BITCOIN_WORDS} words`
        )
      }

      // The Ethereum wallet, whose phrase stands under a heading, and gives
      // the address the world lists for it:
      await openWalletMenu(ctx, ETHEREUM.name, ETHEREUM.code, 'phone')
      await chooseInMenu(ctx, 'getSeed', 'phone')
      await answerPassword(ctx, account.password, {}, 'phone')
      const ethereumKey = await readSecretModal(
        ctx,
        GET_SEED,
        showsPhrase,
        'phone'
      )
      const ethereumPhrase =
        ethereumKey == null ? undefined : phraseOf(ethereumKey)
      if (ethereumPhrase == null) {
        throw new CheckpointFailure(
          `${ETHEREUM.name} showed nothing in the form of a master private key`
        )
      }
      if (!opensWallet(ethereumPhrase, listed(ETHEREUM.type))) {
        throw new CheckpointFailure(
          `${ETHEREUM.name} showed another master private key than the one its address comes from`
        )
      }

      await ctx.checkpoint('keys-hidden', {
        on: 'phone',
        expect: [
          namedRow(BITCOIN.name, BITCOIN.code),
          namedRow(ETHEREUM.name, ETHEREUM.code),
          { text: GET_SEED, absent: true },
          { id: CLOSE_BUTTON, absent: true }
        ]
      })
    }
  }
})
