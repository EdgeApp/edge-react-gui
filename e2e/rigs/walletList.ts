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
  const [from, to] = direction === 'LEFT' ? [60, 40] : [40, 60]
  await device.swipe({
    startX: at(from),
    startY: y,
    endX: at(to),
    endY: y,
    duration: 400
  })
}
