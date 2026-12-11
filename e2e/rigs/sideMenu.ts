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

/**
 * How long a scroll down Settings may take. An iPhone's deep snapshots make
 * reaching the rows near its foot about 80 s there (measured at the gate),
 * so it gets two minutes.
 */
export const SETTINGS_SCROLL_MS = 120000

/**
 * From the open side menu, opens Settings. With `row`, it then scrolls down
 * to the row with that text, which may be below the fold, and taps it.
 */
export async function openSettings(
  ctx: EdgeE2eContext,
  role?: string,
  row?: string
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
  await tapFirm(device, { text: row })
}
