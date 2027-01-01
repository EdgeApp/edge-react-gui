// `run`: one scenario of one GUI test file on leased phones, against a
// stack, in eleven steps:
//
//   1. load the test file and the harness, and check the harness version;
//      a spec on a secret world, or one that takes a standing key, that
//      spends or reaches keys (lint.ts's `lintSecretSpends` and
//      `lintStandingSpends`) blocks;
//   2. read the needs and pick the surface (`--surface`, else the first with
//      a phone listed for each role whose model models.json names, held, free
//      or excluded, else the first whose classes the devices target lists);
//   3. check the work target and fetch the testing secrets the run needs
//      from Mason (the spec's declared ones included) before anything is
//      procured; a missing one blocks, naming it, and so does a malformed
//      PUSH_FIREBASE_ADMIN for a delivering stack the run brings up. A
//      `--stack` handle is read here too, and refused when its push mode is
//      not the one the scenario's `stackOptions` ask for. A secret world
//      (secretWorlds.ts) is fetched here, into memory only, and a wrong hash
//      blocks;
//   4. look up each build that is another commit's (namedBuilds.ts), which
//      blocks when Mason has none, before the CLI or any build is made; then
//      resolve the composition and build it (the builds server), or only
//      resolve it when no build is the run's own. Each app's id is the first
//      build's (appIdsOf); a missing one, or an override naming another app
//      than the build's, blocks. With several builds, each one's file is
//      checked against the first one's, and a pair no phone takes blocks;
//   5. bring up the stack with the composition's servers, or read the
//      `--stack` handle again (the build can take until its timeout, and
//      the stack can go meanwhile) and check its push mode once more;
//   6. restore the declared fixtures through the control server;
//   7. lease each role's device, noting its `model`, `os` and `osMajor` for the
//      handoff and its goldens;
//   8. fetch the pins for each leased device's model and OS major into
//      `<runDir>/goldens-in/`, then install the first build and point it at
//      the stack (apps.ts);
//   9. build the Handoff and call `runScenario(spec, scenario, handoff,
//      { mason, edgeDevice })` inside its own containment scope;
//  10. with `--accept-goldens`, accept the named checkpoints' candidates
//      into the run's stage and rewrite their pins in the GUI checkout;
//  11. in `finally`, release every lease in reverse order and take down a
//      stack the run brought up; a SIGHUP, SIGINT or SIGTERM does the same
//      first, once, and then exits 129, 130 or 143.
//
// A lane (lanes.ts) calls this once per scenario with the phone its scenarios
// share (`RunOptions.phone`). The phone is leased once, and the app installed
// by the first scenario whose install succeeds, and again by one whose build is
// not the one the phone has, or after a `clearState` that broke; a scenario
// that finds it installed stops it before step 6. The lane releases the phone
// itself, and its scenarios listen for no signal: what a SIGINT or SIGTERM
// would let go is the lane's.
//
// `runScenario` writes `result.json`; the run then merges its own `runner`
// object into it (`devices`, `apps`, `setupFailed`, `masonOutage`). When
// setup fails before `runScenario`, the run writes `result.json` itself.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import { errorMessage } from '../../src/util/errorMessage'
import { NPM_PIN } from '../core/composition'
import type { InstalledBuild } from '../core/context'
import { type EdgeE2eSpec, FIRST_BUILD, RUN_BUILD } from '../core/e2eSpec'
import { lintSecretSpends, lintStandingSpends } from '../core/lint'
import type { GoldenRecord } from '../core/result'
import { isSecretWorld } from '../core/worlds'
import type { WorldFiles } from '../stack/world'
import {
  type AppPhase,
  clearApp,
  hideKeys,
  installBuild,
  type InstalledApp,
  keyMayShow,
  localBuild,
  pointAtStack,
  stopApp
} from './apps'
import {
  capabilitiesOf,
  describeNeed,
  matches,
  platformOf
} from './capabilities'
import type { BuildAnswer } from './compositions/build/compose'
import {
  DEVELOP_APP,
  type MasonBuild,
  type Platform,
  PRODUCTION_APP
} from './compositions/build/mason'
import {
  type Composition,
  GUI,
  MODULES,
  parseWiths
} from './compositions/compositions'
import { setLockRunId } from './compositions/dirLock'
import type { RunnerConfig } from './config'
import { Containment, settles } from './contain'
import type { DevicesClient, Lease, ListedDevice } from './devices'
import type { CliSession, EdgeCli } from './edgeCli'
import {
  Blocked,
  EXIT_CODES,
  HarnessFault,
  isRunStatus,
  type RunStatus,
  setupStatusOf
} from './errors'
import { type LaneAccount, makeFreshAccounts } from './freshAccount'
import {
  acceptGoldens,
  checkAccept,
  fetchGoldens,
  type GoldenOs,
  type GoldenStore,
  goldenVariant,
  modelNameOf,
  osMajorOf,
  pinsFor,
  readSuite,
  scenarioPrefix,
  stageOf
} from './goldens'
import {
  type AppKind,
  type Handoff,
  needsNoCaptures,
  type NormalizedNeeds,
  type PushMode,
  pushModeOf,
  readNeeds,
  scenarioOf,
  type StackHandle,
  type SurfaceName
} from './harness'
import type { Loaded } from './load'
import { MasonWatch, outageOf, spanOf } from './masonOutage'
import {
  allMatchesExcluded,
  excludedSet,
  type Held,
  isPhysical,
  procureDevice,
  splitMatches,
  type Timers
} from './mesh'
import {
  chosenBuilds,
  installedOf,
  installOverProblem,
  makeInstalls,
  type NamedBuild,
  readNamed,
  recordOf
} from './namedBuilds'
import {
  findRunKeys,
  makeOneRunKeys,
  makeOneRunSeed,
  type OneRunKeys
} from './oneRun'
import { makePhotoLibrary, type PhotoLibrary, type PhotoPhone } from './photos'
import { hide } from './redact'
import type { WorldStore } from './secretWorlds'
import { NEVER_INTERRUPTED, onInterrupt, type RunSignals } from './signals'
import type { NonceClient, NonceTerms } from './spendReaders'
import { stackSuffix, stampOf } from './stacks/names'
import { noStackKeys, type StackApiKeys, type UpOptions } from './stacks/pool'
import { type ControlClient, restoreWorlds } from './stacks/restore'
import { makeStandingKeys } from './standingKeys'

