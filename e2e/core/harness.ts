import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { WorldAccount, WorldAccounts } from '../stack/world'
import { makeCheckpoint } from './checkpoint'
import { makeContext } from './context'
import {
  type ControlClient,
  ControlError,
  makeControlClient,
  type StackHandle
} from './control'
import { DeviceError, type EdgeDevice } from './device'
import {
  type DeviceClass,
  type EdgeE2eSpec,
  type Surface,
  SURFACE_APP
} from './e2eSpec'
import {
  BlockedError,
  CheckpointFailure,
  type CheckpointRecord,
  HarnessError,
  type RunResult,
  writeResult
} from './result'

/**
 * JavaScript's own errors come from a spec, a rig or the harness, never from
 * the app: a bug there is a harness error, not an app regression. By name,
 * since the error may come from another realm.
 */
const PROGRAMMING_ERRORS = [
  'TypeError',
  'ReferenceError',
  'SyntaxError',
  'RangeError'
]

function isNamed(error: unknown, name: string): boolean {
  return (error as { name?: unknown } | null)?.name === name
}

export function isProgrammingError(error: unknown): boolean {
  const { name } = (error ?? {}) as { name?: unknown }
  return typeof name === 'string' && PROGRAMMING_ERRORS.includes(name)
}

/**
 * The runner imports only this file and the test, so the error classes it
 * may throw or meet come from here. A `DeviceError` of the runner's own class
 * counts too, matched by name.
 */
export { ControlError, DeviceError }

/** The runner checks this before it calls `runScenario`. */
export const HARNESS_VERSION = 1

/** Everything the runner hands the harness for one scenario. */
export interface Handoff {
  version: 1
  /** Role → the leased device. */
  devices: Record<string, { id: string; deviceClass: string; real: boolean }>
  /** App kind → app id. */
  apps: Record<string, string>
  stack: StackHandle
  /** Module → commit, for result.json. */
  composition: Record<string, string>
  /** World → the directory the runner restored it from. */
  worlds: Record<string, string>
  build?: { masonRunId: string; buildId: string; branch: string }
  /** The surface the runner chose; without it, the first one the devices meet. */
  surface?: Surface
  runDir: string
}

export interface Live {
  mason: { attach: (deviceId: string) => Promise<EdgeDevice> }
}

export interface HarnessOptions {
  /** A control client for the stack; the handoff's by default. */
  control?: ControlClient
  log?: (line: string) => void
  now?: () => number
}

/**
 * The surface to run: the chosen one when the runner names it, else the first
 * whose every device need the handoff's devices meet. Blocked, naming the
 * roles, when the devices fall short.
 */
export function pickSurface(
  spec: EdgeE2eSpec,
  devices: Handoff['devices'],
  chosen?: Surface
): Surface {
  const surfaces = Object.entries(spec.surfaces).filter(
    ([surface]) => chosen == null || surface === chosen
  )
  if (surfaces.length === 0) {
    throw new BlockedError(`${spec.id} has no surface ${String(chosen)}`)
  }
  const missing: string[] = []
  for (const [surface, needs] of surfaces) {
    const unmet = (needs?.devices ?? []).filter(
      need => devices[need.role]?.deviceClass !== need.class
    )
    if (unmet.length === 0) return surface as Surface
    missing.push(...unmet.map(need => `${need.role} (${need.class})`))
  }
  throw new BlockedError(`No device for ${[...new Set(missing)].join(', ')}`)
}

function readAccounts(dir: string, world: string): WorldAccount[] {
  const path = join(dir, 'accounts.json')
  if (!existsSync(path)) throw new BlockedError(`World ${world} has no ${path}`)
  return (JSON.parse(readFileSync(path, 'utf8')) as WorldAccounts).accounts
}

/**
 * Runs one scenario on devices the runner leased and prepared, against the
 * stack it brought up. Checks the handoff against the spec, attaches each
 * device, runs the scenario, and always writes `result.json`. It never
 * leases, installs or deletes a device.
 */
