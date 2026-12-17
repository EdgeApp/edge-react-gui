/**
 * The names of the end-to-end test stack pool. A module with no imports at
 * all, so the e2e runner can check a stack name without its type-check
 * reaching the app's code through `stackServers.ts`.
 */

/** How many stacks the pool has: `p01` … `p32`, as the runner's `POOL`. */
export const STACK_POOL_SIZE = 32

/**
 * A stack name: one of the pool's, `p01` … `p32`. A name outside the pool
 * has no stack behind it, and its hosts would go to whatever DNS answers.
 */
export function isStackName(name: unknown): name is string {
  if (typeof name !== 'string' || !/^p\d{2}$/.test(name)) return false
  const n = Number(name.slice(1))
  return n >= 1 && n <= STACK_POOL_SIZE
}
