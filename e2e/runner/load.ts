// What a run takes from the checkout the runner is in: the test file and the
// harness entry, `e2e/core/harness.ts`, imported directly. A test file in
// another checkout is refused: that checkout's own `npm run e2e` runs it.

import { existsSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'

import * as guiHarness from '../core/harness'
import { Blocked, HarnessFault } from './errors'
import type { HarnessModule, Spec } from './harness'

/** The checkout the runner is in, and runs. */
export const CHECKOUT = join(__dirname, '..', '..')

/** This checkout's harness, as the runner calls it. */
export const HARNESS: HarnessModule = guiHarness as unknown as HarnessModule

export interface Loaded {
  checkout: string
  spec: Spec
  harness: HarnessModule
}

export interface LoadOptions {
  /** The checkout the test file must be in: this one, unless a test names a fixture's. */
  checkout?: string
  /** The harness to hand the spec to: this checkout's, unless a test names a fixture's. */
  harness?: HarnessModule
}

/** The test file's spec, with the harness that runs it. */
export function loadSpec(file: string, options: LoadOptions = {}): Loaded {
  const { checkout = CHECKOUT, harness = HARNESS } = options
  if (!existsSync(file))
    throw new Blocked(`the test file ${file} does not exist`)
  const inside = relative(checkout, resolve(file))
  if (inside.startsWith('..') || isAbsolute(inside))
    throw new Blocked(
      `${file} is not in this checkout (${checkout}); the runner runs the checkout it is in, so run npm run e2e in the checkout that holds it`
    )
  for (const name of ['runScenario', 'normalizedNeeds', 'handoffProblem']) {
    if (typeof (harness as any)[name] !== 'function')
      throw new HarnessFault(`e2e/core/harness.ts exports no ${name}`)
  }
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const module = require(resolve(file))
  const spec = module.default ?? module
  if (spec == null || typeof spec.id !== 'string' || spec.scenarios == null)
    throw new HarnessFault(`${file} exports no spec as its default`)
  return { checkout, spec, harness }
}
