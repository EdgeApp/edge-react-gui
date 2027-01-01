import type { EdgeE2eContext, WorldAccount } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  type HierarchyNode,
  hierarchyTexts,
  isCommandFailure
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import { scrollToEnd } from './navigation'
import { pollUntil, type WaitClock } from './pollUntil'
import { READ_PAUSE_MS } from './readHierarchy'
import { readUntil } from './readUntil'
import { tapFirm, tapOneOf } from './tap'

/** The landing screen's sign-in link, as the phone shows it. */
export const SIGN_IN_TEXT = 'Already have an account? Sign in'

/** The password sign-in scene's username field. */
export const USERNAME_INPUT = 'usernameFormField.textInput'

/** The password sign-in scene's password field. */
export const PASSWORD_INPUT = 'passwordFormField.textInput'

/** The password field's clear button. */
export const PASSWORD_CLEAR = 'passwordFormField.clearIcon'

/**
 * From the welcome screen, opens the password sign-in scene. The sign-in
 * link is found by its text first, since edge-login-ui-rn's testID for it
 * does not reach the native view on an iPhone.
 */
export async function openPasswordSignIn(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await tapOneOf(ctx.device(role), [
    { text: SIGN_IN_TEXT },
    { id: 'alreadyHaveAccountButton' }
  ])
}

/** How many of a screen's texts a failure names. */
const TEXTS_NAMED = 5

/** Names the first few texts a screen shows, for a failure's reason. */
function describeScreen(screen: HierarchyNode): string {
  const texts = hierarchyTexts(screen).slice(0, TEXTS_NAMED)
  return texts.length === 0
    ? 'it shows no text'
    : `it shows ${texts.map(text => `"${text}"`).join(', ')}`
}

/**
 * Waits until the app rests on its login screens, the landing or the
 * password sign-in scene, and opens the password sign-in from the landing.
 * Either may come: the app forgets a deleted account only once it is back
 * there, say. The screen is read with `readUntil`. Past `timeoutMs` the
 * app's failure is a checkpoint's, whose reason names the first texts of the
 * last screen read.
 */
export async function reachPasswordSignIn(
  ctx: EdgeE2eContext,
  timeoutMs: number,
  role?: string
): Promise<void> {
  const last: { screen: HierarchyNode } = { screen: {} }
  const reached = await readUntil(
    ctx.device(role),
    timeoutMs,
    (screen): 'landing' | 'password' | undefined => {
      last.screen = screen
      if (findInHierarchy(screen, { id: USERNAME_INPUT }) != null) {
        return 'password'
      }
      if (findInHierarchy(screen, { text: SIGN_IN_TEXT }) != null) {
        return 'landing'
      }
      return undefined
    }
  )
  if (reached == null) {
    throw new CheckpointFailure(
      `The app did not go back to its login screens within ${
        timeoutMs / 1000
      } s; ${describeScreen(last.screen)}`
    )
  }
  if (reached === 'landing') await openPasswordSignIn(ctx, role)
}

/**
 * Types an account's username and password on the password sign-in scene,
 * whose fields are empty, and submits them. Each field is tapped by its
 * input's id only, never its label: on an iPhone a tap on the label does not
 * move focus, so the password would land in the username.
 */
export async function typeSignIn(
  ctx: EdgeE2eContext,
  account: Pick<WorldAccount, 'username' | 'password'>,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: USERNAME_INPUT })
  await device.inputText({ text: account.username })
  await tapFirm(device, { id: PASSWORD_INPUT })
  await device.inputText({ text: account.password })
  await device.pressKey({ key: 'Enter' })
}

/**
 * Reads the password sign-in's username field until it holds exactly this
 * name, capitals and all, or the time is up, and says what is wrong with it
 * then. A selector cannot tell: Mason finds a text whatever its capitals, and
 * as a part of another.
 */
async function usernameProblem(
  device: EdgeDevice,
  username: string
): Promise<string | undefined> {
  let held: string | undefined
  await readUntil(
    device,
    ELEMENT_TIMEOUT_MS,
    tree => {
      const field = findInHierarchy(tree, { id: USERNAME_INPUT })
      held = field == null ? undefined : field.text ?? ''
      return held === username ? true : undefined
    },
    READ_PAUSE_MS
  )
  if (held === username) return
  if (held == null) return 'is not on screen'
  return held === '' ? 'is empty' : `holds "${held}" and not "${username}"`
}

/** Fails unless the username field comes to hold exactly this name. */
export async function expectUsername(
  ctx: EdgeE2eContext,
  username: string,
  role?: string
): Promise<void> {
  const problem = await usernameProblem(ctx.device(role), username)
  if (problem != null) {
    throw new CheckpointFailure(`The username field ${problem}`)
  }
}

