// `run`: one scenario of one GUI test file on leased phones, against a
// stack, in eleven steps:
//
//   1. load the test file and the harness, and check the harness version;
//   2. read the needs and pick the surface (`--surface`, else the first
//      whose classes the devices target lists);
//   3. check the work target and fetch the testing secrets the run needs
//      from Mason (the spec's declared ones included) before anything is
//      procured; a missing one blocks, naming it, and so does a malformed
//      PUSH_FIREBASE_ADMIN for a delivering stack the run brings up. A
//      `--stack` handle is read here too, and refused when its push mode is
//      not the one the scenario's `stackOptions` ask for;
//   4. resolve and build the composition (the builds server), and take each
//      app's id (appIdsOf); a missing one, or an override naming another app
//      than the build's, blocks;
//   5. bring up the stack with the composition's servers, or read the
//      `--stack` handle again (the build can take until its timeout, and
//      the stack can go meanwhile) and check its push mode once more;
//   6. restore the declared fixtures through the control server;
//   7. lease each role's device, noting its OS (`os`, `osMajor`) for the
//      handoff and its goldens;
//   8. fetch the pins for each leased device's class and OS major into
//      `<runDir>/goldens-in/`, then install and point (apps.ts);
//   9. build the Handoff and call `runScenario(spec, scenario, handoff,
//      { mason, edgeDevice })` inside its own containment scope;
//  10. with `--accept-goldens`, accept the named checkpoints' candidates
//      into the run's stage and rewrite their pins in the GUI checkout;
//  11. in `finally`, release every lease in reverse order and take down a
//      stack the run brought up; a SIGINT or SIGTERM does the same first,
//      once, and then exits 130 or 143.
//
// `runScenario` writes `result.json`; the run then merges its own `runner`
// object into it (`devices`, `apps`, `setupFailed`, `masonOutage`). When
// setup fails before `runScenario`, the run writes `result.json` itself.

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { errorMessage } from '../../src/util/errorMessage'
import { NPM_PIN } from '../core/composition'
import { type AppPhase, installBuild, localBuild, pointAtStack } from './apps'
import {
  capabilitiesOf,
  describeNeed,
  matches,
  platformOf
} from './capabilities'
import type { BuildAnswer } from './compositions/build/compose'
import type { Platform } from './compositions/build/mason'
import { setLockRunId } from './compositions/dirLock'
import type { RunnerConfig } from './config'
import { Containment } from './contain'
import type { DevicesClient, Lease } from './devices'
import type { CliSession, EdgeCli } from './edgeCli'
import {
  Blocked,
  EXIT_CODES,
  HarnessFault,
  isRunStatus,
  type RunStatus,
  statusOf
} from './errors'
import {
  acceptGoldens,
  checkAccept,
  fetchGoldens,
  type GoldenOs,
  type GoldenStore,
  goldenVariant,
  osMajorOf,
  pinsFor,
  readSuite,
  scenarioPrefix,
  stageOf
} from './goldens'
import {
  type AppKind,
  type Handoff,
  type NormalizedNeeds,
  type PushMode,
  pushModeOf,
  readNeeds,
  scenarioOf,
  type StackHandle,
  type SurfaceName
} from './harness'
import type { Loaded } from './load'
import { MasonWatch, outageOf } from './masonOutage'
import {
  allMatchesExcluded,
  excludedSet,
  type Held,
  isPhysical,
  procureDevice,
  type Timers
} from './mesh'
import { hide } from './redact'
import { noStackKeys, type StackApiKeys, type UpOptions } from './stacks/pool'
import { type ControlClient, restoreWorlds } from './stacks/restore'

export type SetupPhase =
  | 'cli'
  | 'build'
  | 'stack'
  | 'restore'
  | 'lease'
  | AppPhase
  | 'handoff'

export interface RunOptions {
  file: string
  scenario?: string
  surface?: string
  /** A stack id (its handle read off the caller's own machine), or a handle file. */
  stack?: string
  withs: string[]
  excludeDevices: string[]
  acceptGoldens: string[]
  runDir?: string
  /** App kind → app id, over the settings' `apps`. */
  apps: Record<string, string>
  /** `--production`: the production app's build, not the develop app's. */
  production?: boolean
}

/** The signals a run cleans up after: Ctrl-C, and a job's time limit. */
export type RunSignal = 'SIGINT' | 'SIGTERM'

/** The shell's exit code for a process a signal ended: 128 plus its number. */
export const SIGNAL_EXIT_CODES: Record<RunSignal, number> = {
  SIGINT: 130,
  SIGTERM: 143
}

