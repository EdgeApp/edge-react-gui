import type { EdgeE2eContext } from '../core/context'
import { tapFirm } from './tap'

/**
 * Opens the Assets tab, the wallet list. A signed-in account lands on Home
 * unless its device settings say otherwise, and a fresh install has none.
 */
export async function openAssets(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: 'Assets' })
  await device.waitForAnimationToEnd({})
}

/**
 * Goes back one scene: the system back on Android, the header's back
 * chevron on an iPhone, whose driver has no back.
 */
export async function goBack(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  if (ctx.platform(role) === 'android') await device.back({})
  else await tapFirm(device, { id: 'chevronBack' })
  await device.waitForAnimationToEnd({})
}

/** Scrolls taken past a list's last row, enough to reach its end from just above it. */
export const SCROLLS_TO_END = 2

/**
 * Rests a scrolled list at its very end. Scrolling until a row shows stops
 * at a different offset each run (an iPhone's especially), so a screen
 * compared with its golden first scrolls on, past the end, and settles.
 */
export async function scrollToEnd(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  for (let i = 0; i < SCROLLS_TO_END; ++i) {
    await device.scroll({ direction: 'DOWN' })
  }
  await device.waitForAnimationToEnd({})
}
