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