/**
 * How long after a signal the same signal again counts as that one. A Ctrl-C
 * reaches the whole foreground process group, and `npm run` forwards the
 * SIGINT it got to the runner too, so one keypress arrives twice within
 * milliseconds.
 */
export const SIGNAL_ECHO_MS = 1000

/** Where a run listens for signals, and how it exits after one (`process`'s by default). */
export interface RunSignals {
  on: (signal: RunSignal, handler: () => void) => void
  off: (signal: RunSignal, handler: () => void) => void
  exit: (code: number) => void
}

const PROCESS_SIGNALS: RunSignals = {
  on: (signal, handler) => {
    process.on(signal, handler)
  },
  off: (signal, handler) => {
    process.off(signal, handler)
  },
  exit: code => {
    process.exit(code)
  }
}

/** What a run hands its stack's bring-up, so a signal can end it (pool.ts `UpOptions`). */
export type StackUpOptions = Pick<UpOptions, 'onId' | 'signal'>

export interface RunDeps {
  config: RunnerConfig
  say: (line: string) => void
  now: () => Date
  sleep: (ms: number) => Promise<void>
  clock?: () => number
  timers?: Timers
  load: (file: string) => Loaded
  /**
   * Resolves the work target and fetches the testing secrets the run needs
   * with the tester key (testingSecrets.ts `neededSecrets`), the spec's
   * declared ones among them; a missing one blocks. Answers the declared
   * secrets by name. `goldens` is true when the scenario has pinned goldens
   * or the run accepts some; `stack` is `up` when the run brings its own;
   * `push` is the scenario's stack's push mode (`deliver` needs the
   * Firebase key when the run brings its stack).
   */
  checkKeys: (needs: {
    goldens: boolean
    stack: 'up' | 'reuse'
    specSecrets: string[]
    push?: PushMode
  }) => Promise<Record<string, string>>
  /** The run's devices client, its Mason home in the run directory. */
  devices: (runDir: string) => DevicesClient
  build: (
    withs: string[],
    checkout: string,
    options?: { production?: boolean }
  ) => Promise<BuildAnswer>
  stackUp: (
    checkout: string,
    withs: string[],
    push?: PushMode,
    options?: StackUpOptions
  ) => Promise<{ id: string; handle: StackHandle; apiKeys?: StackApiKeys }>
  /** Takes a stack down; one with nothing left (or made yet) is down already. */
  stackDown: (id: string) => Promise<void>
  /**
   * The harness's handle of a stack id or handle file: its four fields,
   * and `push` on a delivering stack; with the stack's own key pairs beside
   * them when the file or machine holds them, which never reach the harness.
   */
  readStack: (ref: string) => Promise<StackHandle & { apiKeys?: StackApiKeys }>
  control: (handle: StackHandle) => ControlClient
  goldens: () => Promise<GoldenStore>
  download: (buildId: number, path: string) => Promise<void>
  /** Builds the checkout's CLI (edgeCli.ts), for a spec that declares `cli: true`. */
  edgeCli: (checkout: string) => Promise<EdgeCli>
  containment?: Containment
  /** Where the run listens for SIGINT and SIGTERM (`process`, by default). */
  signals?: RunSignals
}

export interface RunnerRecord {
  /** Role → the device, its lease, its class and its OS (`ios26`). */
  devices: Record<
    string,
    { id: string; lease: string; class: string; os?: string }
  >
  setupFailed?: { phase: SetupPhase; role?: string; device?: string }
  masonOutage?: { code: string; call: string; during: string }
  accepted?: string[]
  /** App kind → the app id the run used (appIdsOf: --app, the settings' apps, else the build's bundle id). */
  apps?: Partial<Record<AppKind, string>>
  runDir: string
}

export interface RunAnswer {
  status: RunStatus
  exitCode: number
  runDir: string
  reason?: string
}

const SURFACE_PLATFORM: Record<string, Platform> = {
  'ios-app': 'ios',
  'android-app': 'android'
}

const stamp = (date: Date): string =>
  date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)

/** The platform each app kind's build is for. */
const KIND_PLATFORM: Record<AppKind, Platform> = {
  'edge-ios': 'ios',
  'edge-android': 'android'
}

/**
 * Each app's id: `--app`, else the settings' `apps`, else the bundle id
 * Mason recorded on the build of that app's platform. A build with none
 * blocks, naming it. An override that names another app than the one Mason
 * recorded blocks too: it would attach, clear and link an app the build did
 * not install (the develop app's build, say, with `co.edgesecure.app`).
 */
