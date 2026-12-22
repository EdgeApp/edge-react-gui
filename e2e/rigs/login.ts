import type { EdgeE2eContext, WorldAccount } from '../core/context'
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

/** From the welcome screen, signs in with an account's username and password. */
export async function signInWithPassword(
  ctx: EdgeE2eContext,
  account: Pick<WorldAccount, 'username' | 'password'>,
  role?: string
): Promise<void> {
  await openPasswordSignIn(ctx, role)
  await typeSignIn(ctx, account, role)
}
