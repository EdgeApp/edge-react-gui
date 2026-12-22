import { asNumber, asObject, asOptional, asString } from 'cleaners'

import type { EdgeE2eContext } from '../core/context'
import type { ControlClient, FixedRates } from '../core/control'
import {
  priceAlertHistory,
  priceAlertRate,
  type PushUnit,
  waitForSend
} from '../core/priceAlert'
import { rateHistoryDocs, RATES_DATA } from '../core/rateHistory'
import { HarnessError } from '../core/result'
import { poll, pollPushDevice } from '../core/serverChecks'
import { cleanUp } from './cleanUp'
import { launchCleared } from './launch'
import { signInWithPassword } from './login'
import { dismissModals } from './modals'
import { closeNotifications } from './notifications'

/** The notification the hourly Bitcoin alert sends, as the app words it. */
export const BITCOIN_UP = '.*Bitcoin \\(BTC\\) is up.*'

/**
 * A document of the stack's databases, as `find` answers it: a rig may not
 * import the stack's own type.
 */
type CouchDoc = Awaited<ReturnType<ControlClient['find']>>[number]

/** What a scenario reads of a price alert's trigger, as the push server stores it. */
export const asPriceTrigger = asObject({
  currencyPair: asOptional(asString),
  hourlyChange: asOptional(asNumber)
})

/**
 * A push device's waiting Bitcoin price alert. One that another replaced
 * stays in the database as cancelled, so only a waiting one counts.
 */
export async function findBitcoinAlert(
  ctx: EdgeE2eContext,
  deviceId: string
): Promise<CouchDoc | undefined> {
  const [alert] = await ctx.stack.control.find('push-events', {
    deviceId,
    state: 'waiting',
    'trigger.type': 'price-change',
    'trigger.pluginId': 'bitcoin'
  })
  return alert
}

/** A price alert the push server has sent, as `withBitcoinAlert` hands it over. */
export interface SentAlert {
  /** This launch's push device, never an earlier run's. */
  deviceId: string
  /**
   * Reads the publish daemon's log since before the price moved, and copies
   * it to the run's log: `checkDelivered` judges the delivery by it.
   */
  readPublish: () => Promise<string>
}

/**
 * Sets off a real Bitcoin price alert, on a stack that delivers its pushes,
 * and calls `onSent` once the publish daemon has taken the push for this
 * launch's device. The phone is then on its home screen, with Edge in the
 * background and the account `user` signed in, and the push may still be on
 * its way: `openNotificationsShowing` waits for it.
 *
 * `fixedRates` are the stack's prices before the move. Bitcoin's is their
 * `default`, so no override may name it.
 *
 * Whether or not `onSent` passes, the notifications are put away, the stored
 * prices are removed and the stack's fixed rates are cleared.
 */
export async function withBitcoinAlert(
  ctx: EdgeE2eContext,
  role: string,
  fixedRates: FixedRates,
  onSent: (alert: SentAlert) => Promise<void>
): Promise<void> {
  const { control } = ctx.stack
  const { loginId } = ctx.account('user')
  // No override names Bitcoin, so its price is the default one:
  const price = fixedRates.default
  let rows: Array<{ _id: string }> = []
  // A stack reused with --stack keeps earlier runs' devices, whose
  // tokens are stale, and their price alerts; none of them is this
  // launch's:
  const holdsLogin = { loginIds: { $elemMatch: { $eq: loginId } } }
  const earlier = new Set(
    (await control.find('push-devices', holdsLogin)).map(doc => doc._id)
  )
  let passed = false
  try {
    await control.setFixedRates(fixedRates)
    await launchCleared(ctx, role)
    await signInWithPassword(ctx, ctx.account('user'), role)
    // The push needs the permission: Enable on the login's sheet, then
    // Allow on the phone's prompt (nothing else in the app asks for it):
    await dismissModals(ctx, role, { notifications: 'enable' })

    // Logging in registers the device, with its Firebase token, and
    // turns on a price alert for each wallet asset (the app's default):
    const device = await pollPushDevice(
      async () => await control.find('push-devices', holdsLogin),
      earlier
    )
    const alert = await poll(
      'Bitcoin price alert',
      async () => await findBitcoinAlert(ctx, device._id)
    )
    const { hourlyChange } = asPriceTrigger(alert.trigger)
    ctx.log(
      `price alert ${alert._id} on device ${device._id}: ${JSON.stringify(
        alert.trigger
      )}`
    )

    // The price an hour and a day ago, then a price past the hourly
    // threshold, which the daemon turns into a push:
    const { to: publishFrom } = await control.serverLog('push-publish', 'end')
    const { to: changeFrom } = await control.serverLog(
      'push-price-change',
      'end'
    )
    rows = rateHistoryDocs(priceAlertHistory(Date.now(), 'bitcoin', price))
    await control.putDocs(RATES_DATA, rows)
    // In the foreground the push is only an in-app flash, which neither
    // phone posts as a notification, so Edge goes to the background first:
    await ctx.device(role).pressKey({ key: 'Home' })
    const moved = priceAlertRate(price, hourlyChange)
    await control.setFixedRates({
      ...fixedRates,
      overrides: [
        { rate: moved, pluginId: 'bitcoin', tokenId: null },
        ...fixedRates.overrides
      ]
    })
    ctx.log(`Bitcoin moved from ${price} to ${moved} USD`)

    // The publish daemon took the message for this device. It logs that
    // before it calls Firebase, so `onSent` judges the outcome, once the
    // phone has had the push:
    const readLog = async (unit: PushUnit): Promise<string> =>
      (
        await control.serverLog(
          unit,
          unit === 'push-publish' ? publishFrom : changeFrom
        )
      ).text
    await waitForSend(device._id, readLog, line => {
      ctx.log(line)
    })
    // The price-change daemon's decision that set it off:
    const change = await readLog('push-price-change')
    if (!change.includes('Sending price change')) {
      throw new HarnessError(
        `The price-change daemon logged no "Sending price change":\n${change}`
      )
    }
    ctx.log(`push-price-change log:\n${change}`)

    await onSent({
      deviceId: device._id,
      readPublish: async () => {
        const text = await readLog('push-publish')
        ctx.log(`push-publish log:\n${text}`)
        return text
      }
    })
    passed = true
  } finally {
    await cleanUp(ctx, passed, [
      async () => {
        await closeNotifications(ctx, role)
      },
      async () => {
        if (rows.length > 0) {
          await control.removeDocs(
            RATES_DATA,
            rows.map(row => row._id)
          )
        }
      },
      async () => {
        await control.setFixedRates(null)
      }
    ])
  }
}
