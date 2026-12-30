import { edgeAppName } from '../core/appName'
import type { EdgeE2eContext } from '../core/context'
import type { HierarchyNode } from '../core/device'
import { hierarchyTexts } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { pollUntil, type WaitClock } from './pollUntil'
import { holdCenter, noBounds, tapCenter } from './tap'

/**
 * A shared phone's own home screen. These rigs act only on points inside
 * bounds they have just read, and look for no element with a step: Mason keeps
 * a picture of a step that fails, and nothing here may move or remove an app.
 */

/** The app's shortcuts, in the menu a long press on its icon opens. */
export const SAVE_2FA_SHORTCUT = '⚠️ Save 2FA First!'
const CONTACT_SUPPORT_SHORTCUT = 'Contact Support'

/** How many screens of icons are looked at, the home screen among them. */
const SCREENS = 6

/** How long the icon is held, and how long its menu may take to show. */
const HOLD_MS = 1500
const MENU_MS = 8000

/** How long the phone's browser may take to show the page. */
const PAGE_MS = 45000

const LOOK_MS = 1000

type Bounds = NonNullable<HierarchyNode['bounds']>

const nodesOf = (node: HierarchyNode): HierarchyNode[] => [
  node,
  ...(node.children ?? []).flatMap(nodesOf)
]

/** The bounds of the element with this whole label, wholly on the screen. */
function boundsOf(
  tree: HierarchyNode,
  screen: { width: number; height: number },
  isIt: (label: string) => boolean
): Bounds | undefined {
  return nodesOf(tree).find(({ text, bounds }) => {
    if (text == null || !isIt(text) || bounds == null) return false
    const { x, y, width, height } = bounds
    return (
      width > 0 &&
      height > 0 &&
      x >= 0 &&
      y >= 0 &&
      x + width <= screen.width &&
      y + height <= screen.height
    )
  })?.bounds
}

/**
 * The shortcut's own row in the open menu. An iPhone joins its title and its
 * subtitle, "title, subtitle". Android lists "Add <title> to home screen"
 * beside it, which would pin a shortcut to the phone, so only the whole title
 * will do.
 */
const isShortcut =
  (title: string, isIphone: boolean) =>
  (label: string): boolean =>
    isIphone ? label.startsWith(`${title}, `) : label === title

/** Goes to the home screen, and on until the app's icon shows. */
async function findIcon(ctx: EdgeE2eContext, role?: string): Promise<Bounds> {
  const device = ctx.device(role)
  const name = edgeAppName(ctx.app(role))
  const isIphone = ctx.platform(role) === 'ios'
  await device.pressKey({ key: 'Home' })
  await device.waitForAnimationToEnd({})
  const screen = await device.screenSize()
  if (screen == null) throw noBounds("the phone's screen")
  for (let seen = 1; ; ++seen) {
    const icon = boundsOf(
      await device.hierarchy(),
      screen,
      text => text === name
    )
    if (icon != null) return icon
    if (seen >= SCREENS)
      throw new CheckpointFailure(
        `The phone's home screen shows no ${name} icon on ${SCREENS} screens`
      )
    await device.swipe(
      isIphone
        ? { start: '85%, 45%', end: '15%, 45%' }
        : // The first one opens Android's app drawer, the others scroll it:
          { start: '50%, 80%', end: '50%, 30%' }
    )
    await device.waitForAnimationToEnd({})
  }
}

/**
 * Holds the app's icon until its menu opens, and taps the shortcut with this
 * title. With no such row it presses Home, and fails.
 */
export async function openShortcut(
  ctx: EdgeE2eContext,
  title: string,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const device = ctx.device(role)
  const isIphone = ctx.platform(role) === 'ios'
  const icon = await findIcon(ctx, role)
  const screen = await device.screenSize()
  if (screen == null) throw noBounds("the phone's screen")
  await holdCenter(device, { bounds: icon }, HOLD_MS)
  try {
    const row = await pollUntil(
      async () => await device.hierarchy(),
      tree => {
        const isOpen = hierarchyTexts(tree).some(text =>
          text.startsWith(CONTACT_SUPPORT_SHORTCUT)
        )
        return isOpen
          ? boundsOf(tree, screen, isShortcut(title, isIphone))
          : undefined
      },
      {
        timeoutMs: MENU_MS,
        intervalMs: LOOK_MS,
        failure: () => `The app's icon offers no "${title}" shortcut`,
        clock
      }
    )
    await tapCenter(device, { bounds: row })
  } catch (error: unknown) {
    await device.pressKey({ key: 'Home' })
    throw error
  }
}

/** What the article says, in its title. */
const ARTICLE = /Uninstall Edge Without Your Login/i

/** Waits until the phone's browser shows the article on uninstalling Edge. */
export async function waitForUninstallArticle(
  ctx: EdgeE2eContext,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const device = ctx.device(role)
  await pollUntil(
    async () => hierarchyTexts(await device.hierarchy()),
    texts => (texts.some(text => ARTICLE.test(text)) ? true : undefined),
    {
      timeoutMs: PAGE_MS,
      intervalMs: LOOK_MS,
      failure: () =>
        `The phone's browser did not show the article on uninstalling Edge within ${
          PAGE_MS / 1000
        } s`,
      clock
    }
  )
}
