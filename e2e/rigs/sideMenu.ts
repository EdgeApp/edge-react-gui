import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS } from '../core/device'
import { scrollToEnd } from './navigation'
import { answerForget, type ForgetAnswer } from './savedAccounts'
import { tapFirm } from './tap'

/**
 * Opens the side menu from a scene with the menu button in its header, and
 * proves it open by its "Close drawer", which only an open drawer shows. Not
 * by "Settings": an iPhone keeps the drawer's items in the hierarchy while
 * it is closed.
 */
export async function openSideMenu(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: 'sideMenuButton' })
  await device.assertVisible({
    text: 'Close drawer',
    timeout: ELEMENT_TIMEOUT_MS
  })
}

/**
 * How long a scroll down Settings may take. An iPhone's deep snapshots make
 * reaching the rows near its foot about 80 s there (measured at the gate),
 * so it gets two minutes.
 */
export const SETTINGS_SCROLL_MS = 120000

export interface SettingsRowOptions {
  /** The row is at the foot of Settings, still on screen at the list's end. */
  atFoot?: boolean
}

/**
 * From the open side menu, opens Settings. With `row`, it then scrolls down
 * to the row with that text, which may be below the fold, and taps it.
 *
 * A row at the foot needs `atFoot`, which rests the list at its end before
 * the tap. Mason stops scrolling once the row is inside the screen, whose
 * bottom Android's three-button bar covers, so a row just scrolled into view
 * can lie under the bar, and a tap there presses Home. The list's end is
 * padded clear of the bar. A row further up goes without, since the end of
 * the list would scroll it off the screen.
 */
export async function openSettings(
  ctx: EdgeE2eContext,
  role?: string,
  row?: string,
  { atFoot = false }: SettingsRowOptions = {}
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: 'Settings' })
  await device.waitForAnimationToEnd({})
  if (row == null) return
  await device.scrollUntilVisible({
    element: { text: row },
    direction: 'DOWN',
    timeout: SETTINGS_SCROLL_MS
  })
  if (atFoot) await scrollToEnd(ctx, role)
  await tapFirm(device, { text: row })
}

/**
 * From a scene with the menu button, logs out through the side menu. It lets
 * the scene settle first, since an iPhone can lose a tap on the menu button
 * while a login is still opening its first scene.
 */
export async function logout(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.waitForAnimationToEnd({})
  await openSideMenu(ctx, role)
  await tapFirm(device, { text: 'Logout' })
}

/**
 * Opens the side menu and, in it, the list of the other saved accounts,
 * the most recent login first. It lets the scene settle first, as `logout`
 * does.
 */
export async function openAccountList(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.waitForAnimationToEnd({})
  await openSideMenu(ctx, role)
  await tapFirm(device, { id: 'downArrow' })
  await device.waitForAnimationToEnd({})
}

/**
 * In the side menu's open account list, asks to forget `username` and
 * answers `cancel` or `forget`. Every account's button has the same id, so
 * the rig takes the first, the most recent other login's, and fails before
 * any answer when the question names another account.
 */
export async function forgetFromMenu(
  ctx: EdgeE2eContext,
  username: string,
  answer: ForgetAnswer,
  role?: string
): Promise<void> {
  await tapFirm(ctx.device(role), { id: 'sideMenuClose', index: '0' })
  await answerForget(ctx, username, answer, role)
}
