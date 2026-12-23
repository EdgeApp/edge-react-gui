import type { EdgeE2eContext } from '../core/context'
import { findInHierarchy, type HierarchyNode } from '../core/device'
import { hasArea } from '../core/imageMask'
import { CheckpointFailure } from '../core/result'
import { noBounds, tapCenter } from './tap'
import { waitGone } from './waitGone'

/**
 * The title of the modal that holds a challenge over the username scene, as
 * the hierarchy has it: `findInHierarchy` compares whole texts.
 */
export const CHALLENGE_TITLE = 'Are you a human?'

/**
 * The same title for a step's selector. A phone may read a whole title as a
 * regular expression, whose `?` would then stand for no character.
 */
export const CHALLENGE_TITLE_SELECTOR = CHALLENGE_TITLE.replace('?', '')

/**
 * The challenge's title in a hierarchy read while a challenge must be open.
 * Both phones list the title whatever the challenge's page shows, so a screen
 * without it is the app's failure: it crashed, or dropped the challenge. A
 * held challenge may also have been solved early, which is not: `whileHeld`
 * tells the two apart by the login server's log.
 */
export function requireChallenge(root: HierarchyNode): HierarchyNode {
  const title = findInHierarchy(root, { text: CHALLENGE_TITLE })
  if (title == null) {
    throw new CheckpointFailure('The challenge is not on screen')
  }
  return title
}

/**
 * Closes a challenge without solving it. The modal's X has no label or id,
 * so this taps the gap above the modal, which dismisses it too: halfway from
 * the top of the screen to the title.
 */
export async function closeChallenge(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const { bounds } = requireChallenge(await device.hierarchy())
  if (bounds == null || !hasArea(bounds)) throw noBounds('the challenge title')
  const { x, y, width } = bounds
  await tapCenter(device, { bounds: { x, y: 0, width, height: y } })
  await challengeGone(ctx, role)
}

/** Waits for a challenge to leave the screen, closed or solved. */
export async function challengeGone(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await waitGone(ctx, { text: CHALLENGE_TITLE_SELECTOR }, role)
}
