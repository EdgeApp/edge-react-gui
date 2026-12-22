import { asMaybe, asNumber, asObject } from 'cleaners'

import { errorMessage } from '../../src/util/errorMessage'
import type { Credentials, EdgeE2eContext } from '../core/context'
import type { CaptchaMode, ControlClient } from '../core/control'
import {
  ELEMENT_TIMEOUT_MS,
  type ElementSelector,
  findInHierarchy,
  findNode,
  type HierarchyNode,
  hierarchyTexts,
  isCommandFailure
} from '../core/device'
import { type Box, hasArea, type Region } from '../core/imageMask'
import { BlockedError, CheckpointFailure, HarnessError } from '../core/result'
import { poll } from '../core/serverChecks'
import {
  CHALLENGE_TITLE,
  CHALLENGE_TITLE_SELECTOR,
  challengeGone,
  closeChallenge,
  requireChallenge
} from './challengeModal'
import { cleanUp } from './cleanUp'
import { acceptUsername, typeUsername } from './credentials'
import { launchCleared } from './launch'
import { readUntil } from './readUntil'
import { finishSignUp, landOnHome, openSignUp } from './signUp'
import { noBounds, tapCenter } from './tap'

/**
 * The sign-up rates of the CAPTCHA mode `off`, as
 * `e2e/fixtures/stack/captcha.json` has them.
 */
export const OFF_SIGN_UP_RATES = { altcha: 1000000000 }

/**
 * The Altcha maximums as the login server cleans them: one for each kind of
 * challenge, and it drops the whole map when one is missing.
 */
const asMaximums = asObject({
  altcha: asNumber,
  hcaptcha: asNumber,
  procaptcha: asNumber,
  recaptcha: asNumber
})
type Maximums = ReturnType<typeof asMaximums>

/** The login server's kinds of challenge. */
export type ChallengeType = keyof Maximums

/** The kinds whose challenge shows a provider's widget to tap. */
export type CaptchaProvider = Exclude<ChallengeType, 'altcha'>

/** What a provider's widget looks like, as the phones showed it. */
interface Widget {
  /** A text both phones list once the widget is drawn. */
  shows: string
  /** The widget's size, in the page's CSS pixels. */
  size: { width: number; height: number }
  /** Where its test notice is, when no element has the notice's box. */
  notice?: Box
}

/** The notices of the providers' test keys that the hierarchy has a box for. */
export const RECAPTCHA_NOTICE =
  'This reCAPTCHA is for testing purposes only. Please report to the site admin if you are seeing this.'
export const PROCAPTCHA_NOTICE =
  '⚠ Test mode: this site key ALWAYS PASSES. Do not use in production.'

/** What Prosopo's own widget says once it has refused the user. */
export const PROCAPTCHA_REFUSAL =
  'You answered one or more captchas incorrectly'

const WIDGETS: Record<CaptchaProvider, Widget> = {
  hcaptcha: {
    shows: 'I am human',
    size: { width: 303, height: 77 },
    // An iPhone gives the checkbox the notice's text, and an Android phone
    // does not list the notice at all:
    notice: { x: 3, y: 47, width: 220, height: 28 }
  },
  recaptcha: {
    shows: 'This reCAPTCHA is for testing purposes only',
    size: { width: 303, height: 77 }
  },
  procaptcha: {
    shows: 'I am human',
    size: { width: 303, height: 81 }
  }
}

/** Where to tap a widget to check it. */
interface TapTarget {
  /** The elements that check it, by phone. */
  elements: ElementSelector[]
  /**
   * The middle of its checkbox from the widget's top left corner, in the
   * page's CSS pixels, for a phone that lists none of them.
   */
  checkboxAt: { x: number; y: number }
}

/**
 * Procaptcha has no entry: Prosopo serves its widget live and has moved the
 * checkbox before, so only the checkbox's own element is tapped there. The
 * label beside the checkbox has the checkbox's own text and is listed first
 * on both phones, so a selector by that text, like hcaptcha's, would tap the
 * label. `tappableCheckbox` picks the checkbox by its type, `CheckBox` or
 * `Switch`.
 */
