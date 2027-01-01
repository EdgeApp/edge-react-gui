import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { pollUntil, type WaitClock } from './pollUntil'
import { typeHiddenPin } from './securitySettings'
import { tapFirm, tapOneOf } from './tap'

/**
 * The two questions the rigs pick, both `text:` questions of login-ui's
 * `questionsList` (`constants/recoveryQuestions.js`), whose answer is typed.
 * The list starts with `date::` questions, whose answer is picked from a
 * date modal that takes no typing, so the rigs never pick one.
 */
export const RECOVERY_QUESTIONS = [
  'What was your favorite brand of clothing in high school?',
  'What was your address in college?'
] as const

/** login-ui's answer to a recovery link no account of the username has (`recovery_by_username_error`). */
export const RECOVERY_LINK_REFUSED =
  'Invalid recovery link or username does not exist'

/** login-ui's answer to wrong recovery answers (`recovery_error`). */
export const RECOVERY_WRONG_ANSWERS = 'The answers you provided are incorrect.'

/** The modal a right answer opens (`recovery_successful`). */
export const RECOVERY_SUCCESSFUL =
  'Recovery successful! Please change your password and PIN.'

/** What the recovery link's username modal asks (`recover_by_username`). */
export const RECOVER_BY_USERNAME =
  'Please enter the username of the account you want to recover.'

/**
 * The title of the modal a recovery link raises on a signed-out phone, and
 * of the Settings scene that sets the questions (login-ui's
 * `password_recovery`, the app's `title_password_recovery`).
 */
export const PASSWORD_RECOVERY = 'Password Recovery'

/** Password Recovery's button once questions are set (`recovery_change_button`). */
export const CHANGE_QUESTIONS = 'Change Questions and Answers'

/** The modal before the share sheet (`save_recovery_token`). */
const SAVE_RECOVERY_TOKEN = 'Save Recovery Token'

/** The modal once the share sheet has closed (`recovery_success_title`). */
const RECOVERY_SET_UP = 'Recovery setup complete'

/** The modal once the password has changed (`password_changed`). */
const PASSWORD_CHANGED = 'Password Changed'

/** The change-PIN scene's title (`change_pin`). */
const CHANGE_PIN = 'Change PIN'

/**
 * login-ui's `FilledTextInput` with no `testID` gives its input this id, so
 * both of a password scene's inputs carry it.
 */
const UNNAMED_INPUT_ID = 'undefined.textInput'

/**
 * How long the stack may take to answer what the recovery scenes send: the
 * questions saved, the answers checked, the password changed.
 */
export const RECOVERY_SERVER_MS = 30000

/** How long the system share sheet may take to come up over the app. */
export const SHARE_SHEET_MS = 30000

/** The pause between two looks for the share sheet. */
export const SHARE_POLL_MS = 1000

/**
 * How many times Back is pressed at most while the share sheet stays in
 * front, and how long each press waits for the app before the next: a
 * Back can be lost, or close one layer of the sheet and leave another.
 */
export const SHARE_BACK_PRESSES = 3
export const SHARE_BACK_MS = SHARE_SHEET_MS / SHARE_BACK_PRESSES

/**
 * A question as a phone finds it: without its question mark, which a phone
 * would read as part of a pattern. What is left is a sentence no other
 * question of the list holds, a date question least of all, and an iPhone
 * finds it in the row's label whatever else the label joins to it.
 */
export const questionText = (question: string): string =>
  question.replace(/\?$/, '')

/** Answers the OK of a modal, below its title or message. */
async function answerOk(
  ctx: EdgeE2eContext,
  over: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({ text: over, timeout: RECOVERY_SERVER_MS })
  await tapFirm(device, { text: '^OK$', below: { text: over } })
  await device.waitForAnimationToEnd({})
}

/**
 * Types an answer into the `TextInputModal` a recovery scene's "Answer n"
 * opens, which focuses its own input, and submits it.
 */