export async function runScenario(
  spec: EdgeE2eSpec,
  scenario: string,
  handoff: Handoff,
  live: Live,
  opts: HarnessOptions = {}
): Promise<RunResult> {
  const now = opts.now ?? Date.now
  const log = opts.log ?? (() => {})
  const started = now()
  const checkpoints: CheckpointRecord[] = []
  const result: RunResult = {
    spec: spec.id,
    scenario,
    status: 'harness-error',
    startedAt: new Date(started).toISOString(),
    durationMs: 0,
    devices: {},
    composition: handoff.composition ?? {},
    build: handoff.build,
    stack: { name: handoff.stack?.name, commits: handoff.stack?.commits ?? {} },
    checkpoints
  }

  try {
    const version: unknown = handoff.version
    if (version !== HARNESS_VERSION) {
      throw new HarnessError(
        `Handoff version ${JSON.stringify(version)}, harness ${HARNESS_VERSION}`
      )
    }
    const run = spec.scenarios[scenario]
    if (run == null)
      throw new HarnessError(`${spec.id} has no scenario ${scenario}`)

    const surface = pickSurface(spec, handoff.devices, handoff.surface)
    result.surface = surface
    const appKind = SURFACE_APP[surface]
    if (handoff.apps[appKind] == null) {
      throw new BlockedError(`No app id for ${appKind}`)
    }
    const accounts: WorldAccount[] = []
    for (const world of spec.worlds ?? []) {
      const dir = handoff.worlds[world]
      if (dir == null) throw new BlockedError(`World ${world} was not restored`)
      accounts.push(...readAccounts(dir, world))
    }

    const needs = spec.surfaces[surface]?.devices ?? []
    const devices: Record<
      string,
      { device: EdgeDevice; deviceClass: DeviceClass }
    > = {}
    for (const need of needs) {
      const { id } = handoff.devices[need.role]
      result.devices[need.role] = { id, deviceClass: need.class }
      const device = await live.mason.attach(id).catch((error: unknown) => {
        throw new HarnessError(`Attaching ${need.role}: ${String(error)}`)
      })
      devices[need.role] = { device, deviceClass: need.class }
    }

    const control = opts.control ?? makeControlClient(handoff.stack.control)
    // Requests before this offset came from stack up or world restores:
    const launchOffset = (await control.serverLog('caddy', 'end')).to
    const roles = needs.map(need => need.role)
    const ctx = makeContext({
      devices,
      apps: handoff.apps,
      accounts,
      stack: { name: handoff.stack.name, hosts: handoff.stack.hosts, control },
      log,
      checkpoint: makeCheckpoint({
        device: role => ctx.device(role),
        defaultRole: () => {
          if (roles.length === 1) return roles[0]
          throw new HarnessError(
            `Name the checkpoint's role: this scenario has ${roles.join(', ')}`
          )
        },
        appId: role => ctx.app(role),
        control,
        stackUrls: [
          handoff.stack.hosts.login,
          handoff.stack.hosts.info,
          handoff.stack.hosts.sync
        ],
        launchOffset,
        runDir: handoff.runDir,
        records: checkpoints
      })
    })

    log(`${spec.id}#${scenario} on ${surface}`)
    try {
      await run(ctx)
      result.status = 'passed'
    } catch (error: unknown) {
      // The spec, the runner or the device broke, not the app:
      if (
        error instanceof BlockedError ||
        error instanceof HarnessError ||
        error instanceof DeviceError ||
        error instanceof ControlError ||
        isNamed(error, 'DeviceError') ||
        isProgrammingError(error)
      ) {
        throw error
      }
      // A checkpoint, or a device command that found the app wrong:
      result.status = 'failed'
      result.reason = error instanceof Error ? error.message : String(error)
      if (!(error instanceof CheckpointFailure)) log(`failed: ${result.reason}`)
    }
  } catch (error: unknown) {
    result.status = error instanceof BlockedError ? 'blocked' : 'harness-error'
    result.reason = error instanceof Error ? error.message : String(error)
  } finally {
    result.durationMs = now() - started
    writeResult(handoff.runDir, result)
  }
  return result
}
