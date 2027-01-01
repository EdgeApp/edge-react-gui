import { defineHarness } from '../../../core/e2eSpec'
import { cleanUp } from '../../../rigs/cleanUp'
import { cliCreateForPhone, cliRequirePlugins } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openWalletList } from '../../../rigs/navigation'
import {
  outlastSceneSave,
  relaunchPastSurvey
} from '../../../rigs/savedAccounts'
import { giveStatusCards } from '../../../rigs/statusCard'
import { tapFirm } from '../../../rigs/tap'
import { waitGone } from '../../../rigs/waitGone'
import { openWallet } from '../../../rigs/walletMenu'

const BITCOIN = { name: 'Card Bitcoin', code: 'BTC' }
const ETHER = { name: 'Card Ether', code: 'ETH' }
const CARD = 'Bitcoin status card of an end-to-end test'
/** Never dismissed, so it shows that the app has the server's cards. */
const OTHER_CARD = 'Ethereum status card of an end-to-end test'
const CLOSE = { id: 'edgeCardCloseButton' }
/** Every wallet's own scene has it. */
const WALLET_SCENE = { id: 'gearIcon' }
/** In the scene's header, which does not scroll away. */
const HEADER = { id: 'chevronBack' }
/** A title under the card's place on that scene. */
const UNDER_CARD = { text: 'Recent Transactions' }

/**
 * The card the info server can put on one asset's wallets, such as a notice of
 * trouble on its chain. Which cards pass the app's filters is a unit test's
 * (`src/__tests__/components/PromoCards.test.tsx`).
 */
export default defineHarness({
  id: 'wallets/details/statusCard',
  title:
    "An asset's status card shows on that asset's wallet alone, and stays away once it is dismissed",
  kind: 'e2e',
  covers: [
    'src/actions/AccountReferralActions.ts',
    'src/components/cards/InfoCard.tsx',
    'src/components/cards/InfoCardCarousel.tsx',
    'src/components/scenes/WalletDetailsScene.tsx',
    'src/util/infoUtils.ts',
    'e2e/rigs/navigation.ts',
    'e2e/rigs/statusCard.ts',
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
        { role: 'phone', needs: { class: 'android-phone' }, simulator: 'never' }
      ]
    }
  },
  stack: 'isolated',
  world: 'fresh',
  cli: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: 6,
  scenarios: {
    async shownAndDismissed(ctx) {
      const device = ctx.device('phone')
      let passed = false
      const undo = await giveStatusCards(ctx, {
        bitcoin: CARD,
        ethereum: OTHER_CARD
      })
      const openWithCard = async (
        wallet: typeof BITCOIN,
        text: string
      ): Promise<void> => {
        await openWallet(ctx, wallet, 'phone')
        await device.scrollUntilVisible({
          element: { text },
          direction: 'DOWN'
        })
      }
      try {
        const account = await ctx.freshAccount()
        await cliRequirePlugins(ctx, ['bitcoin', 'ethereum'])
        for (const [type, { name }] of [
          ['bitcoin', BITCOIN],
          ['ethereum', ETHER]
        ] as const) {
          await cliCreateForPhone(ctx, `wallet:${type}`, name)
        }
        await launchCleared(ctx, 'phone')
        await signInWithPassword(ctx, account, 'phone')
        await dismissModals(ctx, 'phone')

        await openWalletList(ctx, 'phone')
        await openWithCard(BITCOIN, CARD)
        await ctx.checkpoint('card-on-bitcoin', {
          on: 'phone',
          expect: [{ text: CARD }, { text: OTHER_CARD, absent: true }]
        })
        await goBack(ctx, 'phone')
        await openWithCard(ETHER, OTHER_CARD)
        await ctx.checkpoint('own-card-on-ethereum', {
          on: 'phone',
          expect: [{ text: OTHER_CARD }, { text: CARD, absent: true }]
        })
        await goBack(ctx, 'phone')

        await openWithCard(BITCOIN, CARD)
        await tapFirm(device, CLOSE)
        await waitGone(ctx, { text: CARD }, 'phone')
        // The app hides the card before it has saved that it was dismissed, and
        // one that is killed in between has every right to show it again. The
        // wait is the one for a tab's choice, which is longer than this needs:
        await outlastSceneSave(ctx, HEADER, 'phone')

        await relaunchPastSurvey(ctx, account, 'phone')
        await openWalletList(ctx, 'phone')
        // A card that is gone looks like one that has not come yet, so the other
        // asset's has to show first:
        await openWithCard(ETHER, OTHER_CARD)
        await goBack(ctx, 'phone')
        await openWallet(ctx, BITCOIN, 'phone')
        await ctx.checkpoint('stays-dismissed', {
          on: 'phone',
          expect: [WALLET_SCENE, { text: CARD, absent: true }]
        })
        // Android lists only what is on the screen, and the card's place can be
        // under its foot:
        await device.scrollUntilVisible({
          element: UNDER_CARD,
          direction: 'DOWN'
        })
        await ctx.checkpoint('stays-dismissed-below', {
          on: 'phone',
          expect: [UNDER_CARD, { text: CARD, absent: true }]
        })
        passed = true
      } finally {
        await cleanUp(ctx, passed, undo)
      }
    }
  }
})
