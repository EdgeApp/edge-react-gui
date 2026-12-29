import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import {
  chooseInMenu,
  namedRow,
  openWalletMenu,
  readSecretModal
} from '../../../rigs/walletMenu'

/** The world's wallet whose xpub is read. */
const WALLET_NAME = 'My Bitcoin'
const CURRENCY_CODE = 'BTC'

/** The wallet menu's option, and the title of the modal it opens. */
const VIEW_XPUB = 'View XPub Address'
/** The modal's button that copies the xpub. */
const COPY = 'Copy'

/**
 * A Bitcoin account's extended public key as the modal shows it: `xpub`,
 * `ypub` or `zpub` by the wallet's format, then 107 base58 characters. The
 * anchors keep it from matching a longer text that only holds one.
 */
const BITCOIN_XPUB = '^[xyz]pub[1-9A-HJ-NP-Za-km-z]{107}$'
const IS_BITCOIN_XPUB = new RegExp(BITCOIN_XPUB)

/**
 * Case: C000047.
 *
 * Ported from `maestro/07-wallets/C000047-view-xpub.yaml`, which read the
 * xpub of a Dash wallet made with the account and of a Dogecoin wallet
 * imported from a seed. The imported half is
 * `wallets/import/seed` in EdgeApp/edge-react-gui#6384, which also checks
 * the Dogecoin xpub against the seed's, so it is not repeated here. The
 * `hello` world has no Dash wallet, so this reads the xpub of the Bitcoin
 * wallet the world made with its account.
 *
 * No checkpoint runs while the xpub shows: each saves a screenshot, and an
 * xpub gives away every address of its wallet. `readSecretModal` reads the
 * modal from the hierarchy, and the one step it runs meanwhile is the tap
 * that closes it.
 */
export default defineHarness({
  id: 'wallets/keys/viewXpub',
  title: "A wallet's menu shows its xpub, with a button that copies it",
  kind: 'e2e',
  covers: [
    'src/actions/WalletListMenuActions.tsx',
    'src/components/modals/WalletListMenuModal.tsx',
    'src/components/modals/ButtonsModal.tsx',
    'src/components/themed/WalletListSwipeableCurrencyRow.tsx',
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
  apps: ['edge-ios', 'edge-android'],
  minutes: 5,
  scenarios: {
    // The xpub comes from the wallet's keys alone, so nothing here waits on
    // a public chain.
    async bitcoin(ctx) {
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, ctx.account('user'), 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await ctx.checkpoint('wallets-listed', {
        on: 'phone',
        expect: [namedRow(WALLET_NAME, CURRENCY_CODE)]
      })

      // A long press on the row, by its id, opens the wallet's menu:
      await openWalletMenu(ctx, WALLET_NAME, CURRENCY_CODE, 'phone')
      await chooseInMenu(ctx, 'viewXPub', 'phone')

      // The app asks for no password before it shows an xpub. The screen
      // must hold the xpub and a Copy button, whose icon an iPhone may join
      // to its label. The rig then finds the modal's title, closes the modal
      // by the button beside it, and sees it and the menu behind it gone:
      const xpub = await readSecretModal(
        ctx,
        VIEW_XPUB,
        (text, texts) =>
          IS_BITCOIN_XPUB.test(text.trim()) &&
          texts.some(other => other.trim().endsWith(COPY)),
        'phone'
      )
      if (xpub == null) {
        throw new CheckpointFailure(
          `${WALLET_NAME} did not show "${VIEW_XPUB}" with a Bitcoin xpub and a ${COPY} button`
        )
      }

      await ctx.checkpoint('modal-closed', {
        on: 'phone',
        expect: [
          namedRow(WALLET_NAME, CURRENCY_CODE),
          { text: BITCOIN_XPUB, absent: true },
          { text: VIEW_XPUB, absent: true }
        ]
      })
    }
  }
})
