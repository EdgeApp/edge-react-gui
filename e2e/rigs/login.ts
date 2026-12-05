import type { EdgeE2eContext, WorldAccount } from '../core/context'
import { ELEMENT_TIMEOUT_MS, tapOneOf } from './tap'

/** The landing screen's sign-in link, as the phone shows it. */
export const SIGN_IN_TEXT = 'Already have an account? Sign in'

/**
 * From the welcome screen, signs in with an account's username and password.
 * edge-login-ui-rn's testIDs do not always reach the native view, so each
 * element is found by its visible text first and its id second.
 */
export async function signInWithPassword(
  ctx: EdgeE2eContext,
  account: Pick<WorldAccount, 'username' | 'password'>,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapOneOf(device, [
    { text: SIGN_IN_TEXT },
    { id: 'alreadyHaveAccountButton', timeout: ELEMENT_TIMEOUT_MS }
  ])
  await tapOneOf(device, [
    { text: 'Username' },
    { id: 'usernameFormField', timeout: ELEMENT_TIMEOUT_MS }
  ])
  await device.inputText({ text: account.username })
  await tapOneOf(device, [
    { text: 'Password' },
    { id: 'passwordFormField', timeout: ELEMENT_TIMEOUT_MS }
  ])
  await device.inputText({ text: account.password })
  await device.pressKey({ key: 'Enter' })
}
