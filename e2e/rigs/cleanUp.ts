import type { EdgeE2eContext } from '../core/context'

/**
 * Runs a scenario's cleanup steps in order, each one whether or not an
 * earlier one failed, and logs each failure. After a body that threw, the
 * body's error says what the run found, so it is the one that ends the
 * run; after a body that passed, the first failure is thrown.
 */
export async function cleanUp(
  ctx: EdgeE2eContext,
  bodyPassed: boolean,
  steps: Array<() => Promise<void>>
): Promise<void> {
  let failure: { error: unknown } | undefined
  for (const step of steps) {
    try {
      await step()
    } catch (error: unknown) {
      ctx.log(
        `cleanup failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
      failure ??= { error }
    }
  }
  if (bodyPassed && failure != null) throw failure.error
}
