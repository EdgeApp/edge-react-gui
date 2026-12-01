import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { CheckpointOptions } from './context'
import type { ControlClient } from './control'
import { DeviceError, type EdgeDevice } from './device'
import { appInFront, errorTexts, pointedAt } from './invariants'
import {
  CheckpointFailure,
  type CheckpointRecord,
  HarnessError,
  isProgrammingError
} from './result'

export interface CheckpointDeps {
  device: (role?: string) => EdgeDevice
  /** The role a checkpoint checks when it names none. */
  defaultRole: () => string
  /** The app id on a device role. */
  appId: (role: string) => string
  control: ControlClient
  /** The stack's login, info and sync servers, as https URLs. */
  stackUrls: string[]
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
    // The id names the screenshot, so it must be a plain, unused name:
    if (!/^[\w-]+$/.test(id)) {
      throw new HarnessError(
        `Checkpoint id ${JSON.stringify(id)} must be letters, digits, _ or -`
      )
    }
    if (deps.records.some(record => record.id === id)) {
      throw new HarnessError(`Checkpoint ${id} is used twice in this scenario`)
    }
    const role = opts.role ?? deps.defaultRole()
    const device = deps.device(role)
    const problems: string[] = []

    const hierarchy = await device.hierarchy()
    const foreground =
      device.foregroundApp == null ? undefined : await device.foregroundApp()
    const inFront = appInFront(hierarchy, foreground, deps.appId(role))
    if (!inFront) {
      problems.push(
        foreground == null
          ? 'the app is not in front'
          : `the app is not in front (${foreground} is)`
      )
    }
    for (const text of errorTexts(hierarchy)) {
      problems.push(`error text on screen: ${JSON.stringify(text)}`)
    }

    if (deps.records.length === 0) {
      const log = await deps.control.serverLog('caddy', deps.launchOffset)
      if (!pointedAt(log.text, deps.stackUrls)) {
        const hosts = deps.stackUrls.map(url => new URL(url).hostname)
        problems.push(
          `the app sent no request to the stack (${hosts.join(
            ', '
          )}) since launch`
        )
      }
    }

    // Another app's screen can show nothing this checkpoint expects:
    for (const selector of inFront ? opts.expect ?? [] : []) {
      try {
        await device.assertVisible(selector)
      } catch (error: unknown) {
        // The runner's adapter may throw its own class of this name, and a
        // JavaScript error there is no more the app's than a device fault:
        const { name } = (error ?? {}) as { name?: unknown }
        if (
          error instanceof DeviceError ||
          name === 'DeviceError' ||
          isProgrammingError(error)
        ) {
          throw error
        }
        problems.push(`not visible: ${JSON.stringify(selector)}`)
      }
    }

    const screenshot = join('checkpoints', `${id}.png`)
    const png = await device.screenshot()
    try {
      mkdirSync(join(deps.runDir, 'checkpoints'), { recursive: true })
      writeFileSync(join(deps.runDir, screenshot), png)
    } catch (error: unknown) {
      throw new HarnessError(`Saving ${screenshot}: ${String(error)}`)
    }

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
