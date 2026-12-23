import type { EdgeE2eContext } from '../core/context'
import { findInHierarchy } from '../core/device'
import { noBounds, notInHierarchy, tapCenter } from './tap'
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
 * Closes a challenge without solving it. The modal's X has no label or id,
 * so this taps the gap above the modal, which dismisses it too: halfway from
 * the top of the screen to the title.
 */
export async function closeChallenge(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const title = findInHierarchy(await device.hierarchy(), {
    text: CHALLENGE_TITLE
  })
  if (title == null) throw notInHierarchy('challenge title')
  if (title.bounds == null) throw noBounds('the challenge title')
  const { x, y, width } = title.bounds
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