export function appIdsOf(
  kinds: readonly string[],
  build: Pick<BuildAnswer, 'builds'>,
  given: Record<string, string>,
  settings: Record<string, string>
): Partial<Record<AppKind, string>> {
  const apps: Partial<Record<AppKind, string>> = {}
  for (const kind of kinds) {
    const platform = KIND_PLATFORM[kind as AppKind]
    const record = platform == null ? undefined : build.builds[platform]
    const recorded =
      record?.bundleId == null || record.bundleId === ''
        ? undefined
        : record.bundleId
    const override = given[kind] ?? settings[kind]
    if (
      record != null &&
      recorded != null &&
      override != null &&
      override !== recorded
    ) {
      const named =
        given[kind] != null
          ? `--app ${kind}=${override}`
          : `the settings' apps.${kind} (${override})`
      throw new Blocked(
        `${named} names another app than Mason's ${platform} build ${record.id}, which is ${recorded}: drop it, or add or drop --production`
      )
    }
    const id = override ?? recorded
    if (id == null)
      throw new Blocked(
        record == null
          ? `no app id for ${kind}: pass --app ${kind}=<id>`
          : `no app id for ${kind}: Mason's ${platform} build ${record.id} records no bundle id; pass --app ${kind}=<id>`
      )
    apps[kind as AppKind] = id
  }
  return apps
}

/** The surface: the named one, else the first whose every class the target lists. */
export function pickSurface(
  needs: NormalizedNeeds,
  listedClasses: Set<string>,
  named?: string
): NormalizedNeeds['surfaces'][number] {
  if (named != null) {
    const found = needs.surfaces.find(surface => surface.surface === named)
    if (found == null)
      throw new Blocked(
        `the spec has no surface ${named}; it has ${needs.surfaces
          .map(surface => surface.surface)
          .join(', ')}`
      )
    return found
  }
  const found = needs.surfaces.find(surface =>
    surface.roles.every(role => listedClasses.has(role.class))
  )
  if (found == null)
    throw new Blocked(
      `the devices target lists no device for any surface (${needs.surfaces
        .map(
          surface =>
            `${surface.surface}: ${surface.roles
              .map(role => role.class)
              .join(', ')}`
        )
        .join('; ')})`
    )
  return found
}

/** Reads a run's result.json, or undefined. */
function readResult(runDir: string): any {
  const file = join(runDir, 'result.json')
  if (!existsSync(file)) return undefined
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    return undefined
  }
}

/**
 * Every string in a value with each remembered secret hidden, before it is
 * written as JSON (whose escaping could otherwise hide a secret from a text
 * search: a quote or a backslash in it).
 */
export function hideValues(value: unknown): unknown {
  if (typeof value === 'string') return hide(value)
  if (Array.isArray(value)) return value.map(hideValues)
  if (value != null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, hideValues(item)])
    )
  return value
}

/** Writes result.json with every remembered secret hidden. */
function writeResult(runDir: string, result: unknown): void {
  mkdirSync(runDir, { recursive: true })
  writeFileSync(
    join(runDir, 'result.json'),
    `${hide(JSON.stringify(hideValues(result), null, 2))}\n`
  )
}

/** The statuses whose candidates `--accept-goldens` takes. */
const ACCEPTING: RunStatus[] = ['passed', 'unbaselined', 'needs-review']

/**
 * Whether a failed run failed only on golden layers: the harness's own
 * end-of-run verdict (`failed: <checkpoints>`), and every failed
 * checkpoint's problems golden ones.
 */
export function failedOnlyOnGoldens(result: any): boolean {
  if (result?.status !== 'failed') return false
  if (!String(result?.reason ?? '').startsWith('failed: ')) return false
  const failed = (
    Array.isArray(result?.checkpoints) ? result.checkpoints : []
  ).filter((row: any) => row?.status === 'failed')
  return (
    failed.length > 0 &&
    failed.every(
      (row: any) =>
        Array.isArray(row.problems) &&
        row.problems.length > 0 &&
        row.problems.every((problem: unknown) =>
          String(problem).startsWith('golden ')
        )
    )
  )
}

