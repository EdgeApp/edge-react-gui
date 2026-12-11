import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS } from '../core/device'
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

/** From the open side menu, opens Settings. */
export async function openSettings(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: 'Settings' })
  await device.waitForAnimationToEnd({})
}
