import type { EdgeE2eContext } from '../core/context'

/** What the welcome screen of a fresh install says. */
export const WELCOME_TEXT = 'Welcome to\nFinancial Freedom'

/**
 * Relaunches the app the runner prepared: cleared, then pointed at the stack.
 * It never clears the app's state itself, which would erase the saved stack.
 */
export async function launchCleared(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const appId = ctx.app(role)
  await device.killApp({ appId })
  await device.launchApp({ appId })
  await device.assertVisible({ text: WELCOME_TEXT, timeout: 30000 })
}
