import type { EdgeE2eContext, WorldAccount } from '../core/context'
import { ELEMENT_TIMEOUT_MS } from '../core/device'
import { dismissModals } from './modals'
import { openSideMenu } from './sideMenu'
import { tapFirm } from './tap'

/** How long signing out may take, up to the PIN pad. */
const LOGOUT_WAIT_MS = 30000

/**
 * Signs the phone out from the side menu and in again by password, so that
 * the app reads everything it shows from storage again. It returns with
 * nothing over the app.
 *
 * The app goes from signed in to the PIN pad, whose "Exit PIN" opens the
 * password scene with the saved username filled in, not the welcome screen
 * `signInWithPassword` starts from. So only the password is typed here, into
 * the field tapped by its input's id, as `signInWithPassword` does.
 */
export async function logoutAndBack(
  ctx: EdgeE2eContext,
  account: Pick<WorldAccount, 'password'>,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await openSideMenu(ctx, role)
  await tapFirm(device, { text: 'Logout' })
  await device.assertVisible({ text: 'Exit PIN', timeout: LOGOUT_WAIT_MS })
  await tapFirm(device, { text: 'Exit PIN' })
  const password = { id: 'passwordFormField.textInput' }
  await device.assertVisible({ ...password, timeout: ELEMENT_TIMEOUT_MS })
  await tapFirm(device, password)
  await device.inputText({ text: account.password })
  await device.pressKey({ key: 'Enter' })
  await dismissModals(ctx, role)
}
