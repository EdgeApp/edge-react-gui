import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { CheckpointOptions } from './context'
import type { ControlClient } from './control'
import type { EdgeDevice } from './device'
import { appInFront, errorTexts, pointedAt } from './invariants'
import { CheckpointFailure, type CheckpointRecord } from './result'

export interface CheckpointDeps {
  device: (role?: string) => EdgeDevice
  /** The role a checkpoint checks when it names none. */
  defaultRole: () => string
  control: ControlClient
  loginUrl: string
  /** Caddy's access-log offset, taken before the scenario launched the app. */
  launchOffset: number
  runDir: string
  records: CheckpointRecord[]
}

/**
 * Makes `ctx.checkpoint`: the invariants (no error text, the app in front,
 * and on the first checkpoint that the app talks to the stack), then the
 * expected selectors, then a screenshot into the run directory.
 */
export function makeCheckpoint(
  deps: CheckpointDeps
): (id: string, opts?: CheckpointOptions) => Promise<void> {
  return async (id, opts = {}) => {
    const role = opts.role ?? deps.defaultRole()
    const device = deps.device(role)
    const problems: string[] = []

    const hierarchy = await device.hierarchy()
    if (!appInFront(hierarchy)) problems.push('the app is not in front')
    for (const text of errorTexts(hierarchy)) {
      problems.push(`error text on screen: ${JSON.stringify(text)}`)
    }

    if (deps.records.length === 0) {
      const log = await deps.control.serverLog('caddy', deps.launchOffset)
      if (!pointedAt(log.text, deps.loginUrl)) {
        problems.push(
          `the app sent no request to ${
            new URL(deps.loginUrl).hostname
          } since launch`
        )
      }
    }

    for (const selector of opts.expect ?? []) {
      try {
        await device.assertVisible(selector)
      } catch (error: unknown) {
        problems.push(`not visible: ${JSON.stringify(selector)}`)
      }
    }

    const screenshot = join('checkpoints', `${id}.png`)
    mkdirSync(join(deps.runDir, 'checkpoints'), { recursive: true })
    writeFileSync(join(deps.runDir, screenshot), await device.screenshot())

    deps.records.push({
      id,
      role,
      status: problems.length === 0 ? 'passed' : 'failed',
      problems,
      screenshot
    })
    if (problems.length > 0) {
      throw new CheckpointFailure(`Checkpoint ${id}: ${problems.join('; ')}`)
    }
  }
}