const TAP_TARGETS: Record<Exclude<CaptchaProvider, 'procaptcha'>, TapTarget> = {
  hcaptcha: {
    // The label, which checks the widget too:
    elements: [{ text: 'I am human' }],
    checkboxAt: { x: 32, y: 39 }
  },
  recaptcha: {
    elements: [
      { id: 'recaptcha-anchor' },
      { text: "Recaptcha requires verification. I'm not a robot" }
    ],
    checkboxAt: { x: 28, y: 38 }
  }
}

/** A text on a provider's widget, for a checkpoint to expect. */
export const widgetText = (provider: CaptchaProvider): string =>
  WIDGETS[provider].shows

/** The challenge page's padding around the widget, in its CSS pixels. */
const PAGE_PADDING = 20

/** The modal's margin left of the page, in the same unit. */
const MODAL_MARGIN = 18

/** What the page says of its Altcha while that is still being solved. */
const ALTCHA_WORKING = 'Verifying...'

/** The same for a step, which may read it as a regular expression. */
const ALTCHA_WORKING_SELECTOR = ALTCHA_WORKING.replace('...', '')

/** Below which number each kind's Altcha is hidden, by the server's default. */
const DEFAULT_MAXIMUMS: Maximums = {
  altcha: 1000000,
  hcaptcha: 1000000,
  procaptcha: 1000000,
  recaptcha: 1000000
}

/**
 * The maximum of a held challenge's Altcha: hours of work for a phone, and
 * under 2^31, where the login server's arithmetic wraps.
 */
export const HELD_MAXIMUM = 2000000000

type CouchDoc = Awaited<ReturnType<ControlClient['find']>>[number]

/**
 * The stack's own Altcha maximums, as `holdChallenge` hands them over for
 * `releaseChallenge`.
 */
export interface HeldMaximums {
  altchaMaximums: Maximums
}

/**
 * The login server's `settings` document. It holds the stack's service keys,
 * so it is never logged, nor put in an error.
 */
async function readSettings(ctx: EdgeE2eContext): Promise<CouchDoc> {
  const [settings] = await ctx.stack.control.find('login-settings', {
    _id: 'settings'
  })
  if (settings == null) {
    throw new HarnessError('login-settings has no settings document')
  }
  return settings
}

/**
 * The Altcha maximums that are the stack's own, for a scenario to put back,
 * and whether one was still held. A cleanup that failed can leave a held
 * maximum on a kept stack. That is never the stack's own, so the server's
 * default stands in for it.
 *
 * The defaults also stand in for a missing map, so that no rig ever writes
 * the document without one: the login server writes a missing map back by
 * itself, which conflicts with a mode set just after. A server that has
 * started has already done so, so a scenario should never meet one.
 */
async function readMaximums(
  ctx: EdgeE2eContext
): Promise<{ own: Maximums; wasHeld: boolean }> {
  const { altchaMaximums } = await readSettings(ctx)
  const own = { ...(asMaybe(asMaximums)(altchaMaximums) ?? DEFAULT_MAXIMUMS) }
  let wasHeld = false
  for (const type of Object.keys(own) as ChallengeType[]) {
    if (own[type] !== HELD_MAXIMUM) continue
    own[type] = DEFAULT_MAXIMUMS[type]
    wasHeld = true
  }
  return { own, wasHeld }
}

/** Writes the Altcha maximums, and nothing else. */
async function writeMaximums(
  ctx: EdgeE2eContext,
  altchaMaximums: Maximums
): Promise<void> {
  const settings = await readSettings(ctx)
  await ctx.stack.control.putDocs('login-settings', [
    { ...settings, altchaMaximums }
  ])
}

/**
 * Runs `body` with the login server in a CAPTCHA mode, then puts the server
 * back to `off`, with the Altcha maximums it had, whether or not `body`
 * passed, and checks that it is. The mode restarts the server, so `body`
 * launches the app. A maximum that an earlier run left held is let go first.
 */
export async function withCaptcha(
  ctx: EdgeE2eContext,
  mode: CaptchaMode,
  body: () => Promise<void>
): Promise<void> {
  const { control } = ctx.stack
  const { own, wasHeld } = await readMaximums(ctx)
  let passed = false
  try {
    if (wasHeld) {
      ctx.log('login-settings: an earlier run left an Altcha maximum held')
      await writeMaximums(ctx, own)
    }
    // The restart loads the maximums too:
    await control.captcha(mode)
    await body()
    passed = true
  } finally {
    await cleanUp(ctx, passed, [
      async () => {
        await writeMaximums(ctx, own)
      },
      async () => {
        await control.captcha('off')
      },
      async () => {
        const { challengeCreationsPerSecond: rates } = await readSettings(ctx)
        if (!isOff(rates)) {
          throw new HarnessError(
            'login-settings: the sign-up rates are not those of mode off'
          )
        }
        ctx.log('login-settings: mode off')
      }
    ])
  }
}

