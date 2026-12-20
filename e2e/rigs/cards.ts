import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS, findInHierarchy } from '../core/device'
import { HarnessError } from '../core/result'

/**
 * The drag that dismisses a notification card, as percentages of its own
 * width: well past the quarter at which the card goes.
 */
export const CARD_SWIPE = [85, 15] as const

/**
 * Swipes a notification card away, by its id, and does nothing when the card
 * is not there. The cards lie over the foot of the scene until then.
 */
export async function dismissCard(
  ctx: EdgeE2eContext,
  id: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const card = findInHierarchy(await device.hierarchy(), { id })
  if (card == null) return
  if (card.bounds == null) {
    throw new HarnessError(`The hierarchy gives no bounds for the card ${id}`)
  }
  const { x, y, width, height } = card.bounds
  const [from, to] = CARD_SWIPE
  const middle = Math.round(y + height / 2)
  await device.swipe({
    startX: Math.round(x + (width * from) / 100),
    startY: middle,
    endX: Math.round(x + (width * to) / 100),
    endY: middle,
    duration: 400
  })
  await device.assertNotVisible({ id, timeout: ELEMENT_TIMEOUT_MS })
}
