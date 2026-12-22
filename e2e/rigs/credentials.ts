import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS } from '../core/device'
import { tapFirm } from './tap'
import { waitGone } from './waitGone'

/**
 * The fields of edge-login-ui-rn's username and password scenes. It gives
 * them no `testID`, so their inputs are told apart by their order alone.
 */
const UNNAMED_INPUT = 'undefined.textInput'
const UNNAMED_CLEAR = 'undefined.clearIcon'

/** What every scene that sets a PIN says. */
export const PIN_SCENE_TEXT = 'Your PIN is a 4 digit code'

/**
 * Answers the modal that asks for the account's password before Settings'
 * account rows open. Enter submits it, since some Android keyboards cover
 * the modal's button.
 */
export async function confirmPassword(
  ctx: EdgeE2eContext,
  password: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({
    text: 'Confirm Password',
    timeout: ELEMENT_TIMEOUT_MS
  })
  await tapFirm(device, { id: 'textInputModal.textInput' })
  await device.inputText({ text: password })
  await device.pressKey({ key: 'Enter' })
}

/**
 * Types a PIN on a scene that sets one, Change PIN or a new account's Set
 * PIN, and taps `button`. These have no keypad of their own: a hidden input
 * takes focus by itself and reads the phone's keyboard, so the PIN goes in
 * as text, a digit at a time, since the input loses digits typed at once on
 * an iPhone. `typePin` is for the PIN login screen alone.
 */
export async function typeNewPin(
  ctx: EdgeE2eContext,
  pin: string,
  button: 'Done' | 'Next',
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({
    text: PIN_SCENE_TEXT,
    timeout: ELEMENT_TIMEOUT_MS
  })
  await device.waitForAnimationToEnd({})
  for (const digit of pin) await device.inputText({ text: digit })
  // The last digit closes the keyboard, which covers the button until then.
  // An iPhone lists the keyboard's keys:
  await waitGone(ctx, { text: '^1$' }, role)
  await device.waitForAnimationToEnd({})
  await tapFirm(device, { text: `^${button}$` })
}

/**
 * Sets a password on the password scene: fills its two fields, moving from
 * the first to the second with Enter, and submits with Enter.
 */
export async function setPassword(
  ctx: EdgeE2eContext,
  password: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: UNNAMED_INPUT, index: '0' })
  await device.inputText({ text: password })
  await device.pressKey({ key: 'Enter' })
  await device.waitForAnimationToEnd({})
  await device.inputText({ text: password })
  await device.pressKey({ key: 'Enter' })
}

/**
 * Types a username on the username scene, which may hold another: empties
 * the field first. The scene then asks the login server whether the name is
 * free, which this does not wait for: a CAPTCHA may come first.
 */
export async function typeUsername(
  ctx: EdgeE2eContext,
  username: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: UNNAMED_CLEAR })
  await tapFirm(device, { id: UNNAMED_INPUT })
  await device.inputText({ text: username })
}

/**
 * Chooses a username on the username scene: types it, and goes on once the
 * login server says the name is free.
 */
export async function pickUsername(
  ctx: EdgeE2eContext,
  username: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await typeUsername(ctx, username, role)
  await device.assertVisible({
    text: 'Username available',
    timeout: ELEMENT_TIMEOUT_MS
  })
  await tapFirm(device, { text: '^Next$' })
}