function isOff(rates: unknown): boolean {
  const clean = asMaybe(asObject(asNumber))(rates)
  return (
    clean != null &&
    Object.keys(clean).length === 1 &&
    clean.altcha === OFF_SIGN_UP_RATES.altcha
  )
}

/**
 * Makes the Altcha beside each new challenge of a kind too hard to finish,
 * so that the challenge stays open once its provider's widget is checked:
 * the page answers only when it holds both. The widget, its keys and its
 * token stay as they are. The login server restarts, so call it before the
 * app is launched. `withCaptcha` puts the maximums back too.
 */
export async function holdChallenge(
  ctx: EdgeE2eContext,
  mode: CaptchaMode,
  type: ChallengeType
): Promise<HeldMaximums> {
  const { own } = await readMaximums(ctx)
  await writeMaximums(ctx, { ...own, [type]: HELD_MAXIMUM })
  // The restart loads the maximums:
  await ctx.stack.control.captcha(mode)
  return { altchaMaximums: own }
}

/**
 * Gives the next challenges their own difficulty back, after `holdChallenge`.
 * The login server restarts here too, with the app open on the username
 * scene. That is safe once the held challenge is closed: the app asks the
 * server nothing more until a username is typed, and this answers only when
 * the server is back.
 */
export async function releaseChallenge(
  ctx: EdgeE2eContext,
  mode: CaptchaMode,
  held: HeldMaximums
): Promise<void> {
  await writeMaximums(ctx, held.altchaMaximums)
  await ctx.stack.control.captcha(mode)
}

/** Waits for a challenge to open over the username scene. */
export async function waitForChallenge(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await ctx.device(role).assertVisible({
    text: CHALLENGE_TITLE_SELECTOR,
    timeout: ELEMENT_TIMEOUT_MS
  })
}

/**
 * Launches the app anew and goes to the username scene, where a challenge
 * opens by itself.
 */
export async function openChallenge(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await launchCleared(ctx, role)
  await openSignUp(ctx, role)
  await waitForChallenge(ctx, role)
}

/**
 * The hierarchy once a provider's widget is drawn, or has had time to be. The
 * challenge must still be open then.
 */
async function readWidget(
  ctx: EdgeE2eContext,
  provider: CaptchaProvider,
  role?: string
): Promise<HierarchyNode> {
  const device = ctx.device(role)
  // A phone may show a web page as one empty view, so what needs the
  // widget's elements says so itself:
  await device.assertVisible({
    text: WIDGETS[provider].shows,
    timeout: ELEMENT_TIMEOUT_MS,
    optional: true
  })
  const root = await device.hierarchy()
  requireChallenge(root)
  return root
}

/**
 * Where the challenge page draws a box that is given from its widget's top
 * left corner in CSS pixels, in the hierarchy's points. The widget is centred
 * under the page's padding, and that padding, or without the page's elements
 * the modal's margin, tells how many points a CSS pixel is.
 */
function widgetBox(root: HierarchyNode, { size }: Widget, box: Box): Box {
  const web = findNode(root, ({ type }) => type === 'WebView')
  if (web?.bounds == null || !hasArea(web.bounds)) {
    throw noBounds("the challenge's web view")
  }
  const form =
    findInHierarchy(web, { id: 'container' }) ??
    findInHierarchy(web, { text: 'form' })
  const { x, y, width } = web.bounds
  const scale =
    form?.bounds == null ? x / MODAL_MARGIN : (form.bounds.x - x) / PAGE_PADDING
  return {
    x: x + width / 2 + (box.x - size.width / 2) * scale,
    y: y + (PAGE_PADDING + box.y) * scale,
    width: box.width * scale,
    height: box.height * scale
  }
}

