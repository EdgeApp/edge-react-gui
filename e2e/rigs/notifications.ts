import type { EdgeE2eContext } from '../core/context'
import { hierarchyTexts } from '../core/device'

/**
 * How long the shade is looked at for a text, and how long apart. Firebase
 * hands an iPhone's push to APNs, and a phone took up to a minute to show
 * one the push server had sent.
 */
const NOTIFICATION_WAIT_MS = 120000
const NOTIFICATION_RETRY_MS = 10000
/** How long a new notification's banner shows before it joins the list. */
const BANNER_MS = 8000

/** Opens the phone's notification shade (Android) or Notification Center (iOS) from the home screen. */
async function openNotifications(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  // Notification Center comes down from the top left on an iPhone; the
  // shade from anywhere along an Android phone's top edge:
  await device.swipe({
    start: ctx.platform(role) === 'ios' ? '10%, 0%' : '50%, 0%',
    end: ctx.platform(role) === 'ios' ? '10%, 70%' : '50%, 70%'
  })
  // A read of the screen while it still slides down can find it closed:
  await device.waitForAnimationToEnd({})
}

/**
 * Opens the shade until it shows `text`, for NOTIFICATION_WAIT_MS: each look
 * is a read of the screen's elements, which changes nothing on it, and a
 * shade without the text is put away before the next look. The shade is
 * left open, for the checkpoint after it, which fails with its screenshot
 * when the text never showed.
 *
 * A look can find the text on the banner the phone shows when the push
 * lands, which a swipe that starts on it does not get past, and which is
 * gone a few seconds later. So once the text shows, the shade is put away
 * and opened again after the banner has joined the list.
 */
export async function openNotificationsShowing(
  ctx: EdgeE2eContext,
  text: string,
  role?: string
): Promise<void> {
  const pattern = new RegExp(`^(?:${text})$`, 's')
  const deadline = Date.now() + NOTIFICATION_WAIT_MS
  for (;;) {
    await openNotifications(ctx, role)
    const texts = hierarchyTexts(await ctx.device(role).hierarchy())
    if (texts.some(shown => pattern.test(shown))) {
      await closeNotifications(ctx, role)
      await new Promise(resolve => setTimeout(resolve, BANNER_MS))
      await openNotifications(ctx, role)
      return
    }
    if (Date.now() >= deadline) {
      ctx.log(
        `no "${text}" in the shade after ${NOTIFICATION_WAIT_MS / 1000} s`
      )
      return
    }
    await closeNotifications(ctx, role)
    await new Promise(resolve => setTimeout(resolve, NOTIFICATION_RETRY_MS))
  }
}

/**
 * Puts the notifications away and leaves the phone on its home screen. On
 * an iPhone, Notification Center is the Cover Sheet: while it is down the
 * phone counts as locked, and the next run's stack link fails with "the
 * device is locked", so a swipe up from the bottom edge puts it away first.
 */
export async function closeNotifications(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  if (ctx.platform(role) === 'ios') {
    await device.swipe({ start: '50%, 99%', end: '50%, 20%' })
  }
  await device.pressKey({ key: 'Home' })
}
