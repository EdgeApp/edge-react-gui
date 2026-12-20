import { hierarchyTexts } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import {
  checkDelivered,
  PRICE_MODAL_BUTTONS,
  PRICE_QUESTION,
  priceModalButtons
} from '../../../core/priceAlert'
import { CheckpointFailure } from '../../../core/result'
import {
  openNotification,
  openNotificationsShowing
} from '../../../rigs/notifications'
import { BITCOIN_UP, withBitcoinAlert } from '../../../rigs/priceAlert'
import { WALLET_PRICES } from '../../../rigs/prices'
import { tapFirm } from '../../../rigs/tap'

/** The modal's title, which nothing else in the app or on the phone shows. */
const MODAL_TITLE = 'Price Notification'

/** The modal's one message: the push's own text, then what it asks. */
const MODAL_MESSAGE = `${BITCOIN_UP}${PRICE_QUESTION} BTC\\?`

/** How long the app may take to come back and follow the push. */
const MODAL_WAIT_MS = 30000

/**
 * Opening a delivered price push from the phone's notifications: the app
 * comes up on the Price Notification modal for the push's asset, which
 * offers to buy, sell or exchange it, and Exchange goes on to the swap scene.
 * It opens no wallet.
 */
export default defineHarness({
  id: 'notifications/push/priceChange',
  title:
    'Opening a price push shows the Price Notification modal for its asset, and Exchange opens the swap scene',
  kind: 'e2e',
  covers: [
    'src/components/services/DeepLinkingManager.tsx',
    'src/util/PushMessageParser.ts',
    'src/actions/DeepLinkingActions.tsx',
    'src/actions/NotificationActions.ts',
    'src/components/modals/ButtonsModal.tsx',
    'src/components/scenes/SwapCreateScene.tsx',
    'e2e/core/priceAlert.ts',
    'e2e/core/rateHistory.ts',
    'e2e/core/serverChecks.ts',
    'e2e/rigs/cleanUp.ts',
    'e2e/rigs/notifications.ts',
    'e2e/rigs/priceAlert.ts'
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
  stackOptions: { tapOpensPriceModal: { push: 'deliver' } },
  world: 'fixture',
  fixtures: ['hello'],
  apps: ['edge-ios', 'edge-android'],
  minutes: 5,
  scenarios: {
    async tapOpensPriceModal(ctx) {
      const device = ctx.device('phone')
      await withBitcoinAlert(
        ctx,
        'phone',
        WALLET_PRICES,
        async ({ deviceId, readPublish }) => {
          // A push that never came cannot be opened; the publish log then says
          // whether the stack is to blame:
          await openNotificationsShowing(ctx, BITCOIN_UP, 'phone')
          await checkDelivered(
            async () => {
              await openNotification(ctx, BITCOIN_UP, 'phone')
            },
            readPublish,
            deviceId
          )

          // The app can still be coming to the front, and a checkpoint reads
          // which app is there before it waits for anything:
          await device.assertVisible({
            text: MODAL_TITLE,
            timeout: MODAL_WAIT_MS
          })
          await ctx.checkpoint('price-modal', {
            on: 'phone',
            expect: [{ text: MODAL_TITLE }, { text: MODAL_MESSAGE }]
          })

          // The tab bar behind the modal has the same three labels, so an
          // `expect` on them would pass without the buttons:
          const shown = priceModalButtons(
            hierarchyTexts(await device.hierarchy())
          )
          const missing = PRICE_MODAL_BUTTONS.filter(
            label => !shown.includes(label)
          )
          if (missing.length > 0) {
            throw new CheckpointFailure(
              `The Price Notification modal has no ${missing.join(
                ', '
              )} button under its message`
            )
          }

          await tapFirm(device, {
            text: '^Exchange$',
            below: { text: MODAL_MESSAGE }
          })
          // Only the swap scene asks for both wallets: the Sell tab can ask
          // for the source one alone, and the Buy tab for the receiving one.
          await ctx.checkpoint('price-exchange', {
            on: 'phone',
            expect: [
              { text: 'Select Source Wallet' },
              { text: 'Select Receiving Wallet' },
              { text: MODAL_TITLE, absent: true }
            ]
          })
        }
      )
    }
  }
})
