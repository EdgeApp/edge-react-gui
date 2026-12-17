import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { WorldAccount, WorldAccounts } from '../stack/world'
import { checkpointStatus, makeCheckpoint } from './checkpoint'
import type { CliRunner } from './cliCalls'
import { makeContext } from './context'
import {
  type ControlClient,
  ControlError,
  makeControlClient,
  type StackHandle
} from './control'
import {
  DeviceError,
  type EdgeDevice,
  isStepFailure,
  type MediaClient
} from './device'
import {
  type AppKind,
  type DeviceClass,
  type EdgeE2eSpec,
  type Platform,
  type StackOptions,
  type Surface,
  SURFACE_APP,
  SURFACE_PLATFORM
} from './e2eSpec'
import { osFitsClass } from './goldens'
import { makeRecordScreen, makeStreamScreen } from './media'
import {
  BlockedError,
  CheckpointFailure,
  type CheckpointRecord,
  HarnessError,
  isProgrammingError,
  type MediaRecord,
  type RunResult,
  type Status,
  writeResult
} from './result'

/**
 * The runner (`e2e/runner/`) imports this file and the test, so the types and
 * error classes it needs or may meet come from here. A `DeviceError` of the
 * runner's own class counts too, matched by name.
 */
export { ControlError, DeviceError, isProgrammingError }
export type {
  DeviceClass,
  EdgeDevice,
  EdgeE2eSpec,
  MediaClient,
  Platform,
  RunResult
}

/** How the harness reaches Mason: the runner's adapter over its device API. */
export interface MasonClient {
  attach: (
    deviceId: string,
    opts: { platform: Platform; appId: string }
  ) => Promise<EdgeDevice>
}

export interface Live {
  mason: MasonClient
  /** The checkout's CLI on the run's stack; given when the spec declares `cli: true`. */
  cli?: CliRunner
}

/**
 * One role's device as the runner hands it: the Mason device id, the lease it
 * holds, and the OS and its major from Mason's device listing, which the
 * golden key names.
 */
export interface HandoffDevice {
  id: string
  deviceClass: DeviceClass
  lease: string
  os: Platform
  /** A positive integer, e.g. 26 for iOS 26.4. */
  osMajor: number
}

/** Everything the runner hands the harness for one scenario. */
export interface Handoff {
  /** Role → the Mason device id, the lease the runner holds on it, and its OS. */
  devices: Record<string, HandoffDevice>
  apps: Partial<Record<AppKind, string>>
  stack: StackHandle
  /** Module → commit, for result.json. */
  composition: Record<string, string>
  /** World → the directory the runner restored it from. */
  fixtures: Record<string, string>
  build?: { masonRunId: string; buildId: string; branch: string }
  /** The surface the runner chose; without it, the first one the devices meet. */
  surface?: Surface
  /** Only the names the spec declares. */
  secrets?: Record<string, string>
  /** The pinned images the runner fetched, and the stage it would accept into. */
  goldens?: { dir: string; stage: string }
  runDir: string
}

/** What a spec needs, as the runner reads it before it procures anything. */
export interface NormalizedNeeds {
  surfaces: Array<{
    surface: string
    roles: Array<{
      role: string
      class: DeviceClass
      features: string[]
      simulator: 'never'
    }>
    apps: string[]
  }>
  fixtures: string[]
  secrets: string[]
  /** The scenarios call `ctx.cli`, so the runner builds and hands the CLI. */
  cli: boolean
  stack: 'isolated'
  /** Scenario name → what its stack needs beyond the default. */
  stackOptions: Record<string, StackOptions>
  minutes: number
}

export function normalizedNeeds(spec: EdgeE2eSpec): NormalizedNeeds {
  return {
    surfaces: Object.entries(spec.surfaces).map(([surface, needs]) => ({
      surface,
      roles: (needs?.devices ?? []).map(role => ({
        role: role.role,
        class: role.needs.class,
        features: [...(role.needs.features ?? [])],
        simulator: role.simulator
      })),
      apps: [SURFACE_APP[surface as Surface]]
    })),
    fixtures: [...(spec.fixtures ?? [])],
    secrets: [...(spec.secrets ?? [])],
    cli: spec.cli === true,
    stack: spec.stack,
    stackOptions: { ...(spec.stackOptions ?? {}) },
    minutes: spec.minutes
  }
}

/**
 * The surface to run: the chosen one when the runner names it, else the first
 * whose every role the handoff's devices meet.
 */
