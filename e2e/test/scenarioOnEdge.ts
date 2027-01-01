import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import type { EdgeE2eContext } from '../core/context'
import { type AppRun, NEW_CREDENTIALS, runApp } from './fakeApp'
import { type Bug, makeFakeEdge } from './fakeEdge'
import { settle } from './settle'

export type Scenario = (ctx: EdgeE2eContext) => Promise<void>

export interface Outcome extends AppRun {
  calls: string[]
  error: unknown
}

/** Has a file's tests run on Jest's fake clock. */
export function onFakeClock(): void {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })
}

/** Runs a scenario on the fake Edge, with some of its behaviour broken. */
export async function runOnEdge(
  scenario: Scenario,
  bugs: Bug[] = [],
  platform: 'android' | 'ios' = 'android'
): Promise<Outcome> {
  const app = makeFakeEdge(...bugs)
  const parts = runApp(app, platform)
  // The second account of a scenario is another one:
  let made = 0
  parts.ctx.newCredentials = () => ({
    ...NEW_CREDENTIALS,
    password: `${NEW_CREDENTIALS.password}${'x'.repeat(made++)}`
  })
  const error = await settle(
    scenario(parts.ctx)
      .then(() => undefined)
      .catch((error: unknown) => error)
  )
  return { ...parts, calls: app.calls, error }
}

/** Each broken behaviour, and the last checkpoint its scenario passes. */
export type Catches = Array<[Bug, string | undefined]>

/**
 * Tests a scenario: it passes on both phones with every checkpoint of `all`,
 * and each broken behaviour fails it right after the checkpoint named.
 */
export function describeScenario(
  name: string,
  scenario: Scenario,
  all: string[],
  catches: Catches
): void {
  describe(name, () => {
    onFakeClock()

    it.each(['android', 'ios'] as const)('passes on %s', async platform => {
      const { error, checkpoints } = await runOnEdge(scenario, [], platform)
      expect(error).toBeUndefined()
      expect(checkpoints.map(({ id }) => id)).toEqual(all)
    })

    it.each(catches)('fails with %s, after %s', async (bug, last) => {
      const { error, checkpoints } = await runOnEdge(scenario, [bug])
      expect(error).toBeInstanceOf(Error)
      expect(checkpoints[checkpoints.length - 1]?.id).toBe(last)
    })
  })
}