/**
 * Empties both fields of the password scene, where either may hold text: a
 * refused login leaves both, and a phone with saved accounts prefills the
 * username. The password has a clear button, harmless when it is
 * empty. The tap on the password also shows that button, which an empty,
 * unfocused field sizes to nothing (edge-login-ui-rn's `FilledTextInput`
 * grows it in with focus), so it comes before the tap on the button. The
 * username's clear button lies under the list's chevron, but the field
 * selects its text as it gains focus, so one Backspace empties it; the tap
 * on the password first makes sure it does gain it. Not `eraseText`, which
 * on Android reports success and erases nothing here.
 */
export async function emptySignIn(device: EdgeDevice): Promise<void> {
  await tapFirm(device, { id: PASSWORD_INPUT })
  await tapFirm(device, { id: PASSWORD_CLEAR })
  await tapFirm(device, { id: USERNAME_INPUT })
  await device.pressKey({ key: 'Backspace' })
}

/** How many times `signInChecked` types a username. */
const SIGN_IN_TRIES = 3

/**
 * `signInAs` (`savedAccounts.ts`) for a phone with a guest account saved. An
 * Android one can lose a letter of the username there
 * (github.com/EdgeApp/edge-login-ui-rn/issues/326), and the login is then
 * refused as for a wrong password. So this types the username again when the
 * field does not hold all of it, and logs that.
 */
export async function signInChecked(
  ctx: EdgeE2eContext,
  account: Pick<WorldAccount, 'username' | 'password'>,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  for (let i = 1; ; ++i) {
    await emptySignIn(device)
    await device.inputText({ text: account.username })
    const problem = await usernameProblem(device, account.username)
    if (problem == null) break
    ctx.log(`username, try ${i} of ${SIGN_IN_TRIES}: the field ${problem}`)
    if (i >= SIGN_IN_TRIES) {
      throw new CheckpointFailure(
        `The username field did not take the name in ${SIGN_IN_TRIES} tries: it ${problem}`
      )
    }
  }
  await tapFirm(device, { id: PASSWORD_INPUT })
  await device.inputText({ text: account.password })
  await device.pressKey({ key: 'Enter' })
}

/** From the welcome screen, signs in with an account's username and password. */
export async function signInWithPassword(
  ctx: EdgeE2eContext,
  account: Pick<WorldAccount, 'username' | 'password'>,
  role?: string
): Promise<void> {
  await openPasswordSignIn(ctx, role)
  await typeSignIn(ctx, account, role)
}

/**
 * The title of the screen a password login stops at when the login server
 * wants more: another device's approval, or a 2FA code. It is in the fixed
 * header, so it shows wherever the screen is scrolled.
 */
export const APPROVE_LOGIN_TEXT = 'Approve Login'

/** The label over the backup-code field, which only a 2FA challenge shows. */
export const ENTER_2FA_TEXT = 'Enter 2FA code'

/**
 * The button just above the Lock ID, at the foot of the screen. Without its
 * "Stuck?", since a phone reads a selector's text as a pattern.
 */
const CONTACT_SUPPORT_TEXT = 'Contact Support'

/** The field a 2FA challenge takes the backup code in. */
const CODE_FIELD_ID = 'otpCodeFormField.textInput'

/** How long a scroll to either end of the Approve Login screen may take. */
export const APPROVE_LOGIN_SCROLL_MS = 60000

/**
 * How long the Approve Login screen has to leave once its login is approved:
 * it asks about its voucher every 5 s, then signs in and loads the account.
 */
export const LOGIN_ACCEPTED_MS = 60000

/**
 * How long the screen has to show a new Lock ID after a rejection: it asks
 * about its voucher every 5 s, then signs in again and is refused again.
 */
export const NEW_LOCK_ID_MS = 30000

/** The pause between two looks at the Lock ID. */
export const LOCK_ID_POLL_MS = 1000

/**
 * The Lock IDs among a screen's texts, each 8 hex digits, also from a label
 * that joins several texts, as an iPhone's can.
 */
function lockIdsIn(texts: string[]): string[] {
  return texts.flatMap(text => {
    const lockId = /Lock ID: ([0-9a-f]{8})(?![0-9a-z])/.exec(text)?.[1]
    return lockId == null ? [] : [lockId]
  })
}

