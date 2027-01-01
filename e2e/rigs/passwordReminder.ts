import type { Credentials, EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS, findInHierarchy } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { focusUnnamed, refillUnnamed } from './credentials'
import { dismissSurvey } from './modals'
import { readUntil } from './readUntil'
import { typePin } from './savedAccounts'
import { logOutToPin } from './securitySettings'
import { tapFirm, whole } from './tap'
import { waitGone } from './waitGone'

/** The card that asks for the password. */
export const REMINDER_CARD = 'notifPassword'
export const REMINDER_CARD_TEXT = 'Security Check: Tap to verify password'
/** The modal it opens, and what that says of a wrong password. */
export const REMINDER_TITLE = 'Verify your password'
export const REMINDER_REFUSED = 'Invalid Password'
const FORGOT_TEXT = whole('I Forgot. Change Password')

/** How long after a login the card may take to show, and between looks. */
const CARD_WAIT_MS = ELEMENT_TIMEOUT_MS
const CARD_PAUSE_MS = 1000

/** How long the PIN login may take, up to the tabs. */
const PIN_LOGIN_MS = 60000

/** Logs out, and in again by PIN. */
export async function pinLoginAgain(
  ctx: EdgeE2eContext,
  { username, pin }: Pick<Credentials, 'username' | 'pin'>,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await logOutToPin(ctx, username, role)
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
    CARD_PAUSE_MS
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

/**
 * Types a password into the open reminder, over any text there, and submits it
 * with Enter, which also puts the keyboard away: on some Android phones that
 * covers the modal's buttons.
 */
export async function answerReminder(
  ctx: EdgeE2eContext,
  password: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  // The app gives the modal's field no `testID`:
  await focusUnnamed(device)
  await refillUnnamed(device, password)
  await device.pressKey({ key: 'Enter' })
  await device.waitForAnimationToEnd({})
}

/**
 * From the open reminder, goes to change a forgotten password. The modal's
 * field has the same id as the password scene's, so it has to be gone before
 * anything is typed there.
 */
export async function forgotPassword(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: FORGOT_TEXT })
  await waitGone(ctx, { text: REMINDER_TITLE }, role)
  await device.waitForAnimationToEnd({})
}
