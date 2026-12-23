import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  type ElementSelector,
  isCommandFailure
} from '../core/device'

/** How long the second question may take: a new look at the screen. */
export const ASK_AGAIN_MS = 3000

/**
 * Waits for an element to leave the screen. One `assertNotVisible` on an
 * Android phone can go on seeing an element that left as the step began,
 * until its time is up, while a new one sees the screen as it is. So a wait
 * that runs out is asked once more, briefly, and fails with its own error
 * when the element is still there.
 */
export async function waitGone(
  ctx: EdgeE2eContext,
  selector: ElementSelector,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  try {
    await device.assertNotVisible({ ...selector, timeout: ELEMENT_TIMEOUT_MS })
    return
  } catch (stayed: unknown) {
    if (!isCommandFailure(stayed)) throw stayed
    try {
      await device.assertNotVisible({ ...selector, timeout: ASK_AGAIN_MS })
    } catch (error: unknown) {
      throw isCommandFailure(error) ? stayed : error
    }
  }
  ctx.log('an element had gone, though the wait for it ran out: asked again')
}
