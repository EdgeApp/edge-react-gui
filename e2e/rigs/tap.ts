import type { EdgeDevice, ElementSelector } from '../core/device'
import { findInHierarchy } from '../core/device'

/**
 * How long a rig waits for an element unless it says otherwise. An iPhone's
 * deep hierarchy snapshot takes seconds, so nothing waits less than this.
 */
export const ELEMENT_TIMEOUT_MS = 15000

/**
 * Taps an element, once more if the first tap fails, then, for a bare text
 * or id, at the centre the hierarchy gives for it. Edge's animated scenes can swallow a tap that
 * lands while they move.
 */
export async function tapFirm(
  device: EdgeDevice,
  selector: ElementSelector
): Promise<void> {
  const timed = { timeout: ELEMENT_TIMEOUT_MS, ...selector }
  try {
    await device.tapOn(timed)
    return
  } catch {}
  try {
    await device.tapOn(timed)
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

/**
 * Taps the first of several ways to find one element, for screens whose
 * ids may not reach the native view (a library's testID on an iPhone, say):
 * visible text first, an id only as a fallback with a short wait.
 */
export async function tapOneOf(
  device: EdgeDevice,
  selectors: ElementSelector[]
): Promise<void> {
  let last: unknown
  for (const selector of selectors) {
    try {
      await tapFirm(device, selector)
      return
    } catch (error: unknown) {
      const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown }
      // Only a step that found nothing moves on; a device fault stops here:
      if (name === 'DeviceError' && code !== 'COMMAND_FAILED') throw error
      last = error
    }
  }
  throw last
}
