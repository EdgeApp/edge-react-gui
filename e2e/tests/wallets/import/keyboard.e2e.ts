import { defineHarness } from '../../../core/e2eSpec'
import { HarnessError } from '../../../core/result'
import {
  leaveCreateList,
  openCreateList,
  selectAssets
} from '../../../rigs/createWallet'
import {
  closeKeyboard,
  expectOffer,
  focusField,
  focusNthField,
  OFFERS_NONE,
  requireOffers,
  typeInField,
  WORDS
} from '../../../rigs/keyboard'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { tapFirm } from '../../../rigs/tap'
import { WALLET_TYPE_ROWS, walletTypeGroups } from '../../../rigs/walletTypes'

/**
 * The create list's search and both fields of the import scene have no
 * `testID`, so all share this one. `rigs/createWallet.ts` finds them by it
 * too: a scene that names its fields changes both.
 */
const UNNAMED = 'undefined'
/** No key and no passphrase of anything. */
const NOT_A_KEY = 'not a key at all'
const NOT_A_PASSPHRASE = 'nor a passphrase'

/**
 * Zano is the asset whose seed can have a passphrase. The words are made up
 * and never submitted. Even so no picture is saved of the import scene.
 *
 * Gboard refuses dictation for these fields' keyboard type alone. Only Samsung
 * Keyboard proves the app's own request, so a release needs a run on each.
 */
export default defineHarness({
  id: 'wallets/import/keyboard',
  title:
    'An Android keyboard offers no dictation and no suggestions for a private key, a seed or its passphrase',
  kind: 'integration',
  covers: [
    'android/app/src/main/java/co/edgesecure/app/EdgeTextInputPackage.kt',
    'android/app/src/main/java/co/edgesecure/app/KeyboardPrivacy.kt',
    'android/app/src/main/java/co/edgesecure/app/MainApplication.kt',
    'src/components/scenes/CreateWalletImportScene.tsx',
    'src/components/themed/FilledTextInput.tsx',
    'src/constants/WalletAndCurrencyConstants.ts',
    'e2e/core/keyboards.ts',
    'e2e/rigs/createWallet.ts',
    'e2e/rigs/keyboard.ts'
  ],
  surfaces: {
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
  apps: ['edge-android'],
  minutes: 4,
  scenarios: {
    async secrets(ctx) {
      const zano = WALLET_TYPE_ROWS.filter(({ type }) => type === 'wallet:zano')
      if (zano.length === 0) {
        throw new HarnessError(
          'The app offers no Zano, the asset this test needs for its passphrase field'
        )
      }

      const device = ctx.device('phone')
      const account = await ctx.freshAccount({ shared: true })
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')

      // The search is an ordinary field, which gets everything:
      await openCreateList(ctx, 'phone')
      await focusField(ctx, UNNAMED, 'phone')
      await typeInField(ctx, UNNAMED, WORDS, {}, 'phone')
      await requireOffers(ctx, UNNAMED, 'phone')
      await tapFirm(device, { id: `${UNNAMED}.clearIcon` })
      await closeKeyboard(ctx, 'phone')

      await selectAssets(ctx, walletTypeGroups(zano), 'phone')
      await leaveCreateList(device)
      await tapFirm(device, { text: 'Import Wallets' })
      await device.waitForAnimationToEnd({})

      await focusNthField(ctx, UNNAMED, 1, 'phone')
      await typeInField(ctx, UNNAMED, NOT_A_PASSPHRASE, {}, 'phone')
      await expectOffer(ctx, UNNAMED, OFFERS_NONE, 'phone')
      await closeKeyboard(ctx, 'phone')

      // The key's own field, the upper one, is empty until now:
      await focusField(ctx, UNNAMED, 'phone')
      await typeInField(ctx, UNNAMED, NOT_A_KEY, {}, 'phone')
      await expectOffer(ctx, UNNAMED, OFFERS_NONE, 'phone')
      await closeKeyboard(ctx, 'phone')
      await ctx.checkpoint('typed', {
        on: 'phone',
        screenshot: false,
        expect: [{ text: NOT_A_KEY }, { text: NOT_A_PASSPHRASE }]
      })
    }
  }
})
