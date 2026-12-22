import { type EdgeDevice, findInHierarchy } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { noBounds, notInHierarchy } from './tap'

/**
 * How many scrolls down Home may take to bring a tile or Markets' "See All"
 * clear of the tab bar.
 */
export const MAX_SCROLLS = 8

/**
 * How far above the top of the Home tab's label the tab bar begins, in label
 * heights. The label is the tab's only accessible node; the tab's touchable
 * reaches 0.75 rem of padding and a 1.25 rem icon above the 1.1 rem label
 * (`MenuTabs.tsx`), about two label heights, and one more is kept as margin.
 */
export const TAB_BAR_ABOVE_LABEL = 3

/**
 * Scrolls Home down until `text` lies clear of the tab bar, which covers the
 * foot of the list: a tap on what it covers presses a tab. The bar's top is
 * worked out from the Home tab's label. A hierarchy without that label, or
 * that gives `text` no bounds, is a harness error.
 */
export async function scrollClearOfTabs(
  device: EdgeDevice,
  text: string
): Promise<void> {
  let seen = false
  for (let i = 0; i <= MAX_SCROLLS; ++i) {
    if (i > 0) {
      await device.scroll({ direction: 'DOWN' })
      await device.waitForAnimationToEnd({})
    }
    const screen = await device.hierarchy()
    const tab = findInHierarchy(screen, { text: 'Home' })?.bounds
    if (tab == null) throw notInHierarchy('Home tab label with bounds')
    const node = findInHierarchy(screen, { text })
    if (node == null) continue
    const { bounds } = node
    if (bounds == null) throw noBounds(`Home's "${text}"`)
    seen = true
    const barTop = tab.y - TAB_BAR_ABOVE_LABEL * tab.height
    if (bounds.y + bounds.height < barTop) return
  }
  throw new CheckpointFailure(
    seen
      ? `Home's "${text}" stays under the tab bar after ${MAX_SCROLLS} scrolls`
      : `Home shows no "${text}" after ${MAX_SCROLLS} scrolls`
  )
}
