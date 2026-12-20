import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  type ElementSelector,
  findInHierarchy
} from '../core/device'
import { HarnessError } from '../core/result'
import { tapFirm, tapOneOf } from './tap'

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
 * Renames a wallet from the wallet list: its row's "..." menu, Wallet
 * Settings, the name cleared and typed anew, and Done, which closes the sheet
 * once the wallet has the new name. Enter puts the keyboard away first, since
 * a Samsung's covers Done; it only leaves the field. Done is tapped by its id
 * only, since an iPhone's keyboard has a Done key of its own.
 */
export async function renameWallet(
  ctx: EdgeE2eContext,
  wallet: { from: string; to: string; currencyCode: string },
  role?: string
): Promise<void> {
  const { from, to, currencyCode } = wallet
  const device = ctx.device(role)
  await openRowActions(ctx, from, currencyCode, role)
  const [, menu] = sendActions(from, currencyCode)
  await tapFirm(device, menu)
  await tapOneOf(device, [
    { text: 'Wallet Settings' },
    { id: 'walletListMenu.walletSettings' }
  ])
  await tapFirm(device, { id: 'walletSettingsNameInput.clearIcon' })
  await tapFirm(device, { id: 'walletSettingsNameInput.textInput' })
  await device.inputText({ text: to })
  await device.pressKey({ key: 'Enter' })
  await tapFirm(device, { id: 'walletSettingsDoneButton' })
  await device.waitForAnimationToEnd({})
}

/**
 * The drags that open and close a row, as percentages of its own width,
 * measured at the gate (3 of 3 each, on the iPhone 13 Pro and the Pixel 8).
 * A row opens past about 80 pt, so the iPhone's window is narrow: 80→40% of
 * a 372 pt row (148 pt) opens it without firing Send, and 85→35% (186 pt)
 * fires Send. Do not lengthen these "for safety".
 */
export const ROW_SWIPE_OPEN = [80, 40] as const
export const ROW_SWIPE_CLOSE = [40, 80] as const

/**
 * Swipes across the row's vertical centre, in the hierarchy's units (points
 * on iOS), by ROW_SWIPE_OPEN for the left swipe and ROW_SWIPE_CLOSE for the
 * right. A row the hierarchy gives no bounds for is a harness error, since a
 * guessed position would swipe whatever row sits there.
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
  const [from, to] = direction === 'LEFT' ? ROW_SWIPE_OPEN : ROW_SWIPE_CLOSE
  await device.swipe({
    startX: at(from),
    startY: y,
    endX: at(to),
    endY: y,
    duration: 400
  })
}
