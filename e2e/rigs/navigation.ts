import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  hierarchyTexts
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import { readScreen } from './readHierarchy'
import { tapFirm, whole } from './tap'

/** How often a tab is tapped before a scene that never comes is a failure. */
const TAB_TAPS = 3

/**
 * Opens a tab by its whole label, and waits for a text or an id that its scene
 * alone has. The app starts on the tab that was tapped last, and a tap just
 * after a login can be lost, so without such a text the scene that was there
 * already could be taken for the one asked for. A lost tap is logged and made
 * again.
 */
export async function openTabWith(
  ctx: EdgeE2eContext,
  { tab, shows }: { tab: string; shows: string | { id: string } },
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const sought = typeof shows === 'string' ? shows : shows.id
  for (let taps = 1; taps <= TAB_TAPS; ++taps) {
    await tapFirm(device, { text: whole(tab) })
    await device.waitForAnimationToEnd({})
    const opened = await readScreen(
      device,
      tree => {
        const isUp =
          typeof shows === 'string'
            ? hierarchyTexts(tree).some(text => text.includes(shows))
            : findInHierarchy(tree, shows) != null
        return isUp ? true : undefined
      },
      { limitMs: ELEMENT_TIMEOUT_MS }
    )
    if (opened === true) return
    ctx.log(`the tab "${tab}": tap ${taps} brought no "${sought}"`)
  }
  throw new CheckpointFailure(
    `The tab "${tab}" did not open after ${TAB_TAPS} taps: nothing shows "${sought}"`
  )
}

/** Opens the Home tab. Its balance card is on Assets too, but not this link. */
export async function openHome(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await openTabWith(ctx, { tab: 'Home', shows: 'View Assets' }, role)
}

/**
 * Opens the Assets tab, the wallet list, and waits for the add button over its
 * wallets. A lost tap is made again, so this is the one to use after a login.
 */
export async function openWalletList(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await openTabWith(ctx, { tab: 'Assets', shows: { id: 'addButton' } }, role)
}

/**
 * Taps the Assets tab once, and does not check that it opened: `openWalletList`
 * does, and is the one for new specs. A signed-in account lands on Home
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
  if (ctx.platform(role) === 'android') await device.back()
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