async function typeAnswer(
  ctx: EdgeE2eContext,
  n: number,
  answer: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: `Answer ${n}` })
  await device.waitForAnimationToEnd({})
  await device.inputText({ text: answer })
  await device.pressKey({ key: 'Enter' })
  await device.waitForAnimationToEnd({})
}

/**
 * Closes the system share sheet that saving recovery opens. On an iPhone,
 * by the dimmed area above it, whose label is "dismiss popup" (the sheet
 * on the test phones has no close button), else a `Close` button, for an
 * iOS whose sheet has one. On Android, by Back once the sheet is in front
 * of the app and has settled: Back while it still opens is lost, and Back
 * before it comes would leave Password Recovery. The app must then be in
 * front again. A Back can still be lost, or close only one layer (a Play
 * services screen over the sheet), so while another app stays in front
 * after `SHARE_BACK_MS`, the screen settles, the phone is asked again
 * what is in front (a slow sheet can finish closing during the settle),
 * and Back is pressed again only if another app still is, up to
 * `SHARE_BACK_PRESSES` times. Back is never pressed with the app in
 * front, nor when the phone cannot tell what is. The sheet shows the
 * recovery key, so no checkpoint is taken while it is up.
 */
async function closeShareSheet(
  ctx: EdgeE2eContext,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const device = ctx.device(role)
  if (ctx.platform(role) !== 'android') {
    await tapOneOf(device, [{ text: '^dismiss popup$' }, { text: '^Close$' }])
    return
  }
  const app = ctx.app(role)
  const inFront = async (): Promise<string> =>
    (await device.foregroundApp()) ?? 'no app'
  let foreground = await pollUntil(
    inFront,
    foreground =>
      foreground !== app && foreground !== 'no app' ? foreground : undefined,
    {
      timeoutMs: SHARE_SHEET_MS,
      intervalMs: SHARE_POLL_MS,
      failure: foreground =>
        `no share sheet came over the app within ${
          SHARE_SHEET_MS / 1000
        } s of saving recovery: ${foreground} is in front`,
      clock
    }
  )
  const {
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = clock ?? {}
  for (let round = 0; round < SHARE_BACK_PRESSES; ++round) {
    if (foreground !== 'no app') {
      await device.waitForAnimationToEnd({})
      // A sheet still closing at the last look is what the settle waits
      // out, so the app can be in front by now: look again before Back.
      if (round > 0) {
        foreground = await inFront()
        if (foreground === app) return
      }
      if (foreground !== 'no app') await device.back()
    }
    const deadline = now() + SHARE_BACK_MS
    for (;;) {
      foreground = await inFront()
      if (foreground === app) return
      if (now() >= deadline) break
      await sleep(SHARE_POLL_MS)
    }
  }
  throw new CheckpointFailure(
    `the share sheet did not close on Back within ${
      SHARE_SHEET_MS / 1000
    } s: ${foreground} is in front`
  )
}

/**
 * On Password Recovery, sets the two `RECOVERY_QUESTIONS` with `answers`:
 * for each, "Recovery question n", the question in the list by its text
 * without the question mark (`questionText`), then "Answer n" and the
 * answer typed into its modal. Then `Confirm & Share`, `OK` on "Save
 * Recovery Token", the share sheet closed, and `OK` on "Recovery setup
 * complete". Password Recovery then goes back: the rig returns with the
 * phone on Settings.
 */
export async function setRecoveryQuestions(
  ctx: EdgeE2eContext,
  answers: readonly [string, string],
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const device = ctx.device(role)
  for (const [index, question] of RECOVERY_QUESTIONS.entries()) {
    const n = index + 1
    await tapFirm(device, { text: `Recovery question ${n}` })
    await device.waitForAnimationToEnd({})
    const row = { text: questionText(question) }
    await device.scrollUntilVisible({
      element: row,
      direction: 'DOWN',
      timeout: ELEMENT_TIMEOUT_MS
    })
    await tapFirm(device, row)
    await device.waitForAnimationToEnd({})
    await typeAnswer(ctx, n, answers[index], role)
  }
  await tapFirm(device, { text: 'Confirm & Share' })
  await answerOk(ctx, SAVE_RECOVERY_TOKEN, role)
  await closeShareSheet(ctx, role, clock)
  await answerOk(ctx, RECOVERY_SET_UP, role)
}

/**
 * In login-ui's "Password Recovery" username modal, which a recovery link
 * raises on a signed-out phone, types the username into its input (it has
 * focus) and submits it. `refused` asserts `RECOVERY_LINK_REFUSED` right
 * after, while the modal stays up: the message hides itself, so no
 * checkpoint can hold it. The modal must show within `showsWithinMs`: a
 * link opened on a signed-in phone signs it out first, and a caller gives
 * that the logout's own time.
 */
export async function typeRecoveryUsername(
  ctx: EdgeE2eContext,
  username: string,
  outcome: 'accepted' | 'refused',
  role?: string,
  showsWithinMs: number = ELEMENT_TIMEOUT_MS
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({
    text: RECOVER_BY_USERNAME,
    timeout: showsWithinMs
  })
  await device.inputText({ text: username })
  await device.pressKey({ key: 'Enter' })
  if (outcome === 'refused')
    await device.assertVisible({
      text: RECOVERY_LINK_REFUSED,
      timeout: RECOVERY_SERVER_MS
    })
}

/**
 * On login-ui's recovery login scene, types `answers` through "Answer 1"
 * and "Answer 2", then taps `Submit`, and asserts the outcome right after:
 * `RECOVERY_WRONG_ANSWERS` and the scene still up for `refused`,
 * `RECOVERY_SUCCESSFUL` for `accepted`. The tiles show the answers once
 * typed, so no checkpoint is taken until the scene has gone.
 */
export async function answerRecovery(
  ctx: EdgeE2eContext,
  answers: readonly [string, string],
  outcome: 'accepted' | 'refused',
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  for (const [index, answer] of answers.entries()) {
    await typeAnswer(ctx, index + 1, answer, role)
  }
  await tapFirm(device, { text: '^Submit$' })
  if (outcome === 'accepted') {
    await device.assertVisible({
      text: RECOVERY_SUCCESSFUL,
      timeout: RECOVERY_SERVER_MS
    })
    return
  }
  await device.assertVisible({
    text: RECOVERY_WRONG_ANSWERS,
    timeout: RECOVERY_SERVER_MS
  })
  for (const question of RECOVERY_QUESTIONS) {
    await device.assertVisible({
      text: questionText(question),
      timeout: ELEMENT_TIMEOUT_MS
    })
  }
  await device.assertVisible({ text: '^Submit$', timeout: ELEMENT_TIMEOUT_MS })
  // The message's dropdown covers the head of the scene until it hides:
  await device.assertNotVisible({
    text: RECOVERY_WRONG_ANSWERS,
    timeout: RECOVERY_SERVER_MS
  })
}

/**
 * After a recovery login, sets the new password and PIN. `OK` on "Recovery
 * successful!", then, on login-ui's password scene, the first input by its
 * id (neither has a `testID` of its own, and a tap on a placeholder does not
 * focus a field on an iPhone): the password, Enter, which moves to the
 * second input, the password again, and Enter, which submits as the scene's
 * `Done` does. `OK` on "Password Changed", then the PIN on the change-PIN
 * scene, and `Done`. The phone then signs in.
 */
export async function resecure(
  ctx: EdgeE2eContext,
  password: string,
  pin: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await answerOk(ctx, RECOVERY_SUCCESSFUL, role)
  await tapFirm(device, { id: UNNAMED_INPUT_ID, index: '0' })
  await device.inputText({ text: password })
  await device.pressKey({ key: 'Enter' })
  await device.inputText({ text: password })
  await device.pressKey({ key: 'Enter' })
  await answerOk(ctx, PASSWORD_CHANGED, role)
  await device.assertVisible({ text: CHANGE_PIN, timeout: ELEMENT_TIMEOUT_MS })
  await typeHiddenPin(ctx, pin, 'Done', role)
}
