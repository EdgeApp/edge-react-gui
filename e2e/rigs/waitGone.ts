import { ASKED_AGAIN, assertGone } from '../core/assertGone'
import type { EdgeE2eContext } from '../core/context'
import type { ElementSelector } from '../core/device'

/** Waits for an element to leave a role's screen, and logs a stale answer. */
export async function waitGone(
  ctx: EdgeE2eContext,
  selector: ElementSelector,
  role?: string
): Promise<void> {
  if (await assertGone(ctx.device(role), selector)) ctx.log(ASKED_AGAIN)
}
