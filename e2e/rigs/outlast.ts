import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS, type ElementSelector } from '../core/device'

/**
 * Keeps the app open on a screen for a time. It looks at the screen again and
 * again, so it also fails when `shown` goes away.
 */
export async function outlast(
  ctx: EdgeE2eContext,
  shown: ElementSelector,
  ms: number,
  role?: string,
  now: () => number = Date.now
): Promise<void> {
  const deadline = now() + ms
  do {
    await ctx
      .device(role)
      .assertVisible({ timeout: ELEMENT_TIMEOUT_MS, ...shown })
  } while (now() < deadline)
}
