import type { EdgeE2eContext } from '../core/context'
import { tapFirm } from './tap'

/**
 * Opens Help from the scene that is open and scrolls to the end of the modal,
 * its footer: the version, the build and, when the app runs on a saved stack,
 * "Test stack: <name>" as its last line. It scrolls until `line` shows, then
 * once more, so a footer line below `line` is on screen too.
 */
export async function openHelp(
  ctx: EdgeE2eContext,
  line: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: 'Help' })
  await device.scrollUntilVisible({
    element: { text: line },
    direction: 'DOWN',
    timeout: 30000
  })
  await device.scroll({ direction: 'DOWN' })
}
