import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { DeviceAttachOptions, Mason, MasonDevice } from '@edge.app/mason'

import type { WorldAccount, WorldAccounts } from '../stack/world'
import { checkpointStatus, makeCheckpoint } from './checkpoint'
import type { CliRunner } from './cliCalls'
import {
  type AccountMaker,
  type InstalledBuild,
  makeContext,
  type OneRunPrivateKey,
  type OneRunSeed,
  type PhotoLibraryMaker,
  type StandingKeys
} from './context'
import {
  type ControlClient,
  ControlError,
  makeControlClient,
  type StackHandle
} from './control'
import {
  appOnlyDevice,
  type EdgeDevice,
  isCommandFailure,
  type MediaClient,
  requireInFront
} from './device'
import {
  type AppKind,
  type DeviceClass,
  type EdgeE2eSpec,
  minutesOf,
  type Platform,
  type StackOptions,
  type Surface,
  SURFACE_APP,
  SURFACE_PLATFORM,
  type WorldKind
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
 * error classes it needs or may meet come from here.
 */
export { ControlError, isProgrammingError }
export type {
  DeviceClass,
  EdgeDevice,
  EdgeE2eSpec,
  MediaClient,
  Platform,
  RunResult
}

/**
 * The runner's side of the builds on the phones, by role. `over` installs a
 * named one over the other and answers it with what the next attach adds,
 * since it ends the session the phone had.
 */
export interface PhoneBuilds {
  current: (role: string) => InstalledBuild
  over: (
    role: string,
    name: string
  ) => Promise<{ build: InstalledBuild; attach: HandoffDevice['attach'] }>
}

/**
 * What the runner hands the harness beside the handoff: the attach of its
 * Mason client, and the device a spec drives over what that answers. The
 * runner holds the leases, and the harness never takes, renews or ends one.
 */
export interface Live {
  mason: Pick<Mason, 'attach'>
  edgeDevice: (device: MasonDevice) => EdgeDevice
  /** The checkout's CLI on the run's stack; given when the spec declares `cli: true`. */
  cli?: CliRunner
  /** What makes the scenario's fresh accounts and credentials. */
  accounts?: AccountMaker
  /** What makes the scenario's one-run seeds; given with `cli`. */
  oneRunSeed?: OneRunSeed
  /** What makes the scenario's one-run private keys; given with `cli`. */
  oneRunPrivateKey?: OneRunPrivateKey
  /** What imports the scenario's standing keys; given with `cli`. */
  standingKeys?: StandingKeys
  /** The builds on the phones. */
  builds?: PhoneBuilds
  /** What puts images in the phones' libraries; given when the spec declares `photos: true`. */
  photoLibrary?: PhotoLibraryMaker
  /**
   * World → its accounts, for each secret world. They are in memory only, so
   * no `accounts.json` holds them.
   */
  worlds?: Record<string, WorldAccount[]>
  /** Hides each secret the runner knows in a value that is about to be written. */
  hide?: (value: unknown) => unknown
}

/**
 * One role's device as the runner hands it: the Mason device id, the lease it
 * holds, and the model, the OS and its major from Mason's device listing,
 * which the golden key names.
 */
export interface HandoffDevice {
  id: string
  deviceClass: DeviceClass
  lease: string
  /** The marketing name, letters and digits only: `iPhone15`. */
  model: string
  os: Platform
  /** A positive integer, e.g. 26 for iOS 26.4. */
  osMajor: number
  /**
   * What the attach adds: the build the runner installed, iOS's typing speed,
   * and for a spec with `photos: true` or `showsKeys: true` that nothing is
   * captured or kept.
   */
  attach: Pick<
    DeviceAttachOptions,
    'appFile' | 'typingFrequency' | 'artifacts' | 'discardReports'
  >
}

/** Everything the runner hands the harness for one scenario. */
export interface Handoff {
  /** Role → the Mason device id, the lease the runner holds on it, and its OS. */
  devices: Record<string, HandoffDevice>
  apps: Partial<Record<AppKind, string>>
  stack: StackHandle
  /** Module → commit, for result.json. */
  composition: Record<string, string>
  /**
   * World → its directory in the checkout. A secret world's holds only its
   * declaration, expected.json and pin; its accounts come in `Live.worlds`.
   */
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
  /** Where the accounts come from. */
  world: WorldKind
  /** The scenarios spend from the fund pool. */
  funds: boolean
  fixtures: string[]
  secrets: string[]
  /** The scenarios call `ctx.cli`, so the runner builds and hands the CLI. */
  cli: boolean
  /** The scenarios call `ctx.photoLibrary`. */
  photos: boolean
  /** The scenarios show a private key or a seed. */
  showsKeys: boolean
  stack: 'isolated'
  /** Scenario name → what its stack needs beyond the default. */
  stackOptions: Record<string, StackOptions>
  /** Name → the build it stands for: `run`, or a commit. */
  builds: Record<string, string>
  /** Scenario name → its own minutes, for every scenario. */
  minutes: Record<string, number>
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
    world: spec.world,
    funds: spec.funds === true,
    fixtures: [...(spec.fixtures ?? [])],
    secrets: [...(spec.secrets ?? [])],
    cli: spec.cli === true,
    photos: spec.photos === true,
    showsKeys: spec.showsKeys === true,
    stack: spec.stack,
    stackOptions: { ...(spec.stackOptions ?? {}) },
    builds: { ...(spec.builds ?? {}) },
    minutes: Object.fromEntries(
      Object.keys(spec.scenarios).map(name => [name, minutesOf(spec, name)])
    )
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
 * What is wrong with a role's device on the chosen surface: no model, os or
 * osMajor, a model that is not letters and digits, a major that is not a
 * positive integer, or an OS its class does not run. The runner fills these,
 * so a fault here is the runner's.
 */
export function deviceSpecProblem(
  spec: EdgeE2eSpec,
  surface: Surface,
  devices: Handoff['devices']
): string | undefined {
  for (const role of spec.surfaces[surface]?.devices ?? []) {
    const device: Partial<HandoffDevice> = devices[role.role] ?? {}
    const os: unknown = device.os
    const osMajor: unknown = device.osMajor
    const model: unknown = device.model
    if (typeof model !== 'string' || !/^[A-Za-z0-9]+$/.test(model)) {
      return `Role ${role.role}: the handoff's device has no model of letters and digits`
    }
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
  /** The pause between two looks for the app in front (tests pass a fake). */
  sleep?: (ms: number) => Promise<void>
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
  const accountRoles: string[] = []
  const result: RunResult = {
    spec: spec.id,
    scenario,
    status: 'harness-error',
    startedAt: new Date(started).toISOString(),
    durationMs: 0,
    devices: {},
    accountRoles,
    composition: handoff.composition ?? {},
    build: handoff.build,
    stack: { name: handoff.stack?.name, commits: handoff.stack?.commits ?? {} },
    checkpoints,
    media
  }

  // The scenario's `installOver` calls that have yet to end:
  const installs = new Set<Promise<InstalledBuild>>()

  try {
    const run = spec.scenarios[scenario]
    if (run == null) {
      throw new HarnessError(`${spec.id} has no scenario ${scenario}`)
    }
    const problem = handoffProblem(spec, scenario, handoff)
    if (problem != null) throw new BlockedError(problem)

    const surface = pickSurface(spec, handoff.devices, handoff.surface)!
    result.surface = surface
    const deviceProblem = deviceSpecProblem(spec, surface, handoff.devices)
    if (deviceProblem != null) throw new HarnessError(deviceProblem)
    const appId = handoff.apps[SURFACE_APP[surface]]!
    const platform = SURFACE_PLATFORM[surface]
    const accounts: WorldAccount[] = []
    for (const world of spec.fixtures ?? []) {
      accounts.push(
        ...(live.worlds?.[world] ??
          readAccounts(handoff.fixtures[world], world))
      )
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
        model: string
        os: Platform
        osMajor: number
      }
    > = {}
    const attachRole = async (
      role: string,
      attach: HandoffDevice['attach']
    ): Promise<EdgeDevice> =>
      await live.mason
        .attach({
          device: handoff.devices[role].id,
          platform,
          appId,
          noAppInstall: true,
          ...attach
        })
        .then(attached => live.edgeDevice(attached))
        .then(attached =>
          spec.photos === true
            ? appOnlyDevice(attached, appId, opts.sleep)
            : attached
        )
        .catch((error: unknown) => {
          throw new HarnessError(`Attaching ${role}: ${String(error)}`)
        })
    for (const role of roles) {
      const { id, model, os, osMajor, attach } = handoff.devices[role.role]
      result.devices[role.role] = { id, deviceClass: role.needs.class }
      devices[role.role] = {
        device: await attachRole(role.role, attach),
        deviceClass: role.needs.class,
        model,
        os,
        osMajor
      }
    }

    const control = opts.control ?? makeControlClient(handoff.stack.control)
    // Requests before this offset came from stack up or world restores; the
    // scenario's CLI calls come from Node, which the stack check leaves out:
    const launchOffset = (await control.serverLog('caddy', 'end')).to
    const names = roles.map(role => role.role)
    const deviceOf = (role: string): EdgeDevice => ctx.device(role)
    const { photoLibrary, builds } = live
    const ctx = makeContext({
      devices,
      apps: handoff.apps,
      accounts,
      stack: { name: handoff.stack.name, hosts: handoff.stack.hosts, control },
      composition: handoff.composition ?? {},
      buildNames: Object.keys(spec.builds ?? {}),
      builds:
        builds == null
          ? undefined
          : {
              current: builds.current,
              over: async (role, name) => {
                const installOver = async (): Promise<InstalledBuild> => {
                  const { build, attach } = await builds
                    .over(role, name)
                    .catch((error: unknown) => {
                      // The runner's own class, for a build that does not fit:
                      if (error instanceof Error && error.name === 'Blocked') {
                        throw new BlockedError(error.message)
                      }
                      throw error
                    })
                  // The scenario may hold the device from before, so that one
                  // drives the new session:
                  Object.assign(
                    devices[role].device,
                    await attachRole(role, attach)
                  )
                  return build
                }
                const install = installOver()
                installs.add(install)
                try {
                  return await install
                } finally {
                  installs.delete(install)
                }
              }
            },
      declaredSecrets: spec.secrets ?? [],
      secrets: handoff.secrets ?? {},
      ...(spec.cli === true ? { cli: live.cli } : {}),
      accountMaker: live.accounts,
      oneRunSeed: live.oneRunSeed,
      oneRunPrivateKey: live.oneRunPrivateKey,
      standingKeys: live.standingKeys,
      photos: spec.photos === true,
      showsKeys: spec.showsKeys === true,
      photoLibrary:
        photoLibrary == null
          ? undefined
          : {
              add: async (role, device, texts) => {
                const what = 'ctx.photoLibrary'
                await requireInFront(device, appId, what, opts.sleep)
                return await photoLibrary.add(role, device, texts)
              }
            },
      runDir: handoff.runDir,
      log,
      checkpoint: makeCheckpoint({
        log,
        device: deviceOf,
        deviceClass: role => devices[role].deviceClass,
        deviceSpec: role => ({
          model: devices[role].model,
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
        launchOffset,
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

    const { account } = ctx
    ctx.account = role => {
      const found = account(role)
      if (!accountRoles.includes(role)) accountRoles.push(role)
      return found
    }

    log(`${spec.id}#${scenario} on ${surface}`)
    try {
      await run(ctx)
      if (installs.size > 0) {
        throw new HarnessError(
          'the scenario ended before its ctx.installOver did: await it'
        )
      }
      Object.assign(result, finalStatus(checkpoints))
    } catch (error: unknown) {
      // Only a checkpoint, or a device step that found the app wrong, is the
      // app's failure. Anything else (a device fault, a network error the
      // runner rethrew, a bug in the spec or the harness) is not:
      if (!(error instanceof CheckpointFailure) && !isCommandFailure(error)) {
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
    // An install a scenario left behind, which a step that failed beside it
    // can do, would land under whatever uses the phone next:
    await Promise.allSettled(installs)
    result.durationMs = now() - started
    writeResult(handoff.runDir, result, live.hide)
  }
  return result
}
