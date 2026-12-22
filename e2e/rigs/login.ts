import type { EdgeE2eContext, WorldAccount } from '../core/context'
import {
  findInHierarchy,
  type HierarchyNode,
  hierarchyTexts
} from '../core/device'
import { CheckpointFailure } from '../core/result'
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

/** From the welcome screen, signs in with an account's username and password. */
export async function signInWithPassword(
  ctx: EdgeE2eContext,
  account: Pick<WorldAccount, 'username' | 'password'>,
  role?: string
): Promise<void> {
  await openPasswordSignIn(ctx, role)
  await typeSignIn(ctx, account, role)
}
