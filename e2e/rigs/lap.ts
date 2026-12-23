import type { EdgeE2eContext } from '../core/context'

/** Answers a function that logs how long a part of the scenario took, since the last. */
export function makeLap(ctx: EdgeE2eContext): (part: string) => void {
  let lapped = Date.now()
  return part => {
    const now = Date.now()
    ctx.log(`${part}: ${(now - lapped) / 1000} s`)
    lapped = now
  }
}
