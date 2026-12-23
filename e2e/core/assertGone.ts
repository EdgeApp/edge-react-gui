import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  type ElementSelector,
  isCommandFailure
} from './device'

/**
 * How long the second question may take: a new look at the screen. It is the
 * one step's wait under ELEMENT_TIMEOUT_MS. The question comes only after a
 * whole wait, and when it runs out too, as an iPhone's slow snapshot could
 * make it, the first error stands.
 */
export const ASK_AGAIN_MS = 3000

/** What a log says when only the second question found the element gone. */
export const ASKED_AGAIN =
  'an element had gone, though the wait for it ran out: asked again'

/**
 * Waits for an element to leave the screen. One `assertNotVisible` on an
 * Android phone can go on seeing an element that left as the step began,
 * until its time is up, while a new one sees the screen as it is. So a wait
 * that runs out is asked once more, briefly, and fails with its own error
 * when the element is still there. Answers whether it had to ask again.
 */
export async function assertGone(
  device: EdgeDevice,
  selector: ElementSelector
): Promise<boolean> {
  try {
    await device.assertNotVisible({ timeout: ELEMENT_TIMEOUT_MS, ...selector })
    return false
  } catch (stayed: unknown) {
    if (!isCommandFailure(stayed)) throw stayed
    try {
      await device.assertNotVisible({ ...selector, timeout: ASK_AGAIN_MS })
    } catch (error: unknown) {
      throw isCommandFailure(error) ? stayed : error
    }
    return true
  }
}
