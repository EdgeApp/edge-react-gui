import type { EdgeE2eContext } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import {
  fieldsMissing,
  isSeedPhrase,
  opensWallet,
  rawKeysOf,
  showsRawKeys,
  textsIn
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

/** The title of the modal that shows the keys. */
const RAW_KEYS = 'Raw Keys'
const CLOSE_BUTTON = 'modal-close-button'

/**
 * What the password question says before the keys show: its title, and the
 * warning's three paragraphs, each of which a phone finds as a part of the
 * warning's one text. Its button says "Get Raw Keys", as the menu's row behind
 * it does, so that label would prove nothing here.
 */
const PASSWORD_QUESTION = [
  { text: 'Reveal Raw Keys' },
  { text: 'Warning' },
  {
    text: 'Sharing your raw keys may put you at risk of fraudulent tokens and loss of funds'
  },
  { text: 'Do not share your keys with anyone' },
  {
    text: 'By entering your password, you are confirming that you understand the risks'
  }
]

/**
 * Reads a wallet's raw keys through its menu, and answers them once their
 * modal has closed. A failure names fields, and never what one holds.
 */
async function readRawKeys(
  ctx: EdgeE2eContext,
  wallet: { name: string; code: string },
  password: string,
  opts: { checkQuestion?: boolean } = {}
): Promise<Record<string, unknown>> {
  await openWalletMenu(ctx, wallet.name, wallet.code, 'phone')
  await chooseInMenu(ctx, 'getRawKeys', 'phone')
  if (opts.checkQuestion === true) {
    // The keys are not shown yet, so this one is safe to keep:
    await ctx.checkpoint('password-asked', {
      on: 'phone',
      expect: PASSWORD_QUESTION
    })
  }
  await answerPassword(ctx, password, {}, 'phone')
  const text = await readSecretModal(ctx, RAW_KEYS, showsRawKeys, 'phone')
  const keys = text == null ? undefined : rawKeysOf(text)
  if (keys == null) {
    throw new CheckpointFailure(
      `${wallet.name} showed no JSON object as its raw keys`
    )
  }
  return keys
}

/**
 * Fails unless the raw keys have the fields every wallet's do, and say that
 * the wallet was not imported.
 */
function requireCreatedKeys(
  name: string,
  keys: Record<string, unknown>,
  fields: string[]
): void {
  const missing = fieldsMissing(keys, fields)
  if (missing.length > 0) {
    throw new CheckpointFailure(
      `The raw keys of ${name} have no ${missing.join(', ')}`
    )
  }
  if (keys.imported !== false) {
    throw new CheckpointFailure(
      `The raw keys of ${name}, which the world created, do not say "imported": false`
    )
  }
}

/**
 * C000035, ported from `maestro/07-wallets/C000035-get-raw-keys.yaml`, which
 * turned Developer Mode on and read the raw keys of a Bitcoin wallet made with
 * a new account, and of an Ethereum wallet imported from a seed.
 *
 * The imported half is `wallets/import/seed`, which imports a seed made for
 * its run and checks that the Ethereum wallet's raw keys hold that seed and
 * say `"imported": true`, so it is not repeated here. This is the other half,
 * on the wallets the `hello` world made with its account: their raw keys say
 * `"imported": false`, and the Ethereum wallet's phrase is checked against the
 * address the world lists for it, never against a phrase written here.
 *
 * No checkpoint is taken, and no step but those the rigs name runs, while
 * keys are on the screen; a mismatch never quotes one. With `showsKeys`, Mason
 * captures nothing when a step fails.
 */
export default defineHarness({
  id: 'wallets/keys/rawKeys',
  title:
    "With Developer Mode on, a wallet's menu shows its raw keys once the password is given (C000035)",
  kind: 'e2e',
  covers: [
    'src/actions/WalletListMenuActions.tsx',
    'src/actions/AccountActions.tsx',
    'src/components/modals/WalletListMenuModal.tsx',
    'src/components/modals/RawTextModal.tsx',
    'src/components/modals/TextInputModal.tsx',
    'src/components/scenes/SettingsScene.tsx',
    'e2e/rigs/readHierarchy.ts',
    'e2e/rigs/seedAddresses.ts',
    'e2e/rigs/sideMenu.ts',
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
  // Not measured: the spec has not run on a phone yet. The scroll down
  // Settings alone takes an iPhone about 80 s (`SETTINGS_SCROLL_MS`).
  minutes: 8,
  scenarios: {
    // The keys come from the account's own storage, so nothing here waits on
    // a public chain.
    async created(ctx) {
      const account = ctx.account('user')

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

      // The menu has "Get Raw Keys" only with Developer Mode on:
      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone', 'Developer Mode', { atFoot: true })
      await goBack(ctx, 'phone')

      // The Bitcoin wallet, whose keys hold its phrase and its format:
      const bitcoinKeys = await readRawKeys(ctx, BITCOIN, account.password, {
        checkQuestion: true
      })
      requireCreatedKeys(BITCOIN.name, bitcoinKeys, [
        'format',
        'dataKey',
        'syncKey'
      ])
      if (
        !textsIn(bitcoinKeys).some(text => isSeedPhrase(text, BITCOIN_WORDS))
      ) {
        throw new CheckpointFailure(
          `The raw keys of ${BITCOIN.name} hold no recovery phrase of ${BITCOIN_WORDS} words`
        )
      }

      // The Ethereum wallet, whose phrase gives the address the world lists
      // for it:
      const ethereumKeys = await readRawKeys(ctx, ETHEREUM, account.password)
      requireCreatedKeys(ETHEREUM.name, ethereumKeys, [
        'ethereumMnemonic',
        'dataKey',
        'syncKey'
      ])
      const listed = account.wallets.find(({ type }) => type === ETHEREUM.type)
      const { ethereumMnemonic } = ethereumKeys
      if (
        typeof ethereumMnemonic !== 'string' ||
        !opensWallet(ethereumMnemonic, listed ?? { type: ETHEREUM.type })
      ) {
        throw new CheckpointFailure(
          `The raw keys of ${ETHEREUM.name} hold another phrase than the one its address comes from`
        )
      }

      await ctx.checkpoint('keys-hidden', {
        on: 'phone',
        expect: [
          namedRow(BITCOIN.name, BITCOIN.code),
          namedRow(ETHEREUM.name, ETHEREUM.code),
          { text: RAW_KEYS, absent: true },
          { id: CLOSE_BUTTON, absent: true }
        ]
      })
    }
  }
})
