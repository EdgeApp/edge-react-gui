// Named e2eSpec.ts, not spec.ts: Jest's default testMatch would run a
// `spec.ts` as a test file.
import type { EdgeE2eContext } from './context'

export const SURFACES = ['ios-app', 'android-app'] as const
export type Surface = (typeof SURFACES)[number]

/**
 * Every class a role may need. The runner leases by its own list,
 * `e2e/runner/classes.json`, which core may not import: a new class goes in
 * both, and the runner's tests hold the two lists equal.
 */
export const DEVICE_CLASSES = [
  'ios-phone',
  'android-phone',
  'ios-phone-plus'
] as const
export type DeviceClass = (typeof DEVICE_CLASSES)[number]

/** No feature yet: the list grows with the tests that need one. */
export const FEATURES = [] as const
export type Feature = never

export const APP_KINDS = ['edge-ios', 'edge-android'] as const
export type AppKind = (typeof APP_KINDS)[number]

export const KINDS = ['e2e', 'integration'] as const
export type Kind = (typeof KINDS)[number]

/**
 * Where a spec's accounts come from: `fixture` (the worlds it restores),
 * `fresh` (accounts made during the run) or `secret` (a world kept outside
 * the repository).
 */
export const WORLD_KINDS = ['fixture', 'fresh', 'secret'] as const
export type WorldKind = (typeof WORLD_KINDS)[number]

export type Platform = 'ios' | 'android'

/** The name in a spec's `builds` of the build installed before the scenario starts. */
export const FIRST_BUILD = 'app'
/** The value in a spec's `builds` that is the run's own build, not a commit's. */
export const RUN_BUILD = 'run'

/** Whether a value in a spec's `builds` is a commit, which it names whole. */
export const isFullCommit = (value: unknown): boolean =>
  typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)

/** The app each surface runs. */
export const SURFACE_APP: Record<Surface, AppKind> = {
  'ios-app': 'edge-ios',
  'android-app': 'edge-android'
}

/** The platform each surface's devices run, as Mason attaches them. */
export const SURFACE_PLATFORM: Record<Surface, Platform> = {
  'ios-app': 'ios',
  'android-app': 'android'
}

/**
 * The surface each class's devices run. A surface may run several classes:
 * `ios-app` runs both the iPhone 15 and the larger iPhone 15 Plus.
 */
export const CLASS_SURFACE: Record<DeviceClass, Surface> = {
  'ios-phone': 'ios-app',
  'android-phone': 'android-app',
  'ios-phone-plus': 'ios-app'
}

/** The surface a class's devices run; throws for a class no surface runs. */
export function classSurface(deviceClass: DeviceClass): Surface {
  const found = CLASS_SURFACE[deviceClass]
  if (found == null) throw new Error(`No surface runs ${deviceClass}`)
  return found
}

/**
 * One device a scenario drives: what it needs of the device, never which
 * device. Every role is a physical phone; the runner never makes a simulator.
 */
export interface DeviceRole {
  role: string
  needs: { class: DeviceClass; features?: Feature[] }
  simulator: 'never'
}

/** How a stack's push server treats a push: see `StackOptions`. */
export const PUSH_MODES = ['capture', 'deliver'] as const
export type PushMode = (typeof PUSH_MODES)[number]

/**
 * What a scenario needs of the stack the runner brings up for it. `push`:
 * `capture` (the default) records each push in `push-captures`; `deliver`
 * sends it through Firebase to the phone.
 */
export interface StackOptions {
  push?: PushMode
}

/** Every option `StackOptions` has. */
export const STACK_OPTIONS: ReadonlyArray<keyof StackOptions> = ['push']

/** The contract every end-to-end test declares. */
export interface EdgeE2eSpec {
  /** `<category>/<feature>/<behaviour>`: the file's path under `e2e/tests/`. */
  id: string
  title: string
  kind: Kind
  /** Globs of the code the test proves; `select` reads them. */
  covers: string[]
  surfaces: Partial<Record<Surface, { devices: DeviceRole[] }>>
  /** A pool stack of the test's own. */
  stack: 'isolated'
  /** Scenario name → what its stack needs beyond the default. */
  stackOptions?: Record<string, StackOptions>
  /**
   * The builds the scenarios install, by name: `run`, the run's own build, or
   * the full commit whose e2e build Mason has. `app` is installed before the
   * scenario starts, and is `run` when absent; a scenario installs any other
   * over it with `ctx.installOver`. `run --build <name>=<commit>` chooses
   * others. Mason keeps a build two weeks, so prefer `run`.
   */
  builds?: Record<string, string>
  /** Where the accounts come from; a lane holds scenarios of one kind. */
  world: WorldKind
  /** The scenarios spend real money from the fund pool. */
  funds?: true
  /** The worlds the runner restores before the scenario. */
  fixtures?: string[]
  apps: AppKind[]
  /** Third-party keys the test reads with `ctx.secret`; none today. */
  secrets?: string[]
  /**
   * The scenarios run this checkout's own CLI against their stack, through
   * `ctx.cli`. The runner builds it (`npm run build:cli`) before it procures
   * anything. Required with `funds`, and for a `fresh` or `secret` world.
   */
  cli?: boolean
  /**
   * The scenarios put images in their phones' photo libraries, through
   * `ctx.photoLibrary`. Their phones are attached with Mason's captures off,
   * since a system picker shows other people's pictures.
   */
  photos?: boolean
  /**
   * The scenarios show a private key, a seed, a 2FA key, a recovery link or a
   * backup code on their phones. The phones are attached with Mason's captures
   * off: a step that fails would otherwise keep a picture and a hierarchy of
   * the secret on the phone's computer, where no search of the run's files
   * finds it. The runner stops the app before it
   * lets the phones go. Required by `ctx.oneRunSeed` and
   * `ctx.oneRunPrivateKey`.
   */
  showsKeys?: boolean
  /** One figure for every scenario, or each scenario's own: read it with `minutesOf`. */
  minutes: number | Record<string, number>
  scenarios: Record<string, (ctx: EdgeE2eContext) => Promise<void>>
}

/** How long one of the spec's scenarios takes, in minutes. */
export function minutesOf(spec: EdgeE2eSpec, scenario: string): number {
  return typeof spec.minutes === 'number'
    ? spec.minutes
    : spec.minutes[scenario]
}

/** Types a spec; a test file's default export. */
export function defineHarness(spec: EdgeE2eSpec): EdgeE2eSpec {
  return spec
}