/**
 * Taps the checkbox of a provider's widget: by its element, or where the
 * page draws it on a phone that lists no such element. Procaptcha's is only
 * ever tapped by its element, once that is there. A phone that lists the
 * page as an empty view is then a harness error, and a page that lists other
 * elements but no checkbox is the app's failure (`waitForCheckbox`). The log
 * says which way it was, since a tap at a fixed point can miss a widget whose
 * provider has changed it.
 */
export async function tapWidget(
  ctx: EdgeE2eContext,
  provider: CaptchaProvider,
  role?: string
): Promise<void> {
  if (provider === 'procaptcha') {
    await tapCenter(ctx.device(role), await waitForCheckbox(ctx, role))
    ctx.log(`tapped the ${provider} widget by its element`)
    return
  }
  const { elements, checkboxAt } = TAP_TARGETS[provider]
  const root = await readWidget(ctx, provider, role)
  const [listed] = elements
    .flatMap(selector => findInHierarchy(root, selector)?.bounds ?? [])
    .filter(hasArea)
  const bounds =
    listed ??
    widgetBox(root, WIDGETS[provider], { ...checkboxAt, width: 0, height: 0 })
  await tapCenter(ctx.device(role), { bounds })
  ctx.log(
    listed == null
      ? `tapped the ${provider} widget at a fixed point: the phone listed no element to tap`
      : `tapped the ${provider} widget by its element`
  )
}

/** The types an Android phone and an iPhone give a page's checkbox. */
const CHECKBOX_TYPES = ['CheckBox', 'Switch']

/** How many taps a refused widget gets to show that it took one. */
export const MOST_TAPS = 10

/** How long the reads after such a tap look for the widget at work. */
const REACTION_MS = 2000

/**
 * Procaptcha's checkbox when it is there to tap: an element of one of
 * `CHECKBOX_TYPES` with the widget's text and a box with an area. Phones also
 * list it with an empty box, which is not there by this, before a tap and
 * while the widget works alike. Every check of the checkbox goes through here.
 */
const tappableCheckbox = (root: HierarchyNode): Box | undefined =>
  findNode(
    root,
    ({ text, type, bounds }) =>
      text === WIDGETS.procaptcha.shows &&
      CHECKBOX_TYPES.includes(type ?? '') &&
      bounds != null &&
      hasArea(bounds)
  )?.bounds

/**
 * Taps Procaptcha's widget after it has refused the user, and requires that
 * the widget took the tap and is done with it. Its refusal stays on screen
 * all along, so that proves nothing. While the widget works, its checkbox
 * gives way to a spinner on both phones, and the checkbox comes back with
 * the next refusal; a tap beside it changes nothing.
 *
 * The spinner lasts a second at most, so a slow phone's read can miss it. The
 * widget is then tapped again, as a user may, up to `MOST_TAPS` times. One
 * spinner seen is proof, and a tap that never lands shows none.
 */
export async function tapRefusedWidget(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const { shows } = WIDGETS.procaptcha
  for (let tap = 1; tap <= MOST_TAPS; ++tap) {
    // This waits for the checkbox first, so an earlier tap's spinner does not
    // count for this one. Every tap follows one of the rig's own, which found
    // the checkbox on this page: the spec's `tapWidget` before the first, and
    // this loop's before the rest. So each waits for a checkbox that a tap
    // took away:
    await tapCenter(device, await waitForCheckbox(ctx, role, true))
    const working = await readUntil(device, REACTION_MS, tree =>
      findInHierarchy(tree, { text: CHALLENGE_TITLE }) != null &&
      findInHierarchy(tree, { text: shows }) != null &&
      tappableCheckbox(tree) == null
        ? true
        : undefined
    )
    if (working === true) {
      ctx.log(`the refused widget took tap ${tap}`)
      await waitForCheckbox(ctx, role, true)
      return
    }
  }
  throw new CheckpointFailure(
    `The refused procaptcha widget took none of ${MOST_TAPS} taps`
  )
}

/**
 * Waits until Procaptcha's checkbox is there to tap, and answers its box.
 * When the wait is up without one, a challenge that has gone is the app's
 * failure, and so is a checkbox that does not come back `afterTap`, once a tap
 * of the rig's own took it away. Before any such tap, a challenge whose web
 * view lists nothing in it is a harness error: the app drew the challenge,
 * and the phone shows the page as one empty view. A page that lists elements
 * but no checkbox to tap is the app's failure, and says what it listed: the
 * page did not draw its checkbox, or Prosopo changed its widget so that
 * `tappableCheckbox` no longer takes it.
 */
