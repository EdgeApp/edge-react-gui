import { asMaybe, asNumber, asObject } from 'cleaners'

import type { EdgeE2eContext } from '../core/context'
import type { CaptchaMode, ControlClient } from '../core/control'
import { ELEMENT_TIMEOUT_MS, findInHierarchy } from '../core/device'
import { BlockedError, CheckpointFailure, HarnessError } from '../core/result'
import { poll } from '../core/serverChecks'
import { cleanUp } from './cleanUp'
import { CHALLENGE_TITLE } from './credentials'
import { noBounds, notInHierarchy, tapCenter } from './tap'
import { waitGone } from './waitGone'

/**
 * A challenge's title as a step finds it: a phone may read the whole title as a
 * regular expression, whose `?` would then stand for no character.
 */
const TITLE_TEXT = 'Are you a human'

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
    text: TITLE_TEXT,
    timeout: ELEMENT_TIMEOUT_MS
  })
}

/**
 * Closes a challenge without solving it. The modal's X has no label or id,
 * so this taps the gap above the modal, which dismisses it too: halfway from
 * the top of the screen to the title.
 */
export async function closeChallenge(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const title = findInHierarchy(await device.hierarchy(), {
    text: CHALLENGE_TITLE
  })
  if (title == null) throw notInHierarchy('challenge title')
  if (title.bounds == null) throw noBounds('the challenge title')
  const { x, y, width } = title.bounds
  await tapCenter(device, { bounds: { x, y: 0, width, height: y } })
  await challengeGone(ctx, role)
}

async function challengeGone(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await waitGone(ctx, { text: TITLE_TEXT }, role)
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
 * The challenges the login server's log holds from the offset `since` on,
 * each a new one, in the order they came. A log line also holds the phone's
 * address, so none is in what this answers.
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
 * Waits for the first answer to a challenge since an offset of the login
 * server's log, and requires that the server took it, which it does only
 * once the challenge's provider has verified it. A provider that did not
 * answer the stack blocks the run.
 */
export async function requireVerified(
  ctx: EdgeE2eContext,
  type: ChallengeType,
  since: number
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
        return `the app loaded ${loads} challenge pages${describeRefusals(
          challenges
        )}`
      }
    }
  )
  if (status === 200) return
  if (status === 503) {
    throw new BlockedError(`${type} did not verify for the stack: 503`)
  }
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
