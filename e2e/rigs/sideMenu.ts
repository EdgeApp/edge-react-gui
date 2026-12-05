import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS } from '../core/device'
import { tapFirm } from './tap'

/** Opens the side menu from a scene with the menu button in its header. */
export async function openSideMenu(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: 'sideMenuButton' })
  await device.assertVisible({ text: 'Settings', timeout: ELEMENT_TIMEOUT_MS })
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