async function waitForCheckbox(
  ctx: EdgeE2eContext,
  role?: string,
  afterTap: boolean = false
): Promise<{ bounds: Box }> {
  let last: HierarchyNode = {}
  const bounds = await readUntil(ctx.device(role), ELEMENT_TIMEOUT_MS, tree => {
    last = tree
    return tappableCheckbox(tree)
  })
  if (bounds != null) return { bounds }
  requireChallenge(last)
  if (afterTap) {
    throw new CheckpointFailure(
      'The procaptcha checkbox did not come back after a tap'
    )
  }
  const web = findNode(last, ({ type }) => type === 'WebView')
  if (web?.children == null || web.children.length === 0) {
    throw new HarnessError(
      "The phone listed the open challenge's page as an empty view"
    )
  }
  const texts = hierarchyTexts(web)
  const listed =
    texts.length === 0
      ? 'elements with no text'
      : texts
          .slice(0, LISTED_TEXTS)
          .map(text => JSON.stringify(text))
          .join(', ') + (texts.length > LISTED_TEXTS ? ', …' : '')
  throw new CheckpointFailure(
    `The procaptcha widget shows no checkbox to tap; its page lists ${listed}`
  )
}

/**
 * Waits until Procaptcha's widget has loaded: its checkbox is there to tap.
 * Prosopo draws its label while the widget still loads, with a spinner
 * where the checkbox goes, so `widgetText` alone says nothing of that. A
 * golden of the widget is taken after this.
 */
export async function waitForProcaptcha(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await waitForCheckbox(ctx, role)
}

/** How many of a page's texts a failure quotes. */
const LISTED_TEXTS = 8

/**
 * The boxes a golden of a provider's widget compares, for its
 * `pointRegions`: the widget, less its test notice when no element could
 * mask that.
 */
export async function widgetRegions(
  ctx: EdgeE2eContext,
  provider: CaptchaProvider,
  role?: string
): Promise<Region[]> {
  const widget = WIDGETS[provider]
  const root = await readWidget(ctx, provider, role)
  const include = widgetBox(root, widget, { x: 0, y: 0, ...widget.size })
  return widget.notice == null
    ? [{ include }]
    : [{ include }, { exclude: widgetBox(root, widget, widget.notice) }]
}

/**
 * Taps a held challenge's widget and leaves it on screen, checked. A held
 * Altcha may still be solved early, which closes the challenge; the app then
 * raises no other until it is launched again, so this does that once.
 */
export async function checkWidget(
  ctx: EdgeE2eContext,
  provider: CaptchaProvider,
  role?: string
): Promise<void> {
  if (await staysChecked(ctx, provider, role)) return
  ctx.log(`the held ${provider} challenge was solved early; opening another`)
  await openChallenge(ctx, role)
  if (await staysChecked(ctx, provider, role)) return
  throw new HarnessError(
    `The held ${provider} challenge was solved early twice`
  )
}

/**
 * Runs what a scenario does with a held challenge once `checkWidget` has left
 * its widget checked, then closes the challenge and requires that nothing had
 * answered it since the offset `since` of the login server's log, taken before
 * the challenge opened.
 *
 * The page now waits for its Altcha alone, and a small enough solution can
 * still come early, at any moment until the page is gone. The challenge then
 * closes by itself: whatever `body` looks for next is missing, or the closing
 * tap lands behind it and the app keeps the solved challenge, so that no
 * username raises another. Both are chance and no fault of the app's. So the
 * log is read last, once nothing can answer any more, and `judgeHeld` weighs
 * every failure by it. There is no second try: a checkpoint's id is good for
 * one.
 */
export async function whileHeld(
  ctx: EdgeE2eContext,
  provider: CaptchaProvider,
  since: number,
  role: string | undefined,
  body: () => Promise<void>
): Promise<void> {
  try {
    await body()
    await closeChallenge(ctx, role)
    await requireUnanswered(ctx, since)
  } catch (error: unknown) {
    throw await judgeHeld(ctx, provider, since, error, role)
  }
}

