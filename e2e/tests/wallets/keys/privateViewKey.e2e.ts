import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  createSelected,
  NEXT_BUTTON,
  openCreateList,
  selectAssets
} from '../../../rigs/createWallet'
import { makeLap } from '../../../rigs/lap'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { tapFirm } from '../../../rigs/tap'
import { CLOSE_BUTTON } from '../../../rigs/walletKeys'
import {
  chooseInMenu,
  openWalletMenu,
  readSecretModal,
  waitForRows
} from '../../../rigs/walletMenu'
import { WALLET_TYPE_ROWS, walletTypeGroups } from '../../../rigs/walletTypes'

/**
 * The form of each chain's private view key: 64 hexadecimal digits for the
 * CryptoNote chains, and a longer run of letters and digits for the others.
 * These are the four plugins whose menu has the option (`PRIVACY_PLUGIN_IDS`
 * in `WalletListMenuModal.tsx`).
 */
const KEY_FORMS: Record<string, RegExp> = {
  'wallet:monero': /^[a-fA-F0-9]{64}$/,
  'wallet:zcash': /^[a-zA-Z0-9]{64,}$/,
  'wallet:zano': /^[a-fA-F0-9]{64}$/,
  'wallet:piratechain': /^[a-zA-Z0-9]{64,}$/
}

/** Their rows of the create list, with the name and code of the wallet each makes. */
const ROWS = WALLET_TYPE_ROWS.filter(({ type }) => type in KEY_FORMS)
const WALLETS = ROWS.map(({ name, type, phoneCode = '' }) => ({
  name,
  type,
  code: phoneCode
}))

/** The menu's option, and the title of the modal it opens. */
const PRIVATE_VIEW_KEY = 'Private View Key'

/**
 * How long the four wallets may take to be created, and then to load far
 * enough for their rows to have ids. Not measured, since the spec has not run
 * on a phone yet: `wallets/create/allTypes` allows 120 s for 76 wallets.
 */
const CREATE_WAIT_MS = 60000
const ROWS_WAIT_MS = 60000

/**
 * Case: C000043.
 *
 * Ported from `maestro/07-wallets/C000043-private-view-key.yaml`:
 * a Monero, a Zcash, a Zano and a Pirate Chain wallet, created in the app,
 * each show a private view key of its chain's form, under a warning that
 * names the wallet and above a Copy button.
 *
 * The old flow made them while it signed up for a new account. Here the
 * account is a fresh one that the app signs in to, and the create list makes
 * the wallets. `wallets/import/seed` reads the view key of a Zcash wallet it
 * imported; no other spec reads one of a wallet the app created.
 *
 * A view key gives away a wallet's balance and what it receives. So no
 * checkpoint is taken, and no step but those the rigs name runs, while one is
 * on the screen; a mismatch never quotes one. With `showsKeys`, Mason captures
 * nothing when a step fails.
 */
export default defineHarness({
  id: 'wallets/keys/privateViewKey',
  title: "A privacy wallet's menu shows its private view key, with a warning",
  kind: 'e2e',
  covers: [
    'src/actions/WalletListMenuActions.tsx',
    'src/components/modals/WalletListMenuModal.tsx',
    'src/components/modals/ButtonsModal.tsx',
    'src/components/scenes/CreateWalletSelectCryptoScene.tsx',
    'src/components/scenes/CreateWalletCompletionScene.tsx',
    'src/actions/CreateWalletActions.tsx',
    'e2e/rigs/createWallet.ts',
    'e2e/rigs/lap.ts',
    'e2e/rigs/readHierarchy.ts',
    'e2e/rigs/walletKeys.ts',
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
  // Not measured: the spec has not run on a phone yet.
  minutes: 10,
  scenarios: {
    // The key comes from the wallet's own keys, so nothing here waits for a
    // wallet to sync with its chain.
    async created(ctx) {
      const lap = makeLap(ctx)
      const device = ctx.device('phone')

      // The CLI keeps the privacy coins off, so only the phone shows these
      // wallets, and `cliRequirePlugins` could say nothing of their plugins:
      const account = await ctx.freshAccount()
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      lap('sign-in')

      await openCreateList(ctx, 'phone')
      await selectAssets(ctx, walletTypeGroups(ROWS), 'phone')
      await createSelected(
        ctx,
        { names: WALLETS.map(({ name }) => name), waitMs: CREATE_WAIT_MS },
        'phone'
      )
      await ctx.checkpoint('wallets-created', {
        on: 'phone',
        expect: [NEXT_BUTTON]
      })
      await tapFirm(device, NEXT_BUTTON)
      await waitForRows(ctx, { listed: WALLETS }, 'phone', {
        waitMs: ROWS_WAIT_MS
      })
      lap('creation')

      for (const { name, type, code } of WALLETS) {
        const warning = `The private view key allows the receiver to see the balance in your ${name} wallet`
        // What the last read with a key of the chain's form lacked beside it:
        let lacked: string[] | undefined
        await openWalletMenu(ctx, name, code, 'phone')
        await chooseInMenu(ctx, 'viewPrivateViewKey', 'phone')
        // The app asks for no password before it shows a view key:
        const viewKey = await readSecretModal(
          ctx,
          PRIVATE_VIEW_KEY,
          (text, texts) => {
            if (!KEY_FORMS[type].test(text.trim())) return false
            const has = (part: string): boolean =>
              texts.some(other => other.includes(part))
            lacked = [
              ...(has('Warning') ? [] : ['the "Warning" heading']),
              ...(has(warning) ? [] : ['the warning that names the wallet']),
              ...(has('Do not share this key unless necessary')
                ? []
                : ['the warning not to share the key']),
              ...(has('Copy') ? [] : ['the Copy button'])
            ]
            return lacked.length === 0
          },
          'phone'
        )
        if (viewKey == null) {
          throw new CheckpointFailure(
            lacked == null
              ? `${name} showed nothing in the form of its chain's private view key`
              : `${name} showed its private view key without ${lacked.join(
                  ', '
                )}`
          )
        }
        lap(`${name} view key`)
      }

      await ctx.checkpoint('keys-hidden', {
        on: 'phone',
        expect: [
          { text: 'Do not share this key unless necessary', absent: true },
          { id: CLOSE_BUTTON, absent: true }
        ]
      })
    }
  }
})
