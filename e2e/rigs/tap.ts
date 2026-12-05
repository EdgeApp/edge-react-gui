import type { EdgeDevice, ElementSelector } from '../core/device'
import {
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  isDeviceFault,
  isStepFailure
} from '../core/device'

/** Fields that say how to wait or what to call an element, not which one it is. */
const NOT_FINDING = ['timeout', 'label']

/**
 * Taps an element, once more if the first tap fails as a step, then, for a
 * bare text or id, at the centre the hierarchy gives for it. Edge's animated
 * scenes can swallow a tap that lands while they move. A device fault is
 * thrown at once: the tap may have landed, and a step is never sent twice.
 */
export async function tapFirm(
  device: EdgeDevice,
  selector: ElementSelector
): Promise<void> {
  const timed = { timeout: ELEMENT_TIMEOUT_MS, ...selector }
  try {
    await device.tapOn(timed)
    return
  } catch (error: unknown) {
    if (!isStepFailure(error)) throw error
  }
  try {
    await device.tapOn(timed)
  } catch (error: unknown) {
    if (!isStepFailure(error)) throw error
    // The hierarchy can only find a bare text or id; a relational selector
    // there could match another element, so it gets no fallback:
    const keys = Object.keys(selector).filter(key => !NOT_FINDING.includes(key))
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
 * Taps the first of several ways to find one element, in the order given,
 * for screens whose ids may not reach the native view (a library's testID
 * on an iPhone, say), or whose text is a label beside the element. Each gets
 * `tapFirm`'s full wait, its retry and its hierarchy fallback before the
 * next is tried.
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
      // Only a step that found nothing moves on; a device fault stops here:
      if (isDeviceFault(error)) throw error
      last = error
    }
  }
  throw last
}
