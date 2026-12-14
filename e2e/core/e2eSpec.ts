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

export type Platform = 'ios' | 'android'

/** The app each surface runs. */
export const SURFACE_APP: Record<Surface, AppKind> = {
  'ios-app': 'edge-ios',
  'android-app': 'edge-android'
}

/**
 * Each surface's default class: the phone its specs' roles name unless they
 * ask for another. A surface may run other classes too (CLASS_SURFACE).
 */
export const SURFACE_CLASS: Record<Surface, DeviceClass> = {
  'ios-app': 'ios-phone',
  'android-app': 'android-phone'
}

/** The platform each surface's devices run, as Mason attaches them. */
export const SURFACE_PLATFORM: Record<Surface, Platform> = {
  'ios-app': 'ios',
  'android-app': 'android'
}

/**
 * The surface each class's devices run. A surface may run several classes
 * (the larger iPhone runs `ios-app`); SURFACE_CLASS is its default one.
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
  /** The worlds the runner restores before the scenario. */
  fixtures?: string[]
  apps: AppKind[]
  /** Third-party keys the test reads with `ctx.secret`; none today. */
  secrets?: string[]
  minutes: number
  scenarios: Record<string, (ctx: EdgeE2eContext) => Promise<void>>
}

/** Types a spec; a test file's default export. */
export function defineHarness(spec: EdgeE2eSpec): EdgeE2eSpec {
  return spec
}
