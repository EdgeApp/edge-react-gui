import { componentLinkOf, componentTitleOf } from '../core/componentLink'
import type { EdgeE2eContext } from '../core/context'
import { findInHierarchy, type HierarchyNode } from '../core/device'
import { pointedAt } from '../core/invariants'
import { CheckpointFailure, HarnessError } from '../core/result'
import { poll, type PollOptions } from '../core/serverChecks'

/** How long a component launch may take to show the fixture. */
export const COMPONENT_LAUNCH_MS = 30000

type Sleep = PollOptions['sleep']

/**
 * Closes the app the runner prepared and launches it with one component on
 * screen: a fixture of `src/testing/fixtures`, by its name. The launch must
 * reach the stack itself, so its requests are read from an offset taken once
 * the app is closed: one from an earlier launch does not count.
 */
export async function launchComponent(
  ctx: EdgeE2eContext,
  name: string,
  role?: string,
  sleep?: Sleep
): Promise<void> {
  const device = ctx.device(role)
  const { control, hosts } = ctx.stack
  await device.killApp({ appId: ctx.app(role) })
  const offset = (await control.serverLog('caddy', 'end')).to
  await device.openLink({ link: componentLinkOf(name) })
  // Android asks which app to use when another one takes edge:// links too:
  await device.tapOn({
    text: 'Just once',
    optional: true,
    platform: 'android',
    timeout: 5000
  })
  await device.assertVisible({
    text: componentTitleOf(name),
    timeout: COMPONENT_LAUNCH_MS
  })
  // Reads two seconds apart, for 30 seconds:
  await poll(
    'request to the stack from the component launch',
    async () => {
      const { text } = await control.serverLog('caddy', offset)
      return pointedAt(text, [hosts.login, hosts.info, hosts.sync])
        ? true
        : undefined
    },
    { tries: 16, sleep }
  )
}

/** The most drags made down or up a component screen for one thing. */
export const SECTION_DRAGS = 20

/** Shares of the screen's width: the left gutter, clear of every field. */
const GUTTER = 0.025

/** One drag, in shares of the screen's size. `x` is the gutter by default. */
export interface ScreenDrag {
  x?: number
  from: number
  to: number
  /** Nothing of the fixture is in view, so the drag before may have left it. */
  isLost: boolean
}

interface DragOptions {
  /** The next drag for what is on screen, or undefined once it is right. */
  next: (
    screen: HierarchyNode,
    size: { width: number; height: number }
  ) => ScreenDrag | undefined
  /** What the failure says never showed. */
  missing: () => string
  /** Waits for a drag to come to rest. */
  rest: () => Promise<unknown>
  role?: string
}

/**
 * Drags a component screen until `next` has no more drags, and gives the
 * screen it was content with. Fails after `SECTION_DRAGS`, or once a drag has
 * left the app.
 */
export async function dragScreen(
  ctx: EdgeE2eContext,
  opts: DragOptions
): Promise<HierarchyNode> {
  const { missing, next, rest, role } = opts
  const device = ctx.device(role)
  const size = await device.screenSize()
  if (size == null) throw new HarnessError('The device gave no screen size')
  const { width, height } = size
  for (let drags = 0; ; ++drags) {
    const screen = await device.hierarchy()
    const drag = next(screen, size)
    if (drag == null) return screen
    if (drag.isLost) {
      const front = await device.foregroundApp()
      if (front != null && front !== ctx.app(role)) {
        throw new CheckpointFailure(
          `The app was left while dragging the component screen: ${front} is in front`
        )
      }
    }
    if (drags === SECTION_DRAGS) break
    const x = Math.round(width * (drag.x ?? GUTTER))
    await device.swipe({
      startX: x,
      startY: Math.round(height * drag.from),
      endX: x,
      endY: Math.round(height * drag.to),
      duration: 1000
    })
    await rest()
  }
  throw new CheckpointFailure(`The component screen never showed ${missing()}`)
}

/**
 * Shares of the screen's height. A title counts as shown only above
 * `HOME_BAR`, since bounds are cut off at the screen's edge and a title that
 * is mostly below it looks whole. Drags start between `DRAG_TOP` and
 * `DRAG_BOTTOM`: Android takes one from the bottom edge as its home gesture,
 * and one from near `DRAG_END` would move nothing.
 */
const HOME_BAR = 0.95
const DRAG_BOTTOM = 0.85
const DRAG_TOP = 0.2
const DRAG_END = 0.15

/**
 * Drags down a fixture until each section title has been whole on screen,
 * for a list that `scrollUntilVisible` stops moving, as it does the text
 * fields' on Android. A drag starts on the lowest title in reach, or in the
 * left gutter without one, so never on a field.
 */
export async function showEverySection(
  ctx: EdgeE2eContext,
  titles: string[],
  role?: string
): Promise<void> {
  const seen = new Set<string>()
  await dragScreen(ctx, {
    role,
    missing: () => titles.filter(text => !seen.has(text)).join(', '),
    rest: async () => await ctx.device(role).waitForAnimationToEnd({}),
    next(screen, { width, height }) {
      const drag: ScreenDrag = { from: 0.8, to: DRAG_END, isLost: true }
      let lowest = 0
      for (const text of titles) {
        const bounds = findInHierarchy(screen, { text })?.bounds
        if (bounds == null) continue
        drag.isLost = false
        if (bounds.y <= 0 || bounds.y + bounds.height > height * HOME_BAR) {
          continue
        }
        seen.add(text)
        const y = (bounds.y + bounds.height / 2) / height
        if (y < DRAG_TOP || y > DRAG_BOTTOM || y <= lowest) continue
        lowest = drag.from = y
        drag.x = (bounds.x + bounds.width / 2) / width
      }
      return seen.size === titles.length ? undefined : drag
    }
  })
}

/**
 * Waits until a section of the `text-inputs` fixture shows `text` both in its
 * field and as the text the app holds.
 */
export async function waitForFieldText(
  ctx: EdgeE2eContext,
  section: string,
  text: string,
  role?: string,
  sleep?: Sleep
): Promise<void> {
  const device = ctx.device(role)
  let seen = ''
  await poll(
    `${section} with the text ${JSON.stringify(text)}`,
    async () => {
      const screen = await device.hierarchy()
      const textOf = (id: string): string | undefined =>
        findInHierarchy(screen, { id })?.text
      const field = textOf(`${section}.textInput`)
      const held = textOf(`${section}.held`)
      seen = `the field shows ${JSON.stringify(
        field
      )} and the app holds ${JSON.stringify(held)}`
      return field === text && held === `[${text}]` ? true : undefined
    },
    { tries: 8, why: () => seen, sleep }
  )
}