export function pickSurface(
  spec: EdgeE2eSpec,
  devices: Handoff['devices'],
  chosen?: Surface
): Surface | undefined {
  const surfaces = Object.entries(spec.surfaces).filter(
    ([surface]) => chosen == null || surface === chosen
  )
  const met = surfaces.find(([, needs]) =>
    (needs?.devices ?? []).every(
      role => devices[role.role]?.deviceClass === role.needs.class
    )
  )
  return (met ?? surfaces[0])?.[0] as Surface | undefined
}

/**
 * The first thing the handoff lacks for the scenario, on the chosen surface
 * only: a role, a device of the right class, the surface's app, a fixture or
 * a secret. Undefined when it has everything.
 */
export function handoffProblem(
  spec: EdgeE2eSpec,
  scenario: string,
  handoff: Handoff
): string | undefined {
  if (spec.scenarios[scenario] == null) {
    return `${spec.id} has no scenario ${scenario}`
  }
  const surface = pickSurface(spec, handoff.devices, handoff.surface)
  if (surface == null) {
    return handoff.surface == null
      ? `${spec.id} has no surface`
      : `${spec.id} has no surface ${handoff.surface}`
  }
  for (const role of spec.surfaces[surface]?.devices ?? []) {
    const device = handoff.devices[role.role]
    if (device == null) return `No device for role ${role.role}`
    if (device.deviceClass !== role.needs.class) {
      return `Role ${role.role} needs class ${role.needs.class}, not ${device.deviceClass}`
    }
  }
  const app = SURFACE_APP[surface]
  if (handoff.apps[app] == null) return `No app id for ${app}`
  for (const fixture of spec.fixtures ?? []) {
    if (handoff.fixtures[fixture] == null) {
      return `Fixture ${fixture} was not restored`
    }
  }
  for (const secret of spec.secrets ?? []) {
    if (handoff.secrets?.[secret] == null) return `No secret ${secret}`
  }
}

/**
 * What is wrong with a role's device OS on the chosen surface: no os or
 * osMajor, a major that is not a positive integer, or an OS its class does
 * not run. The runner fills these, so a fault here is the runner's.
 */
export function deviceOsProblem(
  spec: EdgeE2eSpec,
  surface: Surface,
  devices: Handoff['devices']
): string | undefined {
  for (const role of spec.surfaces[surface]?.devices ?? []) {
    const device: Partial<HandoffDevice> = devices[role.role] ?? {}
    const os: unknown = device.os
    const osMajor: unknown = device.osMajor
    if (os == null) return `Role ${role.role}: the handoff's device has no os`
    if (osMajor == null) {
      return `Role ${role.role}: the handoff's device has no osMajor`
    }
    if (
      typeof osMajor !== 'number' ||
      !Number.isInteger(osMajor) ||
      osMajor < 1
    ) {
      return `Role ${role.role}: osMajor ${JSON.stringify(
        osMajor
      )} is not a positive integer`
    }
    // handoffProblem has matched the device's class to the role's:
    if (typeof os !== 'string' || !osFitsClass(role.needs.class, os)) {
      return `Role ${role.role}: os ${JSON.stringify(os)} does not fit class ${
        role.needs.class
      }`
    }
  }
}

function readAccounts(dir: string, world: string): WorldAccount[] {
  const path = join(dir, 'accounts.json')
  if (!existsSync(path)) throw new BlockedError(`World ${world} has no ${path}`)
  let parsed: Partial<WorldAccounts> | null
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error: unknown) {
    throw new HarnessError(
      `World ${world}: ${path} is not JSON: ${String(error)}`
    )
  }
  if (!Array.isArray(parsed?.accounts)) {
    throw new HarnessError(`World ${world}: ${path} has no accounts list`)
  }
  return parsed.accounts
}

/**
 * The run's status from its checkpoints: failed before unbaselined before
 * needs-review, naming the checkpoints that set it, else passed.
 */
function finalStatus(checkpoints: CheckpointRecord[]): {
  status: Status
  reason?: string
} {
  const statuses = checkpoints.map(checkpointStatus)
  for (const status of ['failed', 'unbaselined', 'needs-review'] as const) {
    const ids = checkpoints
      .filter((_, i) => statuses[i] === status)
      .map(record => record.id)
    if (ids.length > 0) {
      return { status, reason: `${status}: ${ids.join(', ')}` }
    }
  }
  return { status: 'passed' }
}

export interface HarnessOptions {
  /** A control client for the stack; the handoff's by default. */
  control?: ControlClient
  /** The `e2e` directory whose golden pins decide each golden; this one by default. */
  e2eDir?: string
  log?: (line: string) => void
  now?: () => number
}