/**
 * Whose fault it is that something failed under a held challenge, by what the
 * login server answered the newest one. A 200 is the early solve, a harness
 * error, and a 503 is one that the provider did not verify for the stack,
 * which blocks. Any other answer, or none, leaves the app's failure as it is.
 * A challenge that went with no answer is the app's failure too, whatever a
 * rig that was reading it by then made of that.
 */
async function judgeHeld(
  ctx: EdgeE2eContext,
  provider: CaptchaProvider,
  since: number,
  error: unknown,
  role?: string
): Promise<unknown> {
  // A blocked run, or a device or server that broke, says nothing of the app:
  if (
    !(error instanceof CheckpointFailure) &&
    !(error instanceof HarnessError) &&
    !isCommandFailure(error)
  ) {
    return error
  }
  const reason = errorMessage(error)
  let challenges: ChallengeLog[]
  try {
    challenges = await challengeLog(ctx, since)
  } catch (unread: unknown) {
    ctx.log(
      `whether the held ${provider} challenge was solved early is not known: the login log could not be read: ${errorMessage(
        unread
      )}`
    )
    return error
  }
  const answers = challenges[challenges.length - 1]?.answers ?? []
  if (answers.includes(200)) {
    return new HarnessError(
      `The held ${provider} challenge was solved early, after its widget was checked: ${reason}`
    )
  }
  if (answers.includes(503)) return unverified(provider)
  if (error instanceof HarnessError) {
    const root = await ctx
      .device(role)
      .hierarchy()
      .catch((unread: unknown) => {
        ctx.log(
          `whether the held ${provider} challenge closed unsolved is not known: the screen could not be read: ${errorMessage(
            unread
          )}`
        )
      })
    if (
      root != null &&
      findInHierarchy(root, { text: CHALLENGE_TITLE }) == null
    ) {
      return new CheckpointFailure(
        `The held ${provider} challenge closed unsolved: ${reason}`
      )
    }
  }
  return error
}

/**
 * Taps the widget; false when the challenge was solved, and has closed. The
 * page can also be solved as this looks: it then no longer says that it is
 * working, and stays up until the login server has had the provider verify
 * its answer. A widget that did not pass the user looks the same but never
 * answers, so the server's log tells the two apart.
 */
async function staysChecked(
  ctx: EdgeE2eContext,
  provider: CaptchaProvider,
  role?: string
): Promise<boolean> {
  const device = ctx.device(role)
  const { to: since } = await ctx.stack.control.serverLog('login', 'end')
  await tapWidget(ctx, provider, role)
  // The page shows its Altcha once the provider has passed the user:
  await device.assertVisible({
    text: ALTCHA_WORKING_SELECTOR,
    timeout: ELEMENT_TIMEOUT_MS,
    optional: true
  })
  const root = await device.hierarchy()
  const isOpen = findInHierarchy(root, { text: CHALLENGE_TITLE }) != null
  if (isOpen && findInHierarchy(root, { text: ALTCHA_WORKING }) != null) {
    return true
  }
  await requireVerified(
    ctx,
    provider,
    since,
    isOpen
      ? 'the widget did not pass the user after a tap'
      : 'the challenge closed after a tap on its widget'
  )
  await challengeGone(ctx, role)
  return false
}

/**
 * Signs up from the username scene, through the widget of the challenge that
 * the typed username raises, to Home.
 */
export async function signUpPastWidget(
  ctx: EdgeE2eContext,
  provider: CaptchaProvider,
  { username, password, pin }: Credentials,
  role?: string
): Promise<void> {
  const { to: since } = await ctx.stack.control.serverLog('login', 'end')
  await typeUsername(ctx, username, role)
  await waitForChallenge(ctx, role)
  await tapWidget(ctx, provider, role)
  await waitForSolved(ctx, provider, since, role)
  await acceptUsername(ctx, username, role)
  await finishSignUp(ctx, { password, pin }, role)
  await landOnHome(ctx, role)
}

/** What the login server's log says of one challenge. */
export interface ChallengeLog {
  /** How many times the server gave its page. */
  loads: number
  /** The status of each request for its page that the server refused, in order. */
  refusals: number[]
  /** The status of each answer to it, in order. */
  answers: number[]
}

