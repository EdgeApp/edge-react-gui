import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import { cleanUp } from '../../../rigs/cleanUp'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack } from '../../../rigs/navigation'
import {
  addPromotionCode,
  makePromotion,
  PROMOTIONS,
  tapRowUnder
} from '../../../rigs/promotion'
import { openSettingsRow, readSwitch, showsText } from '../../../rigs/settings'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'

const EXCHANGE = 'Exchange Settings'
/** The exchange the promotion prefers, by its plugin and by its name. */
const PREFERRED = { pluginId: 'thorchain', name: 'Thorchain' }
/** A text of the scene that every build has, whichever exchanges it is built with. */
const EXCHANGE_HEADER = 'Preferred Exchange'
/** What the scene says over an exchange that a promotion chose, and for an account with no choice. */
const PROMOTED =
  'When multiple exchanges can fill an order, the current promotion always prefers:'
const BEST_PRICE = 'Pick best price'

/**
 * A promotion that prefers one exchange, for an account that has chosen none:
 * once the promotion is removed, the scene is back at its default.
 */
export default defineHarness({
  id: 'settings/exchange/promotion',
  title:
    'Exchange Settings names the exchange a promotion prefers, and removing it brings the default back',
  kind: 'e2e',
  covers: [
    'src/actions/AccountReferralActions.ts',
    'src/components/scenes/PromotionSettingsScene.tsx',
    'src/components/scenes/SwapSettingsScene.tsx',
    'src/util/ReferralHelpers.ts',
    'e2e/rigs/promotion.ts',
    'e2e/rigs/settings.ts'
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
    async chosenExchange(ctx) {
      const { control } = ctx.stack
      const device = ctx.device('phone')
      const promotion = makePromotion(control, [
        {
          pluginId: PREFERRED.pluginId,
          preferredSwap: true,
          startDate: '2020-01-01T00:00:00.000Z',
          durationDays: 36500
        }
      ])
      let passed = false
      try {
        await promotion.put()

        const account = await ctx.freshAccount()
        await launchCleared(ctx, 'phone')
        await signInWithPassword(ctx, account, 'phone')
        await dismissModals(ctx, 'phone')
        await openSideMenu(ctx, 'phone')
        await openSettings(ctx, 'phone')
        // A build without the exchange could not name it, which is no fault of
        // the app's:
        await openSettingsRow(device, EXCHANGE)
        await readSwitch(device, PREFERRED.name, { fromBuild: EXCHANGE_HEADER })
        await goBack(ctx, 'phone')
        await openSettingsRow(device, PROMOTIONS)
        await addPromotionCode(ctx, promotion.code, 'phone')
        await goBack(ctx, 'phone')

        await openSettingsRow(device, EXCHANGE, { direction: 'UP' })
        await ctx.checkpoint('promoted-exchange', {
          on: 'phone',
          expect: [{ text: PROMOTED }, { text: BEST_PRICE, absent: true }]
        })
        // The row under the promotion's words is the only thing it takes away,
        // and the same exchange has a switch further down:
        await tapRowUnder(ctx, PROMOTED, PREFERRED.name, 'phone')
        if (!(await showsText(device, BEST_PRICE, { gone: PROMOTED }))) {
          throw new CheckpointFailure(
            `Exchange Settings does not show "${BEST_PRICE}" once the promotion is removed`
          )
        }
        await ctx.checkpoint('default-again', {
          on: 'phone',
          expect: [{ text: BEST_PRICE }, { text: PROMOTED, absent: true }]
        })
        passed = true
      } finally {
        await cleanUp(ctx, passed, promotion.remove)
      }
    }
  }
})