/**
 * Runs one scenario on devices the runner leased and prepared, against the
 * stack it brought up. Checks the handoff against the spec, attaches each
 * role's device through `live.mason`, runs the scenario, and always writes
 * `result.json`. It never leases, installs, clears or releases a device.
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
  const media: MediaRecord[] = []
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
    checkpoints,
    media
  }

  try {
    const run = spec.scenarios[scenario]
    if (run == null) {
      throw new HarnessError(`${spec.id} has no scenario ${scenario}`)
    }
    const problem = handoffProblem(spec, scenario, handoff)
    if (problem != null) throw new BlockedError(problem)

    const surface = pickSurface(spec, handoff.devices, handoff.surface)!
    result.surface = surface
    const osProblem = deviceOsProblem(spec, surface, handoff.devices)
    if (osProblem != null) throw new HarnessError(osProblem)
    const appId = handoff.apps[SURFACE_APP[surface]]!
    const platform = SURFACE_PLATFORM[surface]
    const accounts: WorldAccount[] = []
    for (const world of spec.fixtures ?? []) {
      accounts.push(...readAccounts(handoff.fixtures[world], world))
    }

    if (spec.cli === true && live.cli == null) {
      throw new BlockedError(
        'The spec declares cli: true, and the runner gave no CLI'
      )
    }

    const roles = spec.surfaces[surface]?.devices ?? []
    const devices: Record<
      string,
      {
        device: EdgeDevice
        deviceClass: DeviceClass
        os: Platform
        osMajor: number
      }
    > = {}
    for (const role of roles) {
      const { id, os, osMajor } = handoff.devices[role.role]
      result.devices[role.role] = { id, deviceClass: role.needs.class }
      const device = await live.mason
        .attach(id, { platform, appId })
        .catch((error: unknown) => {
          throw new HarnessError(`Attaching ${role.role}: ${String(error)}`)
        })
      devices[role.role] = {
        device,
        deviceClass: role.needs.class,
        os,
        osMajor
      }
    }

    const control = opts.control ?? makeControlClient(handoff.stack.control)
    // Requests before this offset came from stack up or world restores, or
    // from the scenario's own CLI calls: each call moves it past its own
    // requests, so a CLI call before the first checkpoint cannot stand in
    // for the app at that checkpoint's check that the app reached the stack.
    let launchOffset = (await control.serverLog('caddy', 'end')).to
    const liveCli = live.cli
    const cli: CliRunner | undefined =
      liveCli == null
        ? undefined
        : {
            run: async (args, env) => {
              const answer = await liveCli.run(args, env)
              launchOffset = (await control.serverLog('caddy', 'end')).to
              return answer
            }
          }
    const names = roles.map(role => role.role)
    const deviceOf = (role: string): EdgeDevice => ctx.device(role)
    const ctx = makeContext({
      devices,
      apps: handoff.apps,
      accounts,
      stack: { name: handoff.stack.name, hosts: handoff.stack.hosts, control },
      composition: handoff.composition ?? {},
      declaredSecrets: spec.secrets ?? [],
      secrets: handoff.secrets ?? {},
      ...(spec.cli === true ? { cli } : {}),
      runDir: handoff.runDir,
      log,
      checkpoint: makeCheckpoint({
        device: deviceOf,
        deviceClass: role => devices[role].deviceClass,
        deviceOs: role => ({
          os: devices[role].os,
          osMajor: devices[role].osMajor
        }),
        defaultRole: () => {
          if (names.length === 1) return names[0]
          throw new HarnessError(
            `Name the checkpoint's role: this scenario has ${names.join(', ')}`
          )
        },
        appId: role => ctx.app(role),
        control,
        stackUrls: [
          handoff.stack.hosts.login,
          handoff.stack.hosts.info,
          handoff.stack.hosts.sync
        ],
        launchOffset: () => launchOffset,
        specId: spec.id,
        scenario,
        e2eDir: opts.e2eDir ?? join(__dirname, '..'),
        goldensDir: handoff.goldens?.dir,
        runDir: handoff.runDir,
        records: checkpoints
      }),
      recordScreen: makeRecordScreen({
        device: deviceOf,
        runDir: handoff.runDir,
        records: media
      }),
      streamScreen: makeStreamScreen({
        device: deviceOf,
        runDir: handoff.runDir,
        records: media
      })
    })

    log(`${spec.id}#${scenario} on ${surface}`)
    try {
      await run(ctx)
      Object.assign(result, finalStatus(checkpoints))
    } catch (error: unknown) {
      // Only a checkpoint, or a device step that found the app wrong, is the
      // app's failure. Anything else (a device fault, a network error the
      // runner rethrew, a bug in the spec or the harness) is not:
      if (!(error instanceof CheckpointFailure) && !isStepFailure(error)) {
        throw error
      }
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
