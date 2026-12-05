import type { EdgeE2eContext, WorldAccount } from '../core/context'
import { tapOneOf } from './tap'

/** The landing screen's sign-in link, as the phone shows it. */
export const SIGN_IN_TEXT = 'Already have an account? Sign in'

/**
 * From the welcome screen, signs in with an account's username and password.
 * Each field is tapped by its input's id, its label only as a fallback: on
 * an iPhone a tap on the label does not move focus, so the password would
 * land in the username. The sign-in link is found by its text first, since
 * edge-login-ui-rn's testID for it does not reach the native view.
 */
export async function signInWithPassword(
  ctx: EdgeE2eContext,
  account: Pick<WorldAccount, 'username' | 'password'>,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapOneOf(device, [
    { text: SIGN_IN_TEXT },
    { id: 'alreadyHaveAccountButton' }
  ])
  await tapOneOf(device, [
    { id: 'usernameFormField.textInput' },
    { text: 'Username' }
  ])
  await device.inputText({ text: account.username })
  await tapOneOf(device, [
    { id: 'passwordFormField.textInput' },
    { text: 'Password' }
  ])
  await device.inputText({ text: account.password })
  await device.pressKey({ key: 'Enter' })
}