/**
 * A request for a challenge's page, or an answer to it, as the login server
 * logs it: `<time> <address> GET /captcha/<id> 200 12ms`. The path is without
 * its query. The pages it moves on to, `/captcha/<id>/success` and
 * `/failure`, are neither.
 *
 * An Android phone can ask for a solved page once more. The page moves on by
 * adding `/success` to its whole address, query and all, so the path stays
 * the challenge's own. The app refuses that move, but the web view makes it
 * when the app takes over 250 ms to say so. The server then answers 403,
 * since the challenge is no longer open.
 */
const CHALLENGE_LINE = /\s(GET|POST) \/captcha\/([0-9A-Za-z]+)\/? (\d{3}) /

/**
 * The challenges with a line in the login server's log from the offset
 * `since` on, one entry each, in the order they came. The page of one that was
 * open by then loaded before it, so its entry has no loads. A log line also
 * holds the phone's address, so none is in what this answers.
 */
export async function challengeLog(
  ctx: EdgeE2eContext,
  since: number
): Promise<ChallengeLog[]> {
  const { text } = await ctx.stack.control.serverLog('login', since)
  const byId = new Map<string, ChallengeLog>()
  for (const line of text.split('\n')) {
    const match = CHALLENGE_LINE.exec(line)
    if (match == null) continue
    const [, method, id, status] = match
    const challenge = byId.get(id) ?? { loads: 0, refusals: [], answers: [] }
    byId.set(id, challenge)
    if (method === 'POST') challenge.answers.push(Number(status))
    else if (status === '200') ++challenge.loads
    else challenge.refusals.push(Number(status))
  }
  return [...byId.values()]
}

/** Names the pages the login server refused, for a failure's reason. */
function describeRefusals(challenges: ChallengeLog[]): string {
  const refusals = challenges.flatMap(({ refusals }) => refusals)
  return refusals.length === 0
    ? ''
    : `; the login server refused a page with ${refusals.join()}`
}

/**
 * Requires that nothing answered the newest challenge since an offset of the
 * login server's log, taken before that challenge opened: from a later one its
 * page counts as never loaded.
 */
export async function requireUnanswered(
  ctx: EdgeE2eContext,
  since: number
): Promise<void> {
  const challenges = await challengeLog(ctx, since)
  ctx.log(`challenges: ${JSON.stringify(challenges)}`)
  const newest = challenges[challenges.length - 1]
  if (newest == null || newest.loads === 0) {
    throw new CheckpointFailure(
      `The app loaded no challenge page${describeRefusals(challenges)}`
    )
  }
  if (newest.answers.length > 0) {
    throw new CheckpointFailure(
      `The login server got an answer to the open challenge: ${newest.answers.join()}`
    )
  }
}

/** A provider that did not answer the stack, which is no fault of the app's. */
const unverified = (type: ChallengeType): BlockedError =>
  new BlockedError(`${type} did not verify for the stack: 503`)

/**
 * Waits for the first answer to a challenge since an offset of the login
 * server's log, and requires that the server took it, which it does only
 * once the challenge's provider has verified it. A provider that did not
 * answer the stack blocks the run. When no answer comes, `why` is the reason
 * given, or how many pages the app loaded, for an offset from before any.
 */
export async function requireVerified(
  ctx: EdgeE2eContext,
  type: ChallengeType,
  since: number,
  why?: string
): Promise<void> {
  let challenges: ChallengeLog[] = []
  const status = await poll(
    `answer to the ${type} challenge`,
    async () => {
      challenges = await challengeLog(ctx, since)
      return challenges.flatMap(({ answers }) => answers)[0]
    },
    {
      why: () => {
        const loads = challenges.reduce((sum, { loads }) => sum + loads, 0)
        return `${
          why ?? `the app loaded ${loads} challenge pages`
        }${describeRefusals(challenges)}`
      }
    }
  )
  if (status === 200) return
  if (status === 503) throw unverified(type)
  throw new CheckpointFailure(
    `The login server answered the ${type} challenge with ${status}`
  )
}

/**
 * Waits until a challenge is solved: the login server has taken its answer,
 * and its modal has closed by itself.
 */
export async function waitForSolved(
  ctx: EdgeE2eContext,
  type: ChallengeType,
  since: number,
  role?: string
): Promise<void> {
  await requireVerified(ctx, type, since)
  await challengeGone(ctx, role)
}