/**
 * On the Approve Login screen, scrolls to its foot and answers the Lock ID
 * there. The screen is left at its foot.
 *
 * Android's three-button navigation bar covers the Lock ID even there
 * (github.com/EdgeApp/edge-react-gui/issues/6391), where an assert may or may
 * not count it as visible. So this scrolls by the button above it and reads
 * the hierarchy, which has the Lock ID covered or not. For the same reason no
 * checkpoint names a Lock ID: `waitForNewLockId` checks its change.
 *
 * The plain scroll comes first because `scrollUntilVisible` starts each drag
 * at one height, which on a Galaxy S23 is the 2FA code field, and a drag from
 * there moves nothing. The plain scroll is longer and starts below the field.
 */
export async function readLockId(
  ctx: EdgeE2eContext,
  role?: string
): Promise<string> {
  const device = ctx.device(role)
  await device.scroll({ direction: 'DOWN' })
  await device.scrollUntilVisible({
    element: { text: CONTACT_SUPPORT_TEXT },
    direction: 'DOWN',
    timeout: APPROVE_LOGIN_SCROLL_MS
  })
  await scrollToEnd(ctx, role)
  const texts = screenTextsButCode(await device.hierarchy())
  const [lockId] = lockIdsIn(texts)
  if (lockId == null)
    throw new CheckpointFailure(
      `${APPROVE_LOGIN_TEXT} shows no Lock ID of 8 hex digits, showing: ${texts.join(
        ' | '
      )}`
    )
  return lockId
}

/**
 * With the Approve Login screen at its foot, waits until the rejected Lock ID
 * has gone and another shows, and answers that one. It must read the new one:
 * the old one is also gone from a phone that has left this screen, which a
 * rejection must not let it do. So when the last look shows no Lock ID, its
 * failure says what the screen shows instead.
 */
export async function waitForNewLockId(
  ctx: EdgeE2eContext,
  rejected: string,
  role?: string,
  clock?: WaitClock
): Promise<string> {
  const device = ctx.device(role)
  return await pollUntil(
    async () => screenTextsButCode(await device.hierarchy()),
    texts => {
      const shown = lockIdsIn(texts)
      return shown.includes(rejected) ? undefined : shown[0]
    },
    {
      timeoutMs: NEW_LOCK_ID_MS,
      intervalMs: LOCK_ID_POLL_MS,
      failure: texts => {
        const shown = lockIdsIn(texts)
        return `${APPROVE_LOGIN_TEXT} shows no new Lock ID within ${
          NEW_LOCK_ID_MS / 1000
        } s of the rejection of ${rejected}: it last showed ${
          shown.length === 0
            ? `none, showing: ${texts.join(' | ')}`
            : shown.join(', ')
        }`
      },
      clock
    }
  )
}

/**
 * On the Approve Login screen of a 2FA challenge, scrolls up to the code
 * field, types the account's backup code into it and submits it. The field
 * shows what was typed, so take no checkpoint until `waitForLoginAccepted`
 * has passed.
 */
export async function enterBackupCode(
  ctx: EdgeE2eContext,
  code: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.scrollUntilVisible({
    element: { text: ENTER_2FA_TEXT },
    direction: 'UP',
    timeout: APPROVE_LOGIN_SCROLL_MS
  })
  await device.waitForAnimationToEnd({})
  await tapFirm(device, { id: CODE_FIELD_ID })
  await device.inputText({ text: code })
  await device.pressKey({ key: 'Enter' })
}

/**
 * What a screen shows, for a failure's message, without the backup code:
 * not the code field's own text, nor that text inside a label that joins
 * several.
 */
function screenTextsButCode(screen: HierarchyNode): string[] {
  const field = findInHierarchy(screen, { id: CODE_FIELD_ID })
  const typed = field == null ? [] : hierarchyTexts(field)
  return hierarchyTexts(screen)
    .map(text => typed.reduce((out, code) => out.split(code).join(''), text))
    .filter(text => text.trim() !== '')
}

/**
 * Waits for the Approve Login screen to leave, once its login was approved
 * or its code submitted. Run it before `dismissModals`, whose first wait is
 * shorter than this screen can take. Its failure says what the screen shows:
 * a refused code, the server's throttle and a login still loading all end
 * here.
 */
export async function waitForLoginAccepted(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  try {
    await device.assertNotVisible({
      text: APPROVE_LOGIN_TEXT,
      timeout: LOGIN_ACCEPTED_MS
    })
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    const shown = await device
      .hierarchy()
      .then(screenTextsButCode)
      .catch(() => undefined)
    throw new CheckpointFailure(
      `the phone is still at ${APPROVE_LOGIN_TEXT} after ${
        LOGIN_ACCEPTED_MS / 1000
      } s${shown == null ? '' : `, showing: ${shown.join(' | ')}`}`
    )
  }
}