export type SetupPhase =
  | 'cli'
  | 'build'
  | 'stack'
  | 'stopApp'
  | 'restore'
  | 'lease'
  | AppPhase
  | 'handoff'

/**
 * How long a lane waits for what a stray error ended, a scenario or one of
 * the lane's own steps, to stop running: longer than a device call takes while
 * Mason answers. One that rides out an outage (OUTAGE_MS) can outlast it, and
 * the lane then runs nothing more.
 */
export const ABANDONED_WAIT_MS = 3 * 60_000

/**
 * The one phone a lane's scenarios share (lanes.ts). The lane makes it and
 * lets its lease go; the first scenario that gets that far fills it in.
 */
export interface LanePhone {
  /** The lane's lease label. */
  label: string
  held?: Held
  /** The lane's app, once it is installed on the phone. */
  app?: InstalledApp
  /**
   * Mason's id of the build it has. Absent from before an install is sent
   * until it has answered, and after a clearState that broke: on an iPhone that
   * uninstalls the app and installs it again, so the app may be gone. A
   * scenario installs its own build on a phone that has another or none here.
   */
  build?: number
  /**
   * A scenario that a stray error ended was still running its own code after
   * ABANDONED_WAIT_MS, so nothing else may run on the lane's stack.
   */
  stuck?: boolean
  /**
   * One of the lane's scenarios needs no captures: none is made as a scenario
   * is set up either, since the one before may have left its screen up.
   */
  noCaptures?: boolean
  /** The images of the scenario that runs now, for a signal to the lane. */
  photoLibrary?: PhotoLibrary
  /**
   * Set from the start of a scenario that shows a key or a seed until its app
   * is stopped, since the phone may show it all that time. It has every later
   * device call of that scenario refused.
   */
  endKeyScenario?: () => void
}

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
  /** `--build`: name → commit or `run`, over the spec's `builds` (namedBuilds.ts). */
  builds?: Record<string, string>
  /**
   * A lane's phone: leased once, and never released here. The app is installed
   * on it once, and again after a scenario whose `clearState` broke or that
   * left another build on it.
   */
  phone?: LanePhone
  /** A lane's shared fresh account, in memory only. */
  laneAccount?: LaneAccount
}

/**
 * What a run or a lane hands its stack's bring-up (pool.ts `UpOptions`): how a
 * signal can end it, and how long Mason keeps the stack, which is the
 * settings' `stackTtlMinutes` when absent.
 */
export type StackUpOptions = Pick<UpOptions, 'onId' | 'signal' | 'ttlMinutes'>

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
  /** Resolves the run's composition and builds nothing: every build is a commit's. */
  compose: (
    withs: string[],
    checkout: string,
    options: { production: boolean }
  ) => Promise<Composition>
  /** Mason's e2e build of a commit; one it does not have blocks. */
  findBuild: (
    commit: string,
    platform: Platform,
    app: string
  ) => Promise<MasonBuild>
  stackUp: (
    checkout: string,
    withs: string[],
    push?: PushMode,
    options?: StackUpOptions
  ) => Promise<{
    id: string
    handle: StackHandle
    apiKeys?: StackApiKeys
    expiresAt?: string
  }>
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
  /**
   * The testing Space, where the secret worlds' blobs and the standing keys
   * are; reached only when a scenario asks for a standing key.
   */
  testingStore: () => Promise<WorldStore>
  /** Fetches a secret world by the checkout's pin (secretWorlds.ts `fetchRunWorld`). */
  secretWorld: (checkout: string, world: string) => Promise<WorldFiles>
  /** Makes the nonce reader of a lane's check of its secret worlds. */
  nonces: (terms?: NonceTerms) => NonceClient
  download: (buildId: number, path: string) => Promise<void>
  /** Builds the checkout's CLI (edgeCli.ts), for a spec that declares `cli: true`. */
  edgeCli: (checkout: string) => Promise<EdgeCli>
  containment?: Containment
  /** Where the run listens for signals (`process`, by default). */
  signals?: RunSignals
  /** ABANDONED_WAIT_MS, unless a test gives another. */
  abandonedWaitMs?: number
  /** HIDE_KEYS_MS, unless a test gives another. */
  hideKeysMs?: number
}

export interface RunnerRecord {
  /** Role → the device, its lease, its class and its OS (`ios26`). */
  devices: Record<
    string,
    { id: string; lease: string; class: string; os?: string }
  >
  setupFailed?: { phase: SetupPhase; role?: string; device?: string }
  masonOutage?: { code: string; call: string; during: string }
  /** The goldens accepted, each listed as its pin file is written. */
  accepted?: string[]
  /** Why accepting goldens stopped early: the signal that ended the run. */
  acceptInterrupted?: string
  /** App kind → the app id the run used (appIdsOf: --app, the settings' apps, else the build's bundle id). */
  apps?: Partial<Record<AppKind, string>>
  /** Name → the build it stood for in this run. */
  builds?: Record<string, BuildRecord>
  runDir: string
}

