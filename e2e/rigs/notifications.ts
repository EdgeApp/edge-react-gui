import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  type HierarchyNode,
  hierarchyTexts
} from '../core/device'
import { HarnessError } from '../core/result'

/**
 * How long the shade is looked at for a text, and how long apart. Firebase
 * hands an iPhone's push to APNs, and a phone took up to a minute to show
 * one the push server had sent.
 */
const NOTIFICATION_WAIT_MS = 120000
const NOTIFICATION_RETRY_MS = 10000
/** How long apart the home screen is looked at for a banner's end. */
const BANNER_RETRY_MS = 1000
/**
 * How long the swipe that opens an iPhone's notification takes. This time,
 * and the swipe's start an eighth of the way in from the notification's left
 * edge, are the values that opened it on the test phones, not measured
 * limits.
 */
const OPEN_SWIPE_MS = 600
/** How long apart the looks at whether that swipe opened it. */
const OPENED_RETRY_MS = 1000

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
 * shade without the text is put away before the next look. It returns with
 * the shade open whether or not the text showed, so the caller's next step
 * is what fails for a text that never did: a checkpoint, which saves a
 * screenshot, or `openNotification`, which does not.
 *
 * A look can find the text on the banner the phone shows when the push
 * lands, which a swipe that starts on it does not get past, and which is
 * gone a few seconds later. So once the text shows, the shade is put away
 * until the home screen no longer shows it, when the banner has joined the
 * list, and is then opened and read again.
 */
export async function openNotificationsShowing(
  ctx: EdgeE2eContext,
  text: string,
  role?: string
): Promise<void> {
  const pattern = wholeText(text)
  const deadline = Date.now() + NOTIFICATION_WAIT_MS
  const isShown = async (): Promise<boolean> =>
    hierarchyTexts(await ctx.device(role).hierarchy()).some(shown =>
      pattern.test(shown)
    )
  const pause = async (ms: number): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }

  while (Date.now() < deadline) {
    await openNotifications(ctx, role)
    const found = await isShown()
    await closeNotifications(ctx, role)
    if (found) {
      while (Date.now() < deadline && (await isShown())) {
        await pause(BANNER_RETRY_MS)
      }
      if (Date.now() >= deadline) break
      await openNotifications(ctx, role)
      if (await isShown()) return
      await closeNotifications(ctx, role)
    }
    await pause(
      Math.max(0, Math.min(NOTIFICATION_RETRY_MS, deadline - Date.now()))
    )
  }
  await openNotifications(ctx, role)
  // The push can have landed in the last pause:
  if (await isShown()) return
  ctx.log(`no "${text}" in the shade after ${NOTIFICATION_WAIT_MS / 1000} s`)
}

/**
 * Opens the notification that shows `text` in the open shade, which brings
 * its app to the front. On Android that is a tap. In an iPhone's Notification
 * Center a tap sent by Mason only slides the notification aside for a moment,
 * over an Open button, and opens nothing, so there it is the swipe to the
 * right that opens it, across the notification. Either way the app gets the
 * same event: its notification was opened.
 *
 * A swipe can end without opening anything, which is no fault of the app's,
 * so an iPhone's Notification Center that still shows the notification after
 * ELEMENT_TIMEOUT_MS is a `HarnessError`. One that has gone is enough: what
 * the app then shows, or that it crashed, is for the caller to check.
 */
export async function openNotification(
  ctx: EdgeE2eContext,
  text: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  if (ctx.platform(role) === 'android') {
    await device.tapOn({ text, timeout: ELEMENT_TIMEOUT_MS })
    return
  }
  await device.assertVisible({ text, timeout: ELEMENT_TIMEOUT_MS })
  const tree = await device.hierarchy()
  const pattern = wholeText(text)
  const shown = hierarchyTexts(tree).find(found => pattern.test(found))
  const notification =
    shown == null ? undefined : findInHierarchy(tree, { text: shown })
  const bounds = notification?.bounds
  if (bounds == null) {
    throw new HarnessError(
      `The hierarchy gives no bounds for the notification "${text}"`
    )
  }
  const y = Math.round(bounds.y + bounds.height / 2)
  await device.swipe({
    start: `${Math.round(bounds.x + bounds.width / 8)}, ${y}`,
    end: `${Math.round(bounds.x + bounds.width)}, ${y}`,
    duration: OPEN_SWIPE_MS
  })

  // The app can show the push's text too, so only an element with the
  // notification's own id counts as the notification:
  const deadline = Date.now() + ELEMENT_TIMEOUT_MS
  while (showsIn(await device.hierarchy(), pattern, notification?.id)) {
    if (Date.now() >= deadline) {
      throw new HarnessError(
        `The swipe did not open the notification "${text}": Notification Center still shows it after ${
          ELEMENT_TIMEOUT_MS / 1000
        } s`
      )
    }
    await new Promise(resolve => setTimeout(resolve, OPENED_RETRY_MS))
  }
}

/** Whether an element with this id shows a text the pattern matches. */
const showsIn = (
  node: HierarchyNode,
  pattern: RegExp,
  id: string | undefined
): boolean =>
  (node.id === id && node.text != null && pattern.test(node.text)) ||
  (node.children ?? []).some(child => showsIn(child, pattern, id))

/** `text` as a pattern for an element's whole text. */
const wholeText = (text: string): RegExp => new RegExp(`^(?:${text})$`, 's')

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
