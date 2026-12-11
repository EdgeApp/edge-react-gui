// What the runner takes from a GUI checkout: the test file and the harness
// entry, `e2e/core/harness.ts`, both through the checkout's own sucrase
// (`node_modules/sucrase/register`), so they compile as the checkout's own
// tools would. edge-react-gui imports nothing from here. The harness must
// read the handoff version this runner writes; another is a harness error
// (exit 3).

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

import { Blocked, HarnessFault } from './errors'
import type { HarnessModule, Spec } from './harness'

/** The handoff version this runner writes. */
export const HANDOFF_VERSION = 2

export const HARNESS_FILE = join('e2e', 'core', 'harness.ts')

/** The GUI checkout a test file is in: the nearest folder above it holding the harness entry. */
export function checkoutOf(file: string): string {
  let dir = dirname(resolve(file))
  for (;;) {
    if (existsSync(join(dir, HARNESS_FILE))) return dir
    const up = dirname(dir)
    if (up === dir)
      throw new Blocked(
        `${file} is in no GUI checkout: no ${HARNESS_FILE} above it`
      )
    dir = up
  }
}

export interface Loaded {
  checkout: string
  spec: Spec
  harness: HarnessModule
}

/**
 * The checkout's spec and harness: registers its sucrase, requires the
 * harness entry (checking its version and exports) and the test file (its
 * default export is the spec).
 */
export function loadCheckout(
  file: string,
  options: { checkout?: string } = {}
): Loaded {
  if (!existsSync(file))
    throw new Blocked(`the test file ${file} does not exist`)
  const checkout = options.checkout ?? checkoutOf(file)
  const required = createRequire(join(checkout, 'package.json'))
  let register: string
  try {
    register = required.resolve('sucrase/register')
  } catch (error) {
    throw new Blocked(
      `${checkout} has no node_modules/sucrase: run npm ci there first`
    )
  }
  required(register)
  const harness = required(resolve(checkout, HARNESS_FILE))
  if (harness.HARNESS_VERSION !== HANDOFF_VERSION) {
    throw new HarnessFault(
      `${checkout}'s harness is version ${String(
        harness.HARNESS_VERSION
      )}; this runner writes version ${HANDOFF_VERSION} handoffs`
    )
  }
  for (const name of ['runScenario', 'normalizedNeeds', 'handoffProblem']) {
    if (typeof harness[name] !== 'function')
      throw new HarnessFault(`${HARNESS_FILE} exports no ${name}`)
  }
  const module = required(resolve(file))
  const spec = module.default ?? module
  if (spec == null || typeof spec.id !== 'string' || spec.scenarios == null)
    throw new HarnessFault(`${file} exports no spec as its default`)
  return { checkout, spec, harness }
}