/** One of a run's builds. */
export interface BuildRecord extends Omit<InstalledBuild, 'name'> {
  /** What the run's own build was made from; a commit's was made from it alone. */
  composition?: Record<string, string>
}

export interface RunAnswer {
  status: RunStatus
  exitCode: number
  runDir: string
  reason?: string
  /** The phase its set-up broke in; absent when that did not break, or in no phase. */
  setupPhase?: SetupPhase
  /** The secret worlds its own code ran on; absent when that code never ran. */
  secretWorlds?: string[]
  /** The role of each account it asked for; absent when the harness left no record. */
  accountRoles?: string[]
}

const SURFACE_PLATFORM: Record<string, Platform> = {
  'ios-app': 'ios',
  'android-app': 'android'
}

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
  build: { builds: Partial<BuildAnswer['builds']> },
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
export function readResult(runDir: string): any {
  const file = join(runDir, 'result.json')
  if (!existsSync(file)) return undefined
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    return undefined
  }
}

/** The golden keys whose candidates the run kept, by its result.json. */
function recordedCandidates(result: any): string[] {
  const rows: any[] = Array.isArray(result?.checkpoints)
    ? result.checkpoints
    : []
  return rows
    .map(row => row?.layers?.golden)
    .filter(golden => golden?.candidate != null)
    .map(golden => String(golden.key))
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

/**
 * Writes `<dir>/<name>` as JSON with every remembered secret hidden. The file
 * is replaced whole, so a process killed here never leaves half of one.
 */
export function writeHidden(dir: string, name: string, value: unknown): void {
  mkdirSync(dir, { recursive: true })
  const part = join(dir, `${name}.part`)
  writeFileSync(part, `${hide(JSON.stringify(hideValues(value), null, 2))}\n`)
  renameSync(part, join(dir, name))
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

/**
 * The device pre-check, before any build or stack: a role with no physical
 * match at all, whose every match is excluded, or none of whose others has a
 * model that models.json names, blocks now. A match that is only busy does
 * not: procurement waits for it.
 */
export function checkListed(
  listing: ListedDevice[],
  roles: NormalizedNeeds['surfaces'][number]['roles'],
  excluded: Set<string>,
  target: string,
  onRole: (role: string) => void = () => undefined
): void {
  for (const role of roles) {
    onRole(role.role)
    const need = { class: role.class, features: role.features }
    if (!listing.some(device => isPhysical(device) && matches(device, need)))
      throw new Blocked(`no ${describeNeed(need)} on ${target}`)
    const excludedMatches = allMatchesExcluded(listing, need, excluded)
    if (excludedMatches != null)
      throw new Blocked(
        `no physical ${describeNeed(
          need
        )} that is not excluded (excluded: ${excludedMatches.join(', ')})`
      )
    const { usable, unnamed } = splitMatches(listing, need, { excluded })
    if (usable.length === 0) throw noModelName(unnamed)
  }
}

/** What blocks a run on phones whose goldens' keys cannot be formed. */
function noModelName(
  devices: Array<Pick<ListedDevice, 'id' | 'model'>>
): Blocked {
  const said = devices.map(({ id, model }) =>
    model == null
      ? `${id} reports no model`
      : `${id} reports the model ${model}, which e2e/runner/models.json does not name`
  )
  const [whose, names] =
    devices.length === 1
      ? ['its', 'its marketing name']
      : ['their', 'their marketing names']
  return new Blocked(
    `${said.join(
      '; '
    )}; ${whose} goldens' keys, <class>-<Model>-<width>x<height>-<os><major>, need ${names}`
  )
}

/**
 * Releases each lease a key holds under `label` that is not in `held`, saying
 * `why` it was left: one granted under an outage whose answer never came back,
 * or one a lane that died held. Never throws.
 */
export async function releaseLeftovers(
  client: Pick<DevicesClient, 'leases' | 'release'>,
  label: string,
  held: Held[],
  say: (line: string) => void,
  why = 'granted to this run without its answer reaching it'
): Promise<void> {
  let live: Lease[] | undefined
  for (let tries = 0; live == null && tries < 2; tries++) {
    try {
      live = await client.leases()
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
      await client.release(lease.id)
      say(`released ${lease.device} (lease ${lease.id}, ${why})`)
    } catch (error) {
      say(
        `could not release ${lease.device} (lease ${lease.id}): ${
          (error as Error).message
        }`
      )
    }
  }
}

/**
 * Releases a leased phone, saying so or why not, and answers whether its
 * lease is over. Never throws.
 */
export async function releaseHeld(
  client: Pick<DevicesClient, 'leaseOf'>,
  device: Held,
  say: (line: string) => void
): Promise<boolean> {
  const lease = device.handle.lease.id
  // The release of a lease that was over already resolves like any other,
  // so the log has to say that the phone was lost before the end:
  const ended = client.leaseOf(device.device.id) !== lease
  try {
    await device.release()
    say(
      ended
        ? `the lease ${lease} on ${device.device.id} had already ended`
        : `released ${device.device.id} (lease ${lease})`
    )
    return true
  } catch (error) {
    say(`could not release ${device.device.id}: ${(error as Error).message}`)
    return false
  }
}

/** Runs one scenario; answers its status and exit code. Never throws. */
export async function runTest(
  deps: RunDeps,
  options: RunOptions
): Promise<RunAnswer> {
  const { config, say } = deps
  const { phone } = options
  const started = deps.now()
  const runner: RunnerRecord = { devices: {}, runDir: '' }
  const held: Held[] = []
  // The stack the run brings up: its id, known before its machine is made,
  // and its bring-up, which a signal can find still in flight.
  let stackId: string | undefined
  let bringUp: Promise<unknown> | undefined
  // The lease being taken, which a signal can find still in flight too:
  let procuring: Promise<unknown> | undefined
  // Every install the scenario asked for that has yet to end, by its phone:
  const installing = new Map<Promise<unknown>, string>()
  // Why a phone let go may still get one of them:
  let installLeft: string | undefined
  // Accepting goldens, which rewrites pin files in the checkout, and whether
  // it has yet to end:
  let accept: Promise<unknown> | undefined
  let acceptOpen = false
  let phase: SetupPhase | undefined
  let phaseRole: string | undefined
  let phaseDevice: string | undefined
  let client: DevicesClient | undefined
  let watch: MasonWatch | undefined
  let label: string | undefined
  let photoLibrary: PhotoLibrary | undefined
  const partial: Record<string, unknown> = {}
  // Every step starts through this, so none starts after a signal:
  const stopIfInterrupted = (): void => {
    interrupt.signal.throwIfAborted()
  }
  // Whether the run's status and reason are its own: the scenario ended, or
  // setup broke, before any signal. A later signal does not change them.
  let settled = false
  const settle = (): void => {
    if (!interrupt.signal.aborted) settled = true
  }
  const setPhase = (next: SetupPhase, role?: string, device?: string): void => {
    stopIfInterrupted()
    phase = next
    phaseRole = role
    phaseDevice = device
    if (watch != null) watch.during = next
  }

  let status: RunStatus = 'harness-error'
  let reason: string | undefined
  let ranOn: string[] | undefined
  // The spec shows a key or the phone's pictures, so no attach captures:
  let noCaptures = false
  // Why a phone may still hold a secret world's sign-in:
  let uncleared: string | undefined
  // The app as this run installed it on each phone it holds itself:
  const installed: InstalledApp[] = []
  // The app on each of those that may show the scenario's key or seed:
  let showing: InstalledApp[] = []

  // Step 11, the releases and the stack, which the run's `finally` runs,
  // and which a signal (signals.ts) runs too:
  // without it the phones would stay leased for leaseSeconds, and a stack
  // the run brought up would stay up until its TTL. A stack still coming up
  // when a signal arrives goes too: the signal ends the bring-up (`up` then
  // makes no machine and takes down what it made), and the stack is taken
  // down by its id once that has settled. A lease request already sent is
  // waited for the same way, and what it got is released with the others,
  // before the client closes. It runs once either way. A lane's phone is the
  // lane's to release, and so are any lease under its label and the client:
  const cleanUp = async (): Promise<void> => {
    await procuring?.catch(() => undefined)
    // An install already sent would land on the phone's next holder. A lane
    // keeps its phone, and waits for the scenario's own code:
    if (phone == null) {
      const waitMs = deps.abandonedWaitMs ?? ABANDONED_WAIT_MS
      await settles(Promise.allSettled(installing.keys()), waitMs)
      if (installing.size > 0) {
        installLeft = `an install still runs after ${spanOf(
          waitMs
        )}, and may yet land on ${[...new Set(installing.values())].join(
          ' and '
        )}`
        say(installLeft)
      }
    }
    // The scenario's images, while the phones are still this run's:
    await photoLibrary?.end()
    const devices = watch?.client
    if (phone == null && devices != null) {
      // The app holds a secret world's sign-in, its login stash and PIN key
      // with it, which the phone's next holder would find. A lane clears its
      // own phone; not cleared, the run is a harness error, as a lane is:
      if ((ranOn ?? []).length > 0)
        for (const app of installed)
          try {
            await clearApp(
              {
                devices,
                buildsDir: config.buildsDir,
                download: deps.download,
                say,
                // Its last screen may show a key, or the phone's pictures:
                noCaptures
              },
              app
            )
            showing = showing.filter(
              ({ deviceId }) => deviceId !== app.deviceId
            )
          } catch (error) {
            const why = `could not clear the app on ${
              app.deviceId
            } of a secret world's sign-in: ${errorMessage(error)}`
            say(why)
            uncleared = uncleared == null ? why : `${why}; ${uncleared}`
            status = 'harness-error'
            reason = reason == null ? why : `${why}; ${reason}`
          }
      // What still shows a key or a seed is named by `finish`:
      if (showing.length > 0 && watch != null) {
        const { client: devices } = watch.takeOver()
        const ctx = {
          devices,
          buildsDir: config.buildsDir,
          download: deps.download,
          say,
          sleep: deps.sleep
        }
        const stopped = await Promise.all(
          showing.map(async app => await hideKeys(ctx, app, deps.hideKeysMs))
        )
        showing = showing.filter((_app, i) => !stopped[i])
      }
      for (const device of [...held].reverse())
        await releaseHeld(devices, device, say)
      // A lease granted under an outage whose answer never came back is
      // still this run's, by its label: let it go too.
      if (label != null) await releaseLeftovers(devices, label, held, say)
    }
    // The client last: it would release a lease it still holds, too.
    if (phone == null)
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
    // The checkpoint being accepted at a signal is finished, so the result
    // lists every pin file that was rewritten:
    await accept?.catch(() => undefined)
  }
  // Takes the stray-error listeners off. They stay until the cleanup is done,
  // since what a stray error or a signal ended may still fail during it:
  let stopListening = (): void => {}
  let cleaning: Promise<void> | undefined
  const cleanUpOnce = async (): Promise<void> => {
    cleaning ??= cleanUp()
    await cleaning
  }
  let runDir = options.runDir ?? ''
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
    // closed client) is its doing, not a fault of the bench's or a phase's.
    // An outcome settled before it, such as a scenario that failed, stays:
    if (interrupt.signal.aborted && !settled) {
      status = 'harness-error'
      reason = errorMessage(interrupt.signal.reason)
      if (uncleared != null) reason = `${uncleared}; ${reason}`
      delete runner.setupFailed
    }
    // An install that may still land on a shared phone, an image that may still
    // be in its library, or a key on its screen, whatever else ended the run, a second signal meanwhile too:
    for (const why of [
      installLeft,
      photoLibrary?.fault(),
      ...showing.map(keyMayShow)
    ]) {
      if (why == null) continue
      status = 'harness-error'
      if (reason == null) reason = why
      else if (!reason.includes(why)) reason = `${reason}; ${why}`
    }
    if (interrupt.signal.aborted && acceptOpen) {
      runner.acceptInterrupted = errorMessage(interrupt.signal.reason)
      const accepted = runner.accepted ?? []
      if (answer == null)
        say(
          `accepting goldens was ${runner.acceptInterrupted}; accepted: ${
            accepted.length === 0 ? 'none' : accepted.join(', ')
          }`
        )
    }
    if (reason != null) reason = hide(reason)
    if (runDir !== '') {
      const write = (): void => {
        writeHidden(runDir, 'result.json', {
          ...(result ?? {
            ...partial,
            startedAt: started.toISOString(),
            durationMs: deps.now().getTime() - started.getTime()
          }),
          status,
          ...(reason == null ? {} : { reason }),
          runner
        })
      }
      write()
      // A lane searches all its scenarios wrote, and its own file, at its end:
      const leaked = phone == null ? findRunKeys(runDir, say) : undefined
      if (leaked != null) {
        status = 'harness-error'
        reason = hide(reason == null ? leaked : `${reason}; ${leaked}`)
        write()
      }
    }
    if (answer == null) {
      if (phone == null)
        for (const world of ranOn ?? [])
          say(
            `world ${world}: nothing checked whether its accounts sent anything; only a lane does`
          )
      say(`${status}${reason == null ? '' : `: ${reason}`}`)
    }
    answer = {
      status,
      exitCode: EXIT_CODES[status],
      runDir,
      reason,
      setupPhase: runner.setupFailed?.phase,
      secretWorlds: ranOn,
      accountRoles: Array.isArray(result?.accountRoles)
        ? result.accountRoles
        : undefined
    }
    return answer
  }

  // A signal runs the cleanup, waiting for one already running, writes the
  // result and exits (signals.ts). The handlers come off when the run ends
  // by itself. A lane's scenario listens for none: the phone and the stack
  // it runs on are the lane's, not its own.
  const interrupt =
    phone == null
      ? onInterrupt({
          signals: deps.signals,
          now: deps.now,
          say,
          doing: "releasing this run's leases and its stack",
          cleanUp: cleanUpOnce,
          beforeExit: finish
        })
      : NEVER_INTERRUPTED

  try {
    // 1. The test and its harness:
    const loaded = deps.load(options.file)
    const { spec, harness, checkout } = loaded
    const scenario = scenarioOf(spec, options.scenario)
    const runId = `${stampOf(started)}-${stackSuffix()}`
    label = phone?.label ?? `edge-e2e ${runId}`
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
    // A spec on a secret world, or one that takes a standing key, gets
    // `validate --strict`'s no-spend lint here, before anything is procured,
    // so a spec tried before any commit or CI is refused too. A lane runs
    // each scenario through here:
    const linted = [
      { file: options.file, spec: spec as unknown as EdgeE2eSpec }
    ]
    const spends = [
      ...lintSecretSpends(join(checkout, 'e2e'), linted),
      ...lintStandingSpends(join(checkout, 'e2e'), linted)
    ]
    if (spends.length > 0)
      throw new Blocked(
        spends.map(v => `${v.file}:${v.line}: ${v.rule}: ${v.text}`).join('; ')
      )

    // 2–3. The needs, the keys, the surface and the secrets:
    const needs = readNeeds(harness, spec)
    const push = pushModeOf(needs, scenario)
    const chosen = chosenBuilds(spec.id, needs.builds, options.builds)
    /** Whether a name's build is the run's own, not another commit's. */
    const isOwn = (name: string): boolean => chosen[name] === RUN_BUILD
    const names = Object.keys(chosen)
    const suite = readSuite(checkout)
    const prefix = scenarioPrefix(spec.id, scenario)
    client = deps.devices(runDir)
    watch = new MasonWatch(client, {
      say,
      sleep: deps.sleep,
      clock: deps.clock,
      signal: interrupt.signal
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
    // Unless one is named, a surface whose phones' models have a name comes
    // first. With none, checkListed blocks the first one listed, and says why.
    // An exclusion moves no run to another surface: it blocks there too.
    const leasable = needs.surfaces.find(({ roles }) =>
      roles.every(role => splitMatches(listing, role).usable.length > 0)
    )
    const surface = pickSurface(
      needs,
      listed,
      options.surface ?? leasable?.surface
    )
    // The keys and the testing secrets, the spec's declared ones included
    // (the testing bucket's matters when the scenario has goldens pinned, for
    // any device, or the run accepts some):
    stopIfInterrupted()
    const declared = await deps.checkKeys({
      goldens:
        options.acceptGoldens.length > 0 ||
        pinsFor(checkout, suite, prefix).length > 0,
      stack: options.stack != null ? 'reuse' : 'up',
      specSecrets: needs.secrets,
      push
    })
    const secretWorlds: Record<string, WorldFiles> = {}
    for (const world of needs.fixtures.filter(isSecretWorld))
      secretWorlds[world] = await deps.secretWorld(checkout, world)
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
    const excluded = excludedSet(config.excludeDevices, options.excludeDevices)
    checkListed(listing, surface.roles, excluded, devices.name, role => {
      setPhase('lease', role)
    })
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
    if (options.acceptGoldens.length > 0 && !names.every(isOwn))
      throw new Blocked(
        `--accept-goldens is refused with another commit's build: a stage's goldens are its own branch's`
      )
    // A lane's modules are the lane's own, given to its every scenario:
    if (phone == null && !names.some(isOwn)) {
      const unused = parseWiths(options.withs).filter(
        ({ module }) => MODULES[module].kind !== 'server'
      )
      if (unused.length > 0)
        throw new Blocked(
          `--with ${unused
            .map(({ module }) => module)
            .join(
              ', '
            )} changes only the run's own build, and this run installs none`
        )
    }

    // Another commit's builds, which Mason has or the run ends here, before
    // it builds anything:
    setPhase('build')
    const production = options.production === true
    const found = new Map<string, MasonBuild>()
    for (const name of names) {
      if (isOwn(name)) continue
      const build = await deps.findBuild(
        chosen[name],
        platform,
        production ? PRODUCTION_APP : DEVELOP_APP
      )
      found.set(name, build)
      say(
        `build ${name}: ${build.commit} (Mason's ${platform} build ${build.id})`
      )
    }
    phase = undefined

    // The checkout's own CLI, for a spec that calls ctx.cli, before anything
    // is procured: a CLI that does not build costs no build, stack or lease.
    let edgeCli: EdgeCli | undefined
    if (needs.cli === true) {
      setPhase('cli')
      edgeCli = await deps.edgeCli(checkout)
      phase = undefined
    }

    // 4. The composition's build, when a name is the run's own, and the app
    // ids from the first build:
    setPhase('build')
    const own = names.some(isOwn)
      ? await deps.build(options.withs, checkout, { production })
      : undefined
    const composition =
      own?.composition ??
      (await deps.compose(options.withs, checkout, { production }))
    const builds: Record<string, MasonBuild> = {}
    for (const name of names)
      builds[name] = isOwn(name) ? own!.builds[platform] : found.get(name)!
    const firstBuild = builds[FIRST_BUILD]
    runner.builds = Object.fromEntries(
      Object.entries(builds).map(([name, build]) => [
        name,
        {
          ...recordOf(build),
          ...(isOwn(name) ? { composition: compositionOf(own!) } : {})
        }
      ])
    )
    partial.composition = isOwn(FIRST_BUILD)
      ? compositionOf(own!)
      : { [GUI]: firstBuild.commit }
    partial.build = {
      masonRunId: isOwn(FIRST_BUILD) ? own!.run : firstBuild.run ?? '-',
      buildId: String(firstBuild.id),
      branch: isOwn(FIRST_BUILD) ? own!.branch : firstBuild.branch
    }
    const stage = stageOf(composition.gui.ref)
    checkAccept(stage, options.acceptGoldens)
    const apps = appIdsOf(
      surface.apps,
      { builds: { [platform]: firstBuild } },
      options.apps,
      config.apps
    )
    const appId = apps[surface.apps[0] as AppKind]!
    runner.apps = apps
    for (const [kind, id] of Object.entries(apps)) say(`app ${kind}: ${id}`)

    // The builds that go over the first one, each checked against it on its
    // own file, so that no stack or phone is taken for a pair no phone takes:
    const named: Record<string, NamedBuild> = {}
    const buildsCtx = {
      buildsDir: config.buildsDir,
      download: deps.download,
      say
    }
    if (names.length > 1) {
      for (const [name, build] of Object.entries(builds))
        named[name] = await readNamed(
          name,
          build,
          platform,
          async ({ id }) => await localBuild(buildsCtx, { id, platform })
        )
      for (const to of Object.values(named)) {
        const problem = installOverProblem(named[FIRST_BUILD], to, platform)
        if (problem != null) throw new Blocked(problem)
      }
    }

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

    noCaptures = needsNoCaptures(needs)
    const appsCtx = {
      ...buildsCtx,
      noCaptures: noCaptures || phone?.noCaptures === true,
      devices
    }
    // 6. The fixtures. The app a lane's last scenario left running, signed
    // in, would sync into a world while it is restored, so it stops first:
    if (phone?.app != null) {
      setPhase('stopApp', surface.roles[0].role, phone.app.deviceId)
      await stopApp(appsCtx, phone.app)
      phone.endKeyScenario = undefined
    }
    setPhase('restore')
    const fixtures: Record<string, string> = {}
    await restoreWorlds(deps.control(stack), needs.fixtures, say, secretWorlds)
    for (const world of needs.fixtures)
      fixtures[world] = join(checkout, 'e2e', 'fixtures', 'worlds', world)

    // 7. The goldens' store; the pinned images come once the devices are
    // leased, since a golden is per device model and OS major:
    const goldensIn = join(runDir, 'goldens-in')
    mkdirSync(goldensIn, { recursive: true })
    const needStore =
      options.acceptGoldens.length > 0 ||
      pinsFor(checkout, suite, prefix).length > 0
    const store = needStore ? await deps.goldens() : undefined

    // 8. Lease, install and point:
    const taken = new Set<string>()
    let file: string | undefined
    if (phone?.build !== firstBuild.id) {
      setPhase('installApp')
      file =
        named[FIRST_BUILD]?.file ??
        (await localBuild(buildsCtx, { id: firstBuild.id, platform }))
    }
    const handoffDevices: Handoff['devices'] = {}
    const variants: string[] = []
    const leased: Array<{ role: string; device: Held }> = []
    for (const role of surface.roles) {
      setPhase('lease', role.role)
      const taking = phone?.held == null
      let device = phone?.held
      if (device == null) {
        const leasing = procureDevice(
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
            },
            signal: interrupt.signal
          }
        ).then(got => {
          if (phone == null) held.push(got)
          else phone.held = got
          return got
        })
        procuring = leasing
        device = await leasing
      }
      taken.add(device.device.id)
      runner.devices[role.role] = {
        id: device.device.id,
        lease: device.handle.lease.id,
        class: role.class
      }
      // The device's model and the OS it runs (Mason's platform and the major
      // of its osVersion): the harness takes them on every role, and forms
      // golden keys from them, so a device without one blocks.
      const os = (device.device.platform ?? platform) as GoldenOs
      const osMajor = osMajorOf(device.device.osVersion)
      if (osMajor == null)
        throw new Blocked(
          `${device.device.id} reports no OS version; the harness needs each role's OS (and its goldens' keys, <class>-<Model>-<width>x<height>-<os><major>, need it too)`
        )
      // Procurement leases no phone without a name, so this is only a guard:
      const model = modelNameOf(device.device.model)
      if (model == null) throw noModelName([device.device])
      handoffDevices[role.role] = {
        id: device.device.id,
        deviceClass: role.class,
        lease: device.handle.lease.id,
        model,
        os,
        osMajor,
        attach: {}
      }
      runner.devices[role.role].os = `${os}${osMajor}`
      variants.push(goldenVariant(role.class, model, os, osMajor))
      say(
        `${role.role}: ${taking ? 'leased' : 'still on'} ${
          device.device.id
        } (lease ${device.handle.lease.id}, "${label}")`
      )
      leased.push({ role: role.role, device })
    }

    // The leased devices' pinned goldens, now their model and OS are known:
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
        ...appsCtx,
        pictureDir: runDir,
        onStep: (next: AppPhase) => {
          setPhase(next, roleName, device.device.id)
        }
      }
      if (file != null) {
        // It may uninstall and then fail, or its answer may be lost:
        if (phone != null) phone.build = undefined
        await installBuild(ctx, device.device.id, file, { appId })
        if (phone == null)
          installed.push({ deviceId: device.device.id, platform, appId })
        else {
          phone.app = { deviceId: device.device.id, platform, appId }
          phone.build = firstBuild.id
        }
      }
      // The harness's attach names what was installed, as the setup's does:
      handoffDevices[roleName].attach = devices.attachOptionsOf(
        device.device.id,
        platform,
        { noCaptures }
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
    let oneRunKeys: OneRunKeys | undefined
    if (edgeCli != null) {
      setPhase('cli')
      // Each session signs with the stack's own cli pair:
      if (stackKeys == null) throw new Blocked(noStackKeys(stack.name))
      const { open } = edgeCli
      const session = { stackName: stack.name, runDir, key: stackKeys.cli }
      cliSession = open(session)
      oneRunKeys = makeOneRunKeys({
        cli: cliSession,
        open: () => open({ ...session, answers: false }),
        runId,
        now: deps.clock
      })
      phase = undefined
    }
    if (needs.photos === true) {
      const phones: Record<string, PhotoPhone> = {}
      for (const { role, device } of leased)
        phones[role] = { id: device.device.id, platform, appId }
      const { takeOver } = watch
      photoLibrary = makePhotoLibrary({
        runDir,
        runId,
        say,
        phones,
        takeOver,
        sleep: deps.sleep,
        timers: deps.timers
      })
      if (phone != null) phone.photoLibrary = photoLibrary
    }
    const phoneIds = Object.fromEntries(
      leased.map(({ role, device }) => [role, device.device.id])
    )
    let scenarioOver = false
    const scenarioWatch = watch
    const installs = makeInstalls({
      platform,
      first: { name: FIRST_BUILD, build: firstBuild },
      builds: named,
      phoneIds,
      devices,
      say,
      goOn: () => {
        stopIfInterrupted()
        // A stray error can end a scenario whose own code goes on. The watch
        // is ended by the run's own clean-up too, before the scenario is over:
        if (scenarioOver || scenarioWatch.ended)
          throw new HarnessFault(
            'the scenario that asked for another build has ended'
          )
      },
      onHeld: buildId => {
        if (phone != null) phone.build = buildId
      }
    })
    stopIfInterrupted()
    if (needs.showsKeys === true) {
      const { takeOver } = watch
      if (phone == null)
        showing = leased.map(({ device }) => ({
          deviceId: device.device.id,
          platform,
          appId
        }))
      else
        phone.endKeyScenario = () => {
          takeOver()
        }
    }
    watch.startScenario()
    let containment: Containment
    try {
      containment = deps.containment ?? new Containment({ say })
      stopListening = containment.install()
    } catch (error) {
      // The session's home and bundle copy hold keys, and its engine keeps
      // a signed-in account syncing: closed here, not left to the next
      // run's reaping.
      await cliSession?.close().catch((closeError: unknown) => {
        say(`the CLI session did not close: ${errorMessage(closeError)}`)
      })
      throw error
    }
    let running: Promise<unknown> = Promise.resolve()
    try {
      await containment.within(runId, async () => {
        ranOn = Object.keys(secretWorlds)
        running = harness.runScenario(
          spec,
          scenario,
          handoff,
          {
            mason,
            edgeDevice,
            ...(cliSession == null
              ? {}
              : {
                  cli: cliSession,
                  oneRunSeed: makeOneRunSeed({ cli: cliSession }),
                  oneRunPrivateKey: oneRunKeys?.oneRunPrivateKey,
                  standingKeys: makeStandingKeys({
                    cli: cliSession,
                    store: deps.testingStore,
                    laneAccount: options.laneAccount
                  })
                }),
            accounts: makeFreshAccounts({
              cli: cliSession,
              control: deps.control(stack),
              runId,
              laneAccount: options.laneAccount,
              now: deps.clock
            }),
            worlds: Object.fromEntries(
              Object.entries(secretWorlds).map(([world, files]) => [
                world,
                files.accounts.accounts
              ])
            ),
            photoLibrary,
            builds: {
              current: role => installedOf(installs.current(role)),
              over: async (role, name) => {
                const install = installs.over(role, name)
                installing.set(install, phoneIds[role])
                const installed = await install.finally(() => {
                  installing.delete(install)
                })
                return {
                  build: installedOf(installed),
                  attach: devices.attachOptionsOf(phoneIds[role], platform, {
                    noCaptures
                  })
                }
              }
            },
            hide: hideValues
          },
          { log: say }
        )
        await containment.guard(running)
      })
    } catch (error) {
      reason = (error as Error)?.message ?? String(error)
      say(`the scenario stopped: ${reason}`)
    } finally {
      scenarioOver = true
      // The outcome first: closing the CLI session can take minutes, and a
      // signal meanwhile writes result.json from what is known here.
      const stopped = reason
      const readOutcome = (): void => {
        result = readResult(runDir)
        status =
          stopped == null && isRunStatus(result?.status)
            ? result.status
            : 'harness-error'
        reason = stopped ?? result?.reason
      }
      readOutcome()
      settle()
      if (phone != null) watch.ended = true
      // Whatever ended the scenario, its images go before anything else does:
      await photoLibrary?.end()
      // Before the containment goes: closing waits for the scenario's call
      // in flight, which resumes the scenario, so a stray error it throws
      // then is still contained.
      await Promise.all(
        [cliSession, oneRunKeys].map(
          async session =>
            await session?.close().catch((error: unknown) => {
              say(`the CLI session did not close: ${errorMessage(error)}`)
            })
        )
      )
      // A scenario that a stray error ended still runs its own code, which
      // ends by putting the stack back as it was and writing result.json. A
      // lane's next scenario is on the same stack, so it waits for that:
      const waitMs = deps.abandonedWaitMs ?? ABANDONED_WAIT_MS
      if (phone != null && !(await settles(running, waitMs))) {
        phone.stuck = true
        say(`the scenario's own code still runs after ${spanOf(waitMs)}`)
      }
      // That code may have written its result.json only now:
      if (phone != null) readOutcome()
    }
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
      const accepted: string[] = []
      runner.accepted = accepted
      acceptOpen = true
      accept = acceptGoldens(store, {
        checkout,
        suite,
        stage,
        prefix,
        variants,
        runDir,
        recorded: recordedCandidates(result),
        accept: options.acceptGoldens,
        say,
        signal: interrupt.signal,
        onAccepted: goldenKey => accepted.push(goldenKey)
      })
      await accept
      acceptOpen = false
    }
  } catch (error) {
    // What a signal broke after the outcome was settled does not change it:
    if (!settled || !interrupt.signal.aborted) {
      status = setupStatusOf(error)
      reason = (error as Error)?.message ?? String(error)
      if (phone != null && phase === 'clearState') phone.build = undefined
      if (phase != null)
        runner.setupFailed = {
          phase,
          ...(phaseRole == null ? {} : { role: phaseRole }),
          ...(phaseDevice == null ? {} : { device: phaseDevice })
        }
      acceptOpen = false
      settle()
      say(`${status}: ${reason}`)
    } else if (error !== interrupt.signal.reason) {
      say(`after the signal: ${errorMessage(error)}`)
    }
  } finally {
    // 11. Releases in reverse order, then the stack, once, whether the run
    // ends here or a signal ended it first. After a signal the process exits
    // with the signal's code, so the run does not end before it:
    await cleanUpOnce()
    await interrupt.exited()
    interrupt.off()
    stopListening()
  }

  if (phone != null) phone.photoLibrary = undefined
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

/**
 * What the agent judging the run compares for a golden this device has none
 * of: the candidate, and another device's image (e2e/README.md).
 */
function unbaselinedLines({
  candidate,
  references = []
}: Pick<GoldenRecord, 'candidate' | 'references'>): string[] {
  return [
    `  candidate ${String(candidate)}`,
    ...references.map(({ key, image }) =>
      image == null
        ? `  reference ${key}: its image could not be fetched`
        : `  reference ${image}`
    ),
    ...(references.length === 0
      ? ['  no golden on any device: a new checkpoint, for Paul to look at']
      : [])
  ]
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
    if (layers.golden?.verdict === 'unbaselined')
      lines.push(...unbaselinedLines(layers.golden))
  }
  for (const media of Array.isArray(result?.media) ? result.media : [])
    lines.push(
      `media ${String(media.name)}: ${String(media.verdict)}${
        media.file == null ? '' : ` ${String(media.file)}`
      }`
    )
  return lines
}
