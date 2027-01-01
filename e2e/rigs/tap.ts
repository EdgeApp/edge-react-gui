import type { EdgeDevice, ElementSelector, HierarchyNode } from '../core/device'
import {
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  isCommandFailure
} from '../core/device'
import { CheckpointFailure, HarnessError } from '../core/result'

/** Fields that say how to wait or what to call an element, not which one it is. */
const NOT_FINDING = ['timeout', 'label']

/**
 * What makes Mason take a value for a pattern. A dot alone does not: Mason
 * takes it for plain text unless `*`, `+` or `?` follows it.
 */
export const PATTERN_CHARS = /[\\^$*+?()[\]{}|]/
const ESCAPED_CHARS = new RegExp(`${PATTERN_CHARS.source}|\\.`, 'g')

/** A text as a pattern that finds it as it is. */
export const escapePattern = (text: string): string =>
  text.replace(ESCAPED_CHARS, '\\$&')

/** A label as a pattern for the whole of it, which only a phone takes for one. */
export const whole = (label: string): string => `^${escapePattern(label)}$`

/** The label that `whole` made a text of, if it did. */
function labelOf(text: string = ''): string | undefined {
  const label = text.slice(1, -1).replace(/\\(.)/g, '$1')
  return label !== '' && whole(label) === text ? label : undefined
}

/** Thrown where a tap would have to guess where an element it found lies. */
export const noBounds = (what: string): HarnessError =>
  new HarnessError(`The hierarchy gives no bounds for ${what}`)

/** Thrown where a tap is worked out from an element the hierarchy lacks. */
export const notInHierarchy = (what: string): HarnessError =>
  new HarnessError(`The hierarchy has no ${what}`)

/**
 * Taps an element, once more if the first tap fails as a step, then, for a
 * bare text or id, at the centre the hierarchy gives for it. A whole-label
 * text, `^3$`, is looked up there as its inner text. Edge's animated
 * scenes can swallow a tap that lands while they move. Only a step failure
 * (Mason's COMMAND_FAILED) is tapped again; any other error is thrown at
 * once, since that tap may have landed and is never sent again.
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
    if (!isCommandFailure(error)) throw error
  }
  try {
    await device.tapOn(timed)
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    // The hierarchy can only find a bare text or id; a relational selector
    // there could match another element, so it gets no fallback:
    const keys = Object.keys(selector).filter(key => !NOT_FINDING.includes(key))
    const plain = keys.length === 1 && (keys[0] === 'text' || keys[0] === 'id')
    if (!plain) throw error
    // It compares a text as it is, so `^Next$` is looked for as `Next`:
    const label = labelOf(selector.text)
    const node = findInHierarchy(
      await device.hierarchy(),
      label == null ? selector : { text: label }
    )
    if (node?.bounds == null) throw error
    await tapCenter(device, { bounds: node.bounds })
  }
}

/**
 * `tapFirm` on a screen that no failure may quote. Mason's own words for a tap
 * that failed list the labels it saw, and the runner saves them as the run's
 * reason, so this names only what was to be tapped.
 */
export async function tapUnquoted(
  device: EdgeDevice,
  selector: ElementSelector,
  what: string
): Promise<void> {
  try {
    await tapFirm(device, selector)
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    throw new CheckpointFailure(`No tap reached ${what}`)
  }
}

/** Taps the middle of an element, by the bounds the hierarchy gave for it. */
export async function tapCenter(
  device: EdgeDevice,
  { bounds }: { bounds: NonNullable<HierarchyNode['bounds']> }
): Promise<void> {
  const { x, y, width, height } = bounds
  await device.tapOn({
    point: `${Math.round(x + width / 2)}, ${Math.round(y + height / 2)}`
  })
}

/**
 * Taps the first of several ways to find one element, in the order given,
 * for screens whose ids may not reach the native view (a library's testID
 * on an iPhone, say). Each gets `tapFirm`'s full wait, its retry and its
 * hierarchy fallback before the next is tried, and only a step failure
 * moves on to the next.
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
      // Only a step failure moves on. Any other error is thrown at once: its
      // tap may have landed, and another tap would be a second step:
      if (!isCommandFailure(error)) throw error
      last = error
    }
  }
  throw last
}
