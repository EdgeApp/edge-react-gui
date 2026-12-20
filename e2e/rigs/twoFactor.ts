import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS, hierarchyTexts } from '../core/device'
import { CheckpointFailure, HarnessError } from '../core/result'
import { tapFirm, tapOneOf } from './tap'

/** The account rows of Settings, before and after they are unlocked. */
const UNLOCK_TEXT = 'Tap to Unlock Account Settings'
const UNLOCKED_TEXT = 'Tap to Lock Account Settings'

/** The 2FA scene's title while 2FA is on. */
export const TWO_FACTOR_ON_TEXT = '2FA is enabled'
/** The 2FA scene's row that shows the key, and the same row while it shows. */
export const SHOW_KEY_TEXT = 'Show 2FA code'
export const HIDE_KEY_TEXT = 'Hide 2FA code'

/** A 2FA key as the scene writes it: ten random bytes in base32. */
const KEY_PATTERN = /^[A-Z2-7]{16}$/

/** The alert a login from a new device raises over the owner's scene. */
export const ALERT_TEXT = 'A new device would like to log in to your account.'
export const DENY_TEXT = '^Deny$'

/** What the login library's two scenes after a denial say. */
const NEW_PASSWORD_TEXT = 'Your password is used to encrypt your account'
const NEW_PIN_TEXT = 'Your PIN is a 4 digit code'

/**
 * On the settings scene, unlocks the account's rows with its password. The
 * field is tapped by its input's id, as on the sign-in scene.
 */
export async function unlockSettings(
  ctx: EdgeE2eContext,
  password: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: UNLOCK_TEXT })
  await tapFirm(device, { id: 'textInputModal.textInput' })
  await device.inputText({ text: password })
  await device.pressKey({ key: 'Enter' })
  await device.assertVisible({
    text: UNLOCKED_TEXT,
    timeout: ELEMENT_TIMEOUT_MS
  })
  await device.waitForAnimationToEnd({})
}

/** Puts the key away, and proves it gone by the row that shows it being back. */
async function hideKey(ctx: EdgeE2eContext, role?: string): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: HIDE_KEY_TEXT })
  await device.assertVisible({
    text: SHOW_KEY_TEXT,
    timeout: ELEMENT_TIMEOUT_MS
  })
}

/**
 * On the 2FA scene with 2FA on, shows the account's key, reads it from the
 * screen and hides it again. The key is a run secret: it is in the answer
 * alone, never in an error, a log line or a selector, and it is not on
 * screen when this returns or throws. When it cannot be hidden the app is
 * ended, since a later screenshot would hold it. It is never tapped, which
 * would copy it to the phone's clipboard.
 */
export async function readTwoFactorKey(
  ctx: EdgeE2eContext,
  role?: string
): Promise<string> {
  const device = ctx.device(role)
  let keys: string[] = []
  let failure: { error: unknown } | undefined
  try {
    await tapFirm(device, { text: SHOW_KEY_TEXT })
    await device.assertVisible({
      text: HIDE_KEY_TEXT,
      timeout: ELEMENT_TIMEOUT_MS
    })
    const texts = hierarchyTexts(await device.hierarchy())
    // The row that holds the key carries its text too, on both platforms:
    keys = [...new Set(texts.filter(text => KEY_PATTERN.test(text)))]
  } catch (error: unknown) {
    failure = { error }
  }
  try {
    await hideKey(ctx, role)
  } catch (error: unknown) {
    failure ??= { error }
    await device.killApp({ appId: ctx.app(role) })
  }
  if (failure != null) throw failure.error

  const [key] = keys
  if (key == null) {
    throw new CheckpointFailure('The 2FA scene showed no 2FA key')
  }
  if (keys.length > 1) {
    throw new HarnessError(
      `${keys.length} different texts on the 2FA scene look like a 2FA key, so which one is the key is unknown`
    )
  }
  return key
}

/**
 * Denies the one login the security alert asks about. The login library then
 * offers a new password and a new PIN, and this skips both, back to the
 * scene the alert came over.
 */
export async function denySecurityAlert(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapOneOf(device, [
    { text: DENY_TEXT },
    { id: 'securityAlertDenyButton' }
  ])
  // Both scenes have the same button, so each is waited for by its own text:
  for (const text of [NEW_PASSWORD_TEXT, NEW_PIN_TEXT]) {
    await device.assertVisible({ text, timeout: ELEMENT_TIMEOUT_MS })
    await tapOneOf(device, [{ text: '^SKIP$' }, { id: 'headerRightButton' }])
  }
  await device.assertNotVisible({
    text: NEW_PIN_TEXT,
    timeout: ELEMENT_TIMEOUT_MS
  })
  await device.waitForAnimationToEnd({})
}
