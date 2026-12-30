import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS, type ElementSelector } from '../core/device'
import type { WaitClock } from './pollUntil'

/** The pause between two looks: each is a command on a hub others share. */
const LOOK_MS = 1000

/**
 * Keeps the app open on a screen for a time. It looks at the screen again and
 * again, so it also fails when `shown` goes away.
 */
export async function outlast(
  ctx: EdgeE2eContext,
  shown: ElementSelector,
  ms: number,
  role?: string,
  clock: WaitClock = {}
): Promise<void> {
  const {
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = clock
  const deadline = now() + ms
  for (;;) {
    await ctx
      .device(role)
      .assertVisible({ timeout: ELEMENT_TIMEOUT_MS, ...shown })
    if (now() >= deadline) return
    await sleep(LOOK_MS)
  }
}
