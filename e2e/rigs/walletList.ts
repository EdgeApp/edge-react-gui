import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  type ElementSelector,
  findInHierarchy,
  type HierarchyNode
} from '../core/device'
import { HarnessError } from '../core/result'

/** A wallet's row on the wallet list: `walletListRow.<name>.<currency code>`. */
export function walletRow(name: string, currencyCode: string): ElementSelector {
  return { id: `walletListRow.${name}.${currencyCode}` }
}

/**
 * What a row's left swipe reveals: its Send button and the "..." menu beside
 * it. The right swipe's Request side stays at zero width meanwhile.
 */
export function sendActions(
  name: string,
  currencyCode: string
): ElementSelector[] {
  const row = walletRow(name, currencyCode).id
  return [{ id: `${row}.send` }, { id: `${row}.send.menu` }]
}

/**
 * Swipes a wallet row left, short of the distance that would start a send,
 * so the row stays open on its actions; `closeRow` swipes it back.
 */
export async function openRowActions(
  ctx: EdgeE2eContext,
  name: string,
  currencyCode: string,
  role?: string
): Promise<void> {
  await swipeRow(ctx, name, currencyCode, 'LEFT', role)
}

export async function closeRow(
  ctx: EdgeE2eContext,
  name: string,
  currencyCode: string,
  role?: string
): Promise<void> {
  await swipeRow(ctx, name, currencyCode, 'RIGHT', role)
  await ctx.device(role).waitForAnimationToEnd({})
}

async function swipeRow(
  ctx: EdgeE2eContext,
  name: string,
  currencyCode: string,
  direction: 'LEFT' | 'RIGHT',
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const row = walletRow(name, currencyCode)
  await device.assertVisible({ ...row, timeout: ELEMENT_TIMEOUT_MS })
  // Across the row's vertical centre, a fifth of the screen's width: past
  // the gesture's start, short of the release that would fire the action:
  const y = await rowCentreY(ctx, row, role)
  const [from, to] = direction === 'LEFT' ? [60, 40] : [40, 60]
  await device.swipe({
    start: `${from}%, ${y}%`,
    end: `${to}%, ${y}%`,
    duration: 400
  })
}

/**
 * The screen's height: the root's, or where the root has no bounds (an
 * Android hierarchy's), the tallest element's.
 */
function screenHeight(root: HierarchyNode): number | undefined {
  if (root.bounds != null) return root.bounds.height
  let tallest: number | undefined
  const walk = (node: HierarchyNode): void => {
    const height = node.bounds?.height
    if (height != null && (tallest == null || height > tallest)) {
      tallest = height
    }
    for (const child of node.children ?? []) walk(child)
  }
  walk(root)
  return tallest
}

/**
 * The row's vertical centre, as a percentage of the screen's height. A row
 * the hierarchy gives no bounds for is a harness error: a guessed height
 * would swipe whatever row sits there.
 */
async function rowCentreY(
  ctx: EdgeE2eContext,
  row: ElementSelector,
  role?: string
): Promise<number> {
  const device = ctx.device(role)
  const root = await device.hierarchy()
  const bounds = findInHierarchy(root, row)?.bounds
  const height = screenHeight(root)
  if (bounds == null || height == null || height === 0) {
    throw new HarnessError(
      `The hierarchy gives no bounds for ${String(row.id ?? row.text)}`
    )
  }
  return Math.round(((bounds.y + bounds.height / 2) / height) * 100)
}
