import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS, hierarchyTexts } from '../core/device'
import { scrollToEnd } from './navigation'
import { pollUntil, type WaitClock } from './pollUntil'
import { tapFirm } from './tap'

/** The Edge Login scene's warning card title (`edge_login_warning_title`). */
export const EDGE_LOGIN_WARNING = 'Warning!'

/** The button that grants the login, once its countdown has ended. */
export const GRANT_FULL_ACCESS = 'Grant Full Access'

/** The button that leaves the Edge Login scene without granting anything. */
export const DENY = 'Deny'

/** The modal the app raises once a grant has gone through. */
export const EDGE_LOGIN_SUCCESS = 'Edge Login Successful'

/**
 * How long the grant button may take to lose its countdown: the scene counts
 * 5 s once the end of the warning has been on screen, and a phone's look at
 * its screen takes seconds.
 */
export const GRANT_READY_MS = 15000

/** The pause between two looks at the grant button. */
export const GRANT_POLL_MS = 1000

/** How long the grant may take to reach the login server and come back. */
export const GRANT_DONE_MS = 30000

/**
 * The grant button as a phone pattern, which a phone matches against part of
 * a label: the button's own text, alone or in a label that joins it to
 * others with ", " (as an iPhone's can), never the countdown's
 * "Grant Full Access (n)".
 */
export const GRANT_PATTERN = `(^|, )${GRANT_FULL_ACCESS}(, |$)`

/** The grant button's label while it counts down: "Grant Full Access (n)". */
const COUNTDOWN = /^Grant Full Access \(\d+\)$/

/**
 * The texts of a screen, each label that joins several (as an iPhone's can)
 * split into its parts.
 */
const textsOf = (texts: string[]): string[] =>
  texts.flatMap(text => text.split(', '))

/**
 * On the Edge Login scene, grants the login. The scene enables its button
 * only after a countdown, which starts once the end of the warning has been
 * on screen (`EdgeLoginScene.tsx`), so this scrolls to the end first, then
 * waits for the button to read `Grant Full Access` alone, taps it, and
 * answers "Edge Login Successful". Fails, naming the countdown it last saw,
 * if the button never loses it.
 */
export async function grantEdgeLogin(
  ctx: EdgeE2eContext,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({
    text: EDGE_LOGIN_WARNING,
    timeout: ELEMENT_TIMEOUT_MS
  })
  await scrollToEnd(ctx, role)
  await pollUntil(
    async () => textsOf(hierarchyTexts(await device.hierarchy())),
    texts => (texts.includes(GRANT_FULL_ACCESS) ? true : undefined),
    {
      timeoutMs: GRANT_READY_MS,
      intervalMs: GRANT_POLL_MS,
      failure: texts => {
        const countdown = texts.find(text => COUNTDOWN.test(text))
        return `the Edge Login scene shows no "${GRANT_FULL_ACCESS}" button within ${
          GRANT_READY_MS / 1000
        } s: it last showed ${
          countdown == null
            ? `no grant button, showing: ${texts.join(' | ')}`
            : `"${countdown}"`
        }`
      },
      clock
    }
  )
  await tapFirm(device, { text: GRANT_PATTERN })
  await device.assertVisible({
    text: EDGE_LOGIN_SUCCESS,
    timeout: GRANT_DONE_MS
  })
  await tapFirm(device, { text: '^OK$', below: { text: EDGE_LOGIN_SUCCESS } })
  await device.waitForAnimationToEnd({})
}

/** On the Edge Login scene, denies the login, which only leaves the scene. */
export async function denyEdgeLogin(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: DENY })
  await device.waitForAnimationToEnd({})
}
