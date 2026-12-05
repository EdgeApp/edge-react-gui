import type { EdgeE2eContext } from '../core/context'
import { type ElementSelector, findInHierarchy } from '../core/device'
import { ELEMENT_TIMEOUT_MS } from './tap'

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
  const row = `walletListRow.${name}.${currencyCode}`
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
  // From the row's middle, a fifth of the screen: past the gesture's start,
  // short of the release that would fire the action:
  const y = await rowCentreY(ctx, row, role)
  const [from, to] = direction === 'LEFT' ? [60, 40] : [40, 60]
  await device.swipe({
    start: `${from}%, ${y}%`,
    end: `${to}%, ${y}%`,
    duration: 400
  })
}

/** The row's vertical centre, as a percentage of the screen's height. */
async function rowCentreY(
  ctx: EdgeE2eContext,
  row: ElementSelector,
  role?: string
): Promise<number> {
  const device = ctx.device(role)
  const root = await device.hierarchy()
  const node = findInHierarchy(root, row)
  const height = root.bounds?.height
  if (node?.bounds == null || height == null || height === 0) return 50
  const centre = node.bounds.y + node.bounds.height / 2
  return Math.round((centre / height) * 100)
}
