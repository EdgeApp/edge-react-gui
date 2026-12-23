import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  type HierarchyNode
} from '../core/device'
import { hasArea, type Region } from '../core/imageMask'
import { CheckpointFailure, HarnessError } from '../core/result'
import { readUntil } from './readUntil'
import { noBounds } from './tap'

/** The window an Android phone draws its own navigation bar in. */
export const NAVIGATION_BAR = 'com.android.systemui:id/navigation_bar_frame'

/**
 * The height of the wallet sync line in points, as the app's
 * `AccountSyncBar` styles it.
 */
const SYNC_LINE_HEIGHT = 3

/** The pause between two looks for the header. */
const READ_PAUSE_MS = 500

/** The nodes from the root down to the first one with an id, itself last. */
function pathTo(
  node: HierarchyNode,
  id: string
): [HierarchyNode, ...HierarchyNode[]] | undefined {
  if (node.id === id) return [node]
  for (const child of node.children ?? []) {
    const path = pathTo(child, id)
    if (path != null) return [node, ...path]
  }
}

/**
 * The strip an iPhone draws the wallet sync line in, left out of a golden of
 * the wallet list, for its `pointRegions`. The line moves right as the
 * wallets sync, so the strip is as wide as the screen.
 *
 * An iPhone's hierarchy does not list the line. The app draws it at the top
 * of the scene, which begins where the header ends, so the header's box says
 * where it is: the nearest box around the side menu button that is as wide as
 * the screen. A screen with no such button is not the wallet list, which is
 * the app's failure.
 */
export async function syncLineRegions(
  ctx: EdgeE2eContext,
  role?: string
): Promise<Region[]> {
  // An Android phone's bounds are pixels, so the line's height in points
  // would mask a part of it:
  if (ctx.platform(role) !== 'ios') {
    throw new HarnessError('The sync line is measured on an iPhone only')
  }
  const found = await readUntil(
    ctx.device(role),
    ELEMENT_TIMEOUT_MS,
    tree => pathTo(tree, 'sideMenuButton'),
    READ_PAUSE_MS
  )
  if (found == null) {
    throw new CheckpointFailure('The header has no side menu button')
  }
  const [{ bounds: screen }, ...inside] = found
  const header = inside
    .reverse()
    .find(({ bounds }) => screen != null && bounds?.width === screen.width)
  if (
    screen == null ||
    header?.bounds == null ||
    !hasArea(header.bounds) ||
    header.bounds.height >= screen.height
  ) {
    throw noBounds("the wallet list's header")
  }
  const { x, y, width, height } = header.bounds
  return [{ exclude: { x, y: y + height, width, height: SYNC_LINE_HEIGHT } }]
}

/**
 * Android's own navigation bar, left out of a golden, for its `pointRegions`:
 * a phone may draw the bar's buttons a few pixels away from one run to the
 * next. The box is the bar's window as the phone lists it, so it is right for
 * each phone. App content the phone draws under that window is left out with
 * it, and nothing beside it is.
 *
 * A phone with three buttons lists the window (a Galaxy S23 does). One with a
 * gesture bar does not (a Pixel 6 Pro), and then nothing is left out: the
 * golden compares the whole screen within its usual limit, which can fail a
 * good screen but never hide a change. An iPhone has no such bar.
 */
export async function navigationBarRegions(
  ctx: EdgeE2eContext,
  role?: string
): Promise<Region[]> {
  if (ctx.platform(role) !== 'android') return []
  const bar = findInHierarchy(await ctx.device(role).hierarchy(), {
    id: NAVIGATION_BAR
  })
  if (bar?.bounds == null || !hasArea(bar.bounds)) {
    ctx.log('the phone lists no navigation bar, so the golden masks none')
    return []
  }
  return [{ exclude: bar.bounds }]
}
