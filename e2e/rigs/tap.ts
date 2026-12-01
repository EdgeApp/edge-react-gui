import type { EdgeDevice, Selector } from '../core/device'
import { findInHierarchy } from '../core/device'

/**
 * Taps an element, once more if the first tap fails, then at the centre the
 * hierarchy gives for it. Edge's animated scenes can swallow a tap that
 * lands while they move.
 */
export async function tapFirm(
  device: EdgeDevice,
  selector: Selector
): Promise<void> {
  try {
    await device.tapOn(selector)
    return
  } catch {}
  try {
    await device.tapOn(selector)
  } catch (error: unknown) {
    const node = findInHierarchy(await device.hierarchy(), selector)
    if (node?.bounds == null) throw error
    const { x, y, width, height } = node.bounds
    await device.tapOn({
      point: `${Math.round(x + width / 2)}, ${Math.round(y + height / 2)}`
    })
  }
}