/** Runs one scenario; answers its status and exit code. Never throws. */
export async function runTest(
  deps: RunDeps,
  options: RunOptions
): Promise<RunAnswer> {
  const { config, say } = deps
  const started = deps.now()
  const runner: RunnerRecord = { devices: {}, runDir: '' }
  const held: Held[] = []
  // The stack the run brings up: its id, known before its machine is made,
  // and its bring-up, which a signal can find still in flight.
  let stackId: string | undefined
  let bringUp: Promise<unknown> | undefined
  let phase: SetupPhase | undefined
  let phaseRole: string | undefined
  let phaseDevice: string | undefined
  let client: DevicesClient | undefined
  let watch: MasonWatch | undefined
  let label: string | undefined
  const partial: Record<string, unknown> = {}
  // Aborted by a signal, with the reason the run ends with. Every phase
  // starts through `stopIfInterrupted`, so none starts after one:
  const interrupt = new AbortController()
  const stopIfInterrupted = (): void => {
    if (interrupt.signal.aborted) throw interrupt.signal.reason
  }
  const setPhase = (next: SetupPhase, role?: string, device?: string): void => {
    stopIfInterrupted()
    phase = next
    phaseRole = role
    phaseDevice = device
    if (watch != null) watch.during = next
  }

  // Step 11, the releases and the stack, which the run's `finally` runs,
  // and which a SIGINT (Ctrl-C) or SIGTERM (a job's time limit) runs too:
  // without it the phones would stay leased for leaseSeconds, and a stack
  // the run brought up would stay up until its TTL. A stack still coming up
  // when a signal arrives goes too: the signal ends the bring-up (`up` then
  // makes no machine and takes down what it made), and the stack is taken
  // down by its id once that has settled. It runs once either way.
  const cleanUp = async (): Promise<void> => {
    for (const device of [...held].reverse()) {
      const lease = device.handle.lease.id
      // The release of a lease that was over already resolves like any other,
      // so the log has to say that the phone was lost before the end:
      const ended = watch?.client.leaseOf(device.device.id) !== lease
      try {
        await device.release()
        say(
          ended
            ? `the lease ${lease} on ${device.device.id} had already ended`
            : `released ${device.device.id} (lease ${lease})`
        )
      } catch (error) {
        say(
          `could not release ${device.device.id}: ${(error as Error).message}`
        )
      }
    }
    // A lease granted under an outage whose answer never came back is
    // still this run's, by its label: let it go too.
    if (watch != null && label != null) {
      let live: Lease[] | undefined
      for (let tries = 0; live == null && tries < 2; tries++) {
        try {
          live = await watch.client.leases()
        } catch (error) {
          // The watch has ridden an outage out already, so it is not asked
          // again after one:
          const last = tries > 0 || outageOf(error) != null
          say(
            `could not list this run's leases${
              last ? '' : ' (trying once more)'
            }: ${(error as Error).message}`
          )
          if (last) break
        }
      }
      const ours = (live ?? []).filter(
        lease =>
          lease.label === label &&
          String(lease.holder ?? '').startsWith('key:') &&
          !held.some(device => device.handle.lease.id === lease.id)
      )
      for (const lease of ours) {
        try {
          await watch.client.release(lease.id)
          say(
            `released ${lease.device} (lease ${lease.id}, granted to this run without its answer reaching it)`
          )
        } catch (error) {
          say(
            `could not release ${lease.device} (lease ${lease.id}): ${
              (error as Error).message
            }`
          )
        }
      }
    }
    // The client last: it would release a lease it still holds, too.
    await client?.close().catch((error: unknown) => {
      say(`the Mason client did not close: ${errorMessage(error)}`)
    })
    // No id yet means no machine, and none to come: a bring-up a signal
    // ended makes nothing.
    if (stackId != null) {
      await bringUp?.catch(() => undefined)
      try {
        await deps.stackDown(stackId)
        say(`stack ${stackId} is down`)
      } catch (error) {
        say(`could not take down ${stackId}: ${(error as Error).message}`)
      }
    }
  }
  let cleaning: Promise<void> | undefined
  const cleanUpOnce = async (): Promise<void> => {
    cleaning ??= cleanUp()
    await cleaning
  }
  let runDir = options.runDir ?? ''
  let status: RunStatus = 'harness-error'
  let reason: string | undefined
  let result: any
  let answer: RunAnswer | undefined
  // Settles the run's status and reason and writes its result.json. A signal
  // writes it before it exits, and the run's own end may then write it again.
  const finish = (): RunAnswer => {
    const outage = watch?.outage()
    if (outage != null) {
      runner.masonOutage = outage
      status = 'harness-error'
      reason = watch?.reason(reason)
    }
    // A devices call met a block mid-run (a refused key, say):
    if (watch?.refused != null && status !== 'blocked') {
      status = 'blocked'
      reason = watch.refused
    }
    // A signal ended the run. Whatever broke after it (a released lease, the
    // closed client) is its doing, not a fault of the bench's or a phase's:
    if (interrupt.signal.aborted) {
      status = 'harness-error'
      reason = errorMessage(interrupt.signal.reason)
      delete runner.setupFailed
    }
    if (reason != null) reason = hide(reason)
    if (runDir !== '') {
      const merged = {
        ...(result ?? {
          ...partial,
          startedAt: started.toISOString(),
          durationMs: deps.now().getTime() - started.getTime()
        }),
        status,
        ...(reason == null ? {} : { reason }),
        runner
      }
      writeResult(runDir, merged)
    }
    if (answer == null) say(`${status}${reason == null ? '' : `: ${reason}`}`)
    answer = { status, exitCode: EXIT_CODES[status], runDir, reason }
    return answer
  }

  // A signal runs the cleanup, waiting for one already running, writes the
  // result, and then exits with the shell's code for it; a second signal
  // writes the result and exits at once. The same signal within
  // SIGNAL_ECHO_MS of the first is that one delivered twice (by the terminal
  // and by npm), and is ignored. The handlers come off when the run ends by
  // itself.
  const signals = deps.signals ?? PROCESS_SIGNALS
  let first: { signal: RunSignal; at: number } | undefined
  let exiting: Promise<void> | undefined
  const onSignal = (signal: RunSignal): void => {
    const code = SIGNAL_EXIT_CODES[signal]
    const at = deps.now().getTime()
    if (first != null) {
      if (signal === first.signal && at - first.at < SIGNAL_ECHO_MS) return
      say(`${signal} again: exiting without waiting for the cleanup`)
      try {
        finish()
      } finally {
        signals.exit(code)
      }
      return
    }
    first = { signal, at }
    interrupt.abort(new HarnessFault(`interrupted by ${signal}`))
    say(`${signal}: releasing this run's leases and its stack, then exiting`)
    exiting = cleanUpOnce()
      .catch((error: unknown) => {
        say(`the cleanup after ${signal} failed: ${errorMessage(error)}`)
      })
      .then(() => {
        finish()
      })
      .catch((error: unknown) => {
        say(`could not write the run's result: ${errorMessage(error)}`)
      })
      .finally(() => {
        signals.exit(code)
      })
  }
  const onSigint = (): void => {
    onSignal('SIGINT')
  }
  const onSigterm = (): void => {
    onSignal('SIGTERM')
  }
  signals.on('SIGINT', onSigint)
  signals.on('SIGTERM', onSigterm)

  try {
    // 1. The test and its harness:
    const loaded = deps.load(options.file)
    const { spec, harness, checkout } = loaded
    const scenario = scenarioOf(spec, options.scenario)
    const runId = `${stamp(started)}-${randomBytes(2).toString('hex')}`
    label = `edge-e2e ${runId}`
    // Every lock and claim this process takes (the module cache's clones,
    // composition and pack claims, build downloads) names this run:
    setLockRunId(runId)
    runDir =
      options.runDir ??
      join(
        config.runsDir,
        `${spec.id.replace(/[^A-Za-z0-9_-]+/g, '_')}-${scenario}-${runId}`
      )
    runner.runDir = runDir
    mkdirSync(runDir, { recursive: true })
    Object.assign(partial, { spec: spec.id, scenario })
    say(`run ${spec.id}#${scenario} in ${runDir}`)

    // 2–3. The needs, the keys, the surface and the secrets:
    const needs = readNeeds(harness, spec)
    const push = pushModeOf(needs, scenario)
    const suite = readSuite(checkout)
    const prefix = scenarioPrefix(spec.id, scenario)
    client = deps.devices(runDir)
    watch = new MasonWatch(client, {
      say,
      sleep: deps.sleep,
      clock: deps.clock
    })
    const { client: devices, mason, edgeDevice } = watch
    // One listing (a safe call: it rides an outage) serves the surface
    // choice and the device pre-check below:
    stopIfInterrupted()
    const listing = await devices.list()
    const listed = new Set<string>()
    for (const device of listing) {
      const own = capabilitiesOf(device)
      if (own != null) listed.add(own.class)
    }
    const surface = pickSurface(needs, listed, options.surface)
    // The keys and the testing secrets, the spec's declared ones included
    // (the testing bucket's matters when the chosen surface's classes have
    // pinned goldens or the run accepts some):
    stopIfInterrupted()
    const declared = await deps.checkKeys({
      goldens:
        options.acceptGoldens.length > 0 ||
        pinsFor(
          checkout,
          suite,
          prefix,
          surface.roles.map(role => role.class)
        ).length > 0,
      stack: options.stack != null ? 'reuse' : 'up',
      specSecrets: needs.secrets,
      push
    })
    const platform = SURFACE_PLATFORM[surface.surface]
    partial.surface = surface.surface
    const secrets: Record<string, string> = {}
    for (const name of needs.secrets) {
      const value = declared[name]
      if (value == null)
        throw new Blocked(
          `the spec declares the secret ${name}, which the testing secrets' Mason project does not hold`
        )
      secrets[name] = value
    }
    for (const role of surface.roles) {
      if (platformOf(role.class) !== platform)
        throw new Blocked(
          `role ${role.role}'s class ${role.class} does not run on ${surface.surface}`
        )
    }
    // The device pre-check, before any build or stack: a role with no
    // physical match at all, or whose every match is excluded, blocks now.
    // A match that is only busy does not: procurement waits for it.
    const excluded = excludedSet(config.excludeDevices, options.excludeDevices)
    for (const role of surface.roles) {
      setPhase('lease', role.role)
      const need = { class: role.class, features: role.features }
      if (!listing.some(device => isPhysical(device) && matches(device, need)))
        throw new Blocked(`no ${describeNeed(need)} on ${devices.name}`)
      const excludedMatches = allMatchesExcluded(listing, need, excluded)
      if (excludedMatches != null)
        throw new Blocked(
          `no physical ${describeNeed(
            need
          )} that is not excluded (excluded: ${excludedMatches.join(', ')})`
        )
    }
    phase = undefined
    // A stack taken with --stack is read now, before any build: a scenario
    // on a stack of the other push mode would wait for a push the stack
    // never captures, or never sends:
    // Its own key pairs stay here, out of the harness's handle; a spec that
    // calls ctx.cli needs its cli pair, which a stack from before stacks
    // made their own does not have:
    let stackKeys: StackApiKeys | undefined
    const takeStack = async (ref: string): Promise<StackHandle> => {
      const { apiKeys, ...given } = await deps.readStack(ref)
      if (needs.cli === true && apiKeys == null)
        throw new Blocked(noStackKeys(given.name))
      stackKeys = apiKeys
      const mode: PushMode = given.push === 'deliver' ? 'deliver' : 'capture'
      if (mode !== push)
        throw new Blocked(
          push === 'deliver'
            ? `${spec.id}#${scenario} needs a stack that delivers pushes; ${given.name} is capture-only (bring one up with stack up --push deliver)`
            : `${spec.id}#${scenario} needs a capture-only stack; ${given.name} delivers pushes through Firebase (bring one up with stack up, without --push deliver)`
        )
      return given
    }
    if (options.stack != null) {
      setPhase('stack')
      await takeStack(options.stack)
      phase = undefined
    }

    // A production run is checked against the stage's goldens, which the
    // develop app draws; it never rewrites them:
    if (options.production === true && options.acceptGoldens.length > 0)
      throw new Blocked(
        `--accept-goldens is refused with --production: a stage's goldens are the develop app's`
      )

    // The checkout's own CLI, for a spec that calls ctx.cli, before anything
    // is procured: a CLI that does not build costs no build, stack or lease.
    let edgeCli: EdgeCli | undefined
    if (needs.cli === true) {
      setPhase('cli')
      edgeCli = await deps.edgeCli(checkout)
      phase = undefined
    }

    // 4. The composition's build, and the app ids from it:
    setPhase('build')
    const build = await deps.build(options.withs, checkout, {
      production: options.production === true
    })
    const platformBuild = build.builds[platform]
    partial.composition = compositionOf(build)
    partial.build = {
      masonRunId: build.run,
      buildId: String(platformBuild.id),
      branch: build.branch
    }
    const stage = stageOf(build.composition.gui.ref)
    checkAccept(stage, options.acceptGoldens)
    const apps = appIdsOf(surface.apps, build, options.apps, config.apps)
    const appId = apps[surface.apps[0] as AppKind]!
    runner.apps = apps
    for (const [kind, id] of Object.entries(apps)) say(`app ${kind}: ${id}`)

    // 5. The stack:
    setPhase('stack')
    let stack: StackHandle
    if (options.stack != null) {
      // Read again after the build, so a stack that expired, was reaped or
      // was taken down meanwhile blocks here, naming it:
      stack = await takeStack(options.stack)
      say(`stack: ${stack.name} (taken, not brought up)`)
    } else {
      const coming = deps.stackUp(checkout, options.withs, push, {
        onId: id => {
          stackId = id
        },
        signal: interrupt.signal
      })
      bringUp = coming
      const up = await coming
      stackId = up.id
      stack = up.handle
      stackKeys = up.apiKeys
      say(`stack: ${stack.name} (${up.id})`)
    }
    partial.stack = { name: stack.name, commits: stack.commits }

    // 6. The fixtures:
    setPhase('restore')
    const fixtures: Record<string, string> = {}
    await restoreWorlds(deps.control(stack), needs.fixtures, say)
    for (const world of needs.fixtures)
      fixtures[world] = join(checkout, 'e2e', 'fixtures', 'worlds', world)

    // 7. The goldens' store; the pinned images come once the devices are
    // leased, since a golden is per class and OS major:
    const classes = surface.roles.map(role => role.class)
    const goldensIn = join(runDir, 'goldens-in')
    mkdirSync(goldensIn, { recursive: true })
    const needStore =
      options.acceptGoldens.length > 0 ||
      pinsFor(checkout, suite, prefix, classes).length > 0
    const store = needStore ? await deps.goldens() : undefined

    // 8. Lease, install and point:
    const taken = new Set<string>()
    const file = await (async () => {
      setPhase('installApp')
      return await localBuild(
        { buildsDir: config.buildsDir, download: deps.download, say },
        { id: platformBuild.id, platform }
      )
    })()
    const handoffDevices: Handoff['devices'] = {}
    const variants: string[] = []
    const leased: Array<{ role: string; device: Held }> = []
    for (const role of surface.roles) {
      setPhase('lease', role.role)
      const device = await procureDevice(
        mason,
        { class: role.class, features: role.features },
        {
          target: devices.name,
          ttlSec: config.leaseSeconds,
          holder: label,
          role: role.role,
          excluded,
          taken,
          timers: deps.timers,
          say,
          wait: {
            minutes: config.deviceWaitMinutes,
            sleep: deps.sleep,
            clock: deps.clock
          }
        }
      )
      held.push(device)
      taken.add(device.device.id)
      runner.devices[role.role] = {
        id: device.device.id,
        lease: device.handle.lease.id,
        class: role.class
      }
      // The OS the device runs (Mason's platform and the major of its
      // osVersion): the harness takes it on every role, and forms golden
      // keys from it, so a device that reports none blocks.
      const os = (device.device.platform ?? platform) as GoldenOs
      const osMajor = osMajorOf(device.device.osVersion)
      if (osMajor == null)
        throw new Blocked(
          `${device.device.id} reports no OS version; the harness needs each role's OS (and its goldens' keys, <class>-<os><major>, need it too)`
        )
      handoffDevices[role.role] = {
        id: device.device.id,
        deviceClass: role.class,
        lease: device.handle.lease.id,
        os,
        osMajor,
        attach: {}
      }
      runner.devices[role.role].os = `${os}${osMajor}`
      variants.push(goldenVariant(role.class, os, osMajor))
      say(
        `${role.role}: leased ${device.device.id} (lease ${device.handle.lease.id}, "edge-e2e ${runId}")`
      )
      leased.push({ role: role.role, device })
    }

    // The leased devices' pinned goldens, now their OS is known:
    stopIfInterrupted()
    phase = undefined
    if (store != null)
      await fetchGoldens(store, {
        checkout,
        suite,
        stage,
        prefix,
        variants,
        dir: goldensIn,
        say
      })

    for (const { role: roleName, device } of leased) {
      const ctx = {
        devices,
        buildsDir: config.buildsDir,
        download: deps.download,
        say,
        onStep: (next: AppPhase) => {
          setPhase(next, roleName, device.device.id)
        }
      }
      await installBuild(ctx, device.device.id, file, { appId })
      // The harness's attach names what was installed, as the setup's does:
      handoffDevices[roleName].attach = devices.attachOptionsOf(
        device.device.id,
        platform
      )
      await pointAtStack(ctx, {
        deviceId: device.device.id,
        platform,
        appId,
        stackName: stack.name
      })
    }

    // 9. The handoff and the scenario:
    setPhase('handoff')
    const handoff: Handoff = {
      devices: handoffDevices,
      apps,
      stack,
      composition: partial.composition as Record<string, string>,
      fixtures,
      build: partial.build as Handoff['build'],
      surface: surface.surface as SurfaceName,
      ...(needs.secrets.length === 0 ? {} : { secrets }),
      goldens: { dir: goldensIn, stage },
      runDir
    }
    const problem = harness.handoffProblem(spec, scenario, handoff)
    if (problem != null) throw new Blocked(problem)
    phase = undefined
    // The CLI's session, before the scenario's containment: a session that
    // cannot be set up (its home, the bundle's copy or cli.log) is a setup
    // failure, reported where it happened.
    let cliSession: CliSession | undefined
    if (edgeCli != null) {
      setPhase('cli')
      // Each session signs with the stack's own cli pair:
      if (stackKeys == null) throw new Blocked(noStackKeys(stack.name))
      cliSession = edgeCli.open({
        stackName: stack.name,
        runDir,
        key: stackKeys.cli
      })
      phase = undefined
    }
    stopIfInterrupted()
    watch.startScenario()
    let containment: Containment
    let uninstall: () => void
    try {
      containment = deps.containment ?? new Containment({ say })
      uninstall = containment.install()
    } catch (error) {
      // The session's home and bundle copy hold keys, and its engine keeps
      // a signed-in account syncing: closed here, not left to the next
      // run's reaping.
      await cliSession?.close().catch((closeError: unknown) => {
        say(`the CLI session did not close: ${errorMessage(closeError)}`)
      })
      throw error
    }
    try {
      await containment.within(runId, async () => {
        await containment.guard(
          harness.runScenario(
            spec,
            scenario,
            handoff,
            {
              mason,
              edgeDevice,
              ...(cliSession == null ? {} : { cli: cliSession })
            },
            { log: say }
          )
        )
      })
    } catch (error) {
      reason = (error as Error)?.message ?? String(error)
      say(`the scenario stopped: ${reason}`)
    } finally {
      result = readResult(runDir)
      // Before the containment goes: closing waits for the scenario's call
      // in flight, which resumes the scenario, so a stray error it throws
      // then is still contained.
      await cliSession?.close().catch((error: unknown) => {
        say(`the CLI session did not close: ${errorMessage(error)}`)
      })
      uninstall()
    }
    status =
      reason == null && isRunStatus(result?.status)
        ? result.status
        : 'harness-error'
    reason = reason ?? result?.reason
    for (const line of resultLines(result)) say(line)
    stopIfInterrupted()

    // 10. Accepting goldens:
    // Not after a Mason outage in the scenario or a refused key: the
    // candidates may be partial, and the status is about to change.
    const accepting =
      (ACCEPTING.includes(status) || failedOnlyOnGoldens(result)) &&
      watch.escaped == null &&
      watch.refused == null
    if (options.acceptGoldens.length > 0 && store != null && !accepting)
      say(
        `not accepting goldens: the run is ${status}, not only on golden layers`
      )
    if (options.acceptGoldens.length > 0 && store != null && accepting) {
      watch.during = 'accept'
      const accepted = await acceptGoldens(store, {
        checkout,
        suite,
        stage,
        prefix,
        variants,
        runDir,
        accept: options.acceptGoldens,
        say
      })
      runner.accepted = accepted.map(row => row.goldenKey)
    }
  } catch (error) {
    status = statusOf(error)
    // A setup step that broke is the runner's or the bench's, not the app's:
    if (status === 'failed') status = 'harness-error'
    reason = (error as Error)?.message ?? String(error)
    if (phase != null)
      runner.setupFailed = {
        phase,
        ...(phaseRole == null ? {} : { role: phaseRole }),
        ...(phaseDevice == null ? {} : { device: phaseDevice })
      }
    say(`${status}: ${reason}`)
  } finally {
    // 11. Releases in reverse order, then the stack, once, whether the run
    // ends here or a signal ended it first. After a signal the process exits
    // with the signal's code, so the run does not end before it:
    await cleanUpOnce()
    await exiting
    signals.off('SIGINT', onSigint)
    signals.off('SIGTERM', onSigterm)
  }

  return finish()
}

