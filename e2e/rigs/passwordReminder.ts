import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS, findInHierarchy } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { dismissSurvey } from './modals'
import { readUntil } from './readUntil'
import { typePin } from './savedAccounts'
import { logout } from './sideMenu'
import { tapFirm } from './tap'

/** The card that asks for the password. */
export const REMINDER_CARD = 'notifPassword'
export const REMINDER_CARD_TEXT = 'Security Check: Tap to verify password'
/** The modal it opens, and what that says of a wrong password. */
export const REMINDER_TITLE = 'Verify your password'
export const REMINDER_REFUSED = 'Invalid Password'
const CHECK_TEXT = '^Check Password$'
const FORGOT_TEXT = '^I Forgot. Change Password$'

/**
 * The modal's field. The app gives it no `testID`, so its input has the id
 * that `FilledTextInput` makes of none.
 */
const REMINDER_INPUT = 'undefined.textInput'
const REMINDER_CLEAR = 'undefined.clearIcon'

/** How long after a login the card may take to show, and between looks. */
const CARD_WAIT_MS = ELEMENT_TIMEOUT_MS
const CARD_PAUSE_MS = 1000

/** How long the PIN login may take, up to the tabs. */
const PIN_LOGIN_MS = 60000

/** Logs out from a scene with the menu button, and in again by PIN. */
export async function pinLoginAgain(
  ctx: EdgeE2eContext,
  pin: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await logout(ctx, role)
  await device.assertVisible({ text: 'Exit PIN', timeout: PIN_LOGIN_MS })
  await typePin(ctx, pin, role)
  await device.assertVisible({ text: '^Assets$', timeout: PIN_LOGIN_MS })
  await dismissSurvey(ctx, role)
  await device.waitForAnimationToEnd({})
}

/**
 * Watches for the card for as long as it may take to come, and fails when it
 * does. The app writes the account's settings first and draws the card then,
 * so one look right after a login would miss a card that is on its way. The
 * card stays until it is answered, so a slow read misses none.
 */
export async function expectNoReminder(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const came = await readUntil(
    ctx.device(role),
    CARD_WAIT_MS,
    tree =>
      findInHierarchy(tree, { id: REMINDER_CARD }) == null ? undefined : true,
    CARD_PAUSE_MS,
    { leastReads: 2 }
  )
  if (came != null) {
    throw new CheckpointFailure(
      'The app asks for the password when no reminder is due'
    )
  }
}

/** Opens the reminder by its card. */
export async function openReminder(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: REMINDER_CARD })
  await device.assertVisible({
    text: REMINDER_TITLE,
    timeout: ELEMENT_TIMEOUT_MS
  })
  await device.waitForAnimationToEnd({})
}

/** Types a password into the open reminder, over any text there, and checks it. */
export async function answerReminder(
  ctx: EdgeE2eContext,
  password: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: REMINDER_INPUT })
  await tapFirm(device, { id: REMINDER_CLEAR })
  // On an iPhone the clear button can take the focus away:
  await tapFirm(device, { id: REMINDER_INPUT })
  await device.inputText({ text: password })
  await tapFirm(device, { text: CHECK_TEXT })
}

/** From the open reminder, goes to change a forgotten password. */
export async function forgotPassword(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await tapFirm(ctx.device(role), { text: FORGOT_TEXT })
}
