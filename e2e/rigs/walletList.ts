import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  type ElementSelector,
  findInHierarchy
} from '../core/device'
import { HarnessError } from '../core/result'

/** A wallet's row id on the wallet list: `walletListRow.<name>.<currency code>`. */
export function walletRowId(name: string, currencyCode: string): string {
  return `walletListRow.${name}.${currencyCode}`
}

/** A wallet's row on the wallet list, by its id. */
export function walletRow(name: string, currencyCode: string): ElementSelector {
  return { id: walletRowId(name, currencyCode) }
}

/**
 * What a row's left swipe reveals: its Send button and the "..." menu beside
 * it. The right swipe's Request side stays at zero width meanwhile.
 */
export function sendActions(
  name: string,
  currencyCode: string
): ElementSelector[] {
  const row = walletRowId(name, currencyCode)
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

/**
 * Swipes across the row's vertical centre, at its own pixels: from 60% to
 * 40% of its width (from its left edge) for the left swipe, and back for the
 * right, past the gesture's start and short of the release that would fire
 * the action. A row the hierarchy gives no bounds for is a harness error,
 * since a guessed position would swipe whatever row sits there.
 */
/**
 * The drags that open and close a row, as percentages of its own width,
 * measured at the gate (3 of 3 each, on the iPhone 13 Pro and the Pixel 8).
 * The row opens past about 80 pt and fires Send past about 120 pt, so the
 * iPhone's window is narrow: 80→40% of a 372 pt row (148 pt) opens it, and
 * 85→35% (186 pt) already fires Send. Do not lengthen these "for safety".
 */
export const ROW_SWIPE_OPEN = [80, 40] as const
export const ROW_SWIPE_CLOSE = [40, 80] as const

async function swipeRow(
  ctx: EdgeE2eContext,
  name: string,
  currencyCode: string,
  direction: 'LEFT' | 'RIGHT',
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const id = walletRowId(name, currencyCode)
  await device.assertVisible({ id, timeout: ELEMENT_TIMEOUT_MS })
  const bounds = findInHierarchy(await device.hierarchy(), { id })?.bounds
  if (bounds == null) {
    throw new HarnessError(`The hierarchy gives no bounds for the row ${id}`)
  }
  const y = Math.round(bounds.y + bounds.height / 2)
  const at = (percent: number): number =>
    Math.round(bounds.x + (bounds.width * percent) / 100)
  const [from, to] = direction === 'LEFT' ? ROW_SWIPE_OPEN : ROW_SWIPE_CLOSE
  await device.swipe({
    startX: at(from),
    startY: y,
    endX: at(to),
    endY: y,
    duration: 400
  })
}