/** The composition as result.json records it: module → commit or version. */
export function compositionOf(build: BuildAnswer): Record<string, string> {
  const out: Record<string, string> = {
    'edge-react-gui': build.composition.gui.commit
  }
  for (const module of build.composition.modules)
    out[module.module] =
      module.commit ?? `${NPM_PIN}${module.registry?.version ?? module.ref}`
  return out
}

/** One line per checkpoint (its layers) and per media file of a harness's result.json. */
export function resultLines(result: any): string[] {
  const lines: string[] = []
  for (const checkpoint of Array.isArray(result?.checkpoints)
    ? result.checkpoints
    : []) {
    const layers = checkpoint.layers ?? {}
    const parts = [
      `invariants ${String(layers.invariants)}`,
      `expect ${String(layers.expect)}`
    ]
    if (layers.golden != null)
      parts.push(
        `golden ${String(layers.golden.verdict)}${
          typeof layers.golden.differingPercent === 'number'
            ? ` (${String(
                layers.golden.differingPercent
              )}% differ, max ${String(layers.golden.maxDifferingPercent)}%)`
            : ''
        }`
      )
    if (layers.ai != null)
      parts.push(
        `ai ${String(layers.ai.answer)} (${String(layers.ai.model)}, $${String(
          layers.ai.costUsd
        )})`
      )
    lines.push(
      `checkpoint ${String(checkpoint.id)}: ${String(
        checkpoint.status
      )} — ${parts.join(', ')}`
    )
  }
  for (const media of Array.isArray(result?.media) ? result.media : [])
    lines.push(
      `media ${String(media.name)}: ${String(media.verdict)}${
        media.file == null ? '' : ` ${String(media.file)}`
      }`
    )
  return lines
}
