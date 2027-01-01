import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS, findInHierarchy } from '../core/device'
import { noBounds, notInHierarchy, tapCenter, tapFirm } from './tap'

/** The back button of edge-login-ui-rn's `ThemedScene`. */
const BACK_ID = 'headerLeftButton'

/** The app's own button at the other end of the same row. */
const HELP_TEXT = 'Help'

/**
 * On a scene of the login library, goes back one step with the scene's own
 * button. Android's back is no use here: the library listens to it only in
 * its modals.
 *
 * The button is an icon with no label. On a phone that hides its id, the tap
 * is worked out from the title, which starts at the same left edge one row
 * further down. The password login has no `title`; there it is worked out
 * from Help, which lies as far from the right edge as the button from the
 * left.
 */
export async function backInLogin(
  ctx: EdgeE2eContext,
  title?: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const anchor = title ?? HELP_TEXT
  await device.assertVisible({
    text: `^${anchor}$`,
    timeout: ELEMENT_TIMEOUT_MS
  })
  await device.waitForAnimationToEnd({})
  const tree = await device.hierarchy()
  if (findInHierarchy(tree, { id: BACK_ID }) != null) {
    await tapFirm(device, { id: BACK_ID })
  } else {
    const node = findInHierarchy(tree, { text: anchor })
    if (node == null) throw notInHierarchy(`"${anchor}"`)
    if (node.bounds == null) throw noBounds(`"${anchor}"`)
    const { x, y, width, height } = node.bounds
    if (title != null) {
      await tapCenter(device, {
        bounds: { x, y: y - height, width: height, height }
      })
    } else {
      const screen = tree.bounds ?? (await device.screenSize())
      if (screen == null) throw noBounds('the screen')
      const margin = screen.width - x - width
      await tapCenter(device, {
        bounds: { x: margin, y, width: height, height }
      })
    }
  }
  await device.waitForAnimationToEnd({})
}
