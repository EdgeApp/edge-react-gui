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

/** How many launches `launchOffStack` tries, and the pause between them. */
export const OFF_STACK_TRIES = 3
export const OFF_STACK_RETRY_MS = 5000

/**
 * Clears the app's data, saved stack included, and launches it on no stack,
 * up to the welcome screen. Only a scenario that checks the app off a stack
 * calls it, as its last step: every scenario before it in the run needs the
 * stack the runner saved. clearState on a physical iPhone is an uninstall
 * and a reinstall that can still be in progress when the call returns, so a
 * launch that fails, or shows no welcome screen, is tried again after a
 * pause, as the runner does with its stack link.
 */
export async function launchOffStack(
  ctx: EdgeE2eContext,
  role?: string,
  sleep: (ms: number) => Promise<void> = async ms => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }
): Promise<void> {
  const device = ctx.device(role)
  const appId = ctx.app(role)
  await device.clearState({ appId })
  for (let tries = 1; ; ++tries) {
    try {
      await device.launchApp({ appId })
      await device.assertVisible({ text: WELCOME_TEXT, timeout: 30000 })
      return
    } catch (error: unknown) {
      if (tries >= OFF_STACK_TRIES) throw error
      // The launch, or the welcome screen after it; the step's error says
      // which:
      const why = error instanceof Error ? error.message : String(error)
      ctx.log(
        `launch after clearState: try ${tries} of ${OFF_STACK_TRIES} failed (${why}); launching again in ${
          OFF_STACK_RETRY_MS / 1000
        } s`
      )
      await sleep(OFF_STACK_RETRY_MS)
    }
  }
}
