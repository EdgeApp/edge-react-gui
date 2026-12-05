import type { EdgeDevice, ElementSelector } from '../core/device'
import { findInHierarchy } from '../core/device'

/**
 * Taps an element, once more if the first tap fails, then, for a bare text
 * or id, at the centre the hierarchy gives for it. Edge's animated scenes can swallow a tap that
 * lands while they move.
 */
export async function tapFirm(
  device: EdgeDevice,
  selector: ElementSelector
): Promise<void> {
  try {
    await device.tapOn(selector)
    return
  } catch {}
  try {
    await device.tapOn(selector)
  } catch (error: unknown) {
    // The hierarchy can only find a bare text or id; a relational selector
    // there could match another element, so it gets no fallback:
    const keys = Object.keys(selector)
    const plain = keys.length === 1 && (keys[0] === 'text' || keys[0] === 'id')
    if (!plain) throw error
    const node = findInHierarchy(await device.hierarchy(), selector)
    if (node?.bounds == null) throw error
    const { x, y, width, height } = node.bounds
    await device.tapOn({
      point: `${Math.round(x + width / 2)}, ${Math.round(y + height / 2)}`
    })
  }
}
