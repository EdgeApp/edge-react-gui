import type { EdgeE2eContext } from './context'

export const SURFACES = ['ios-app', 'android-app'] as const
export type Surface = (typeof SURFACES)[number]

export const DEVICE_CLASSES = ['ios-phone', 'android-phone'] as const
export type DeviceClass = (typeof DEVICE_CLASSES)[number]

/** No feature yet: the list grows with the tests that need one. */
export const FEATURES = [] as const
export type Feature = never

export const APP_KINDS = ['edge-ios', 'edge-android'] as const
export type AppKind = (typeof APP_KINDS)[number]

export const KINDS = ['e2e', 'integration'] as const

/** The app each surface runs. */
export const SURFACE_APP: Record<Surface, AppKind> = {
  'ios-app': 'edge-ios',
  'android-app': 'edge-android'
}

/** The device class each surface runs on. */
export const SURFACE_CLASS: Record<Surface, DeviceClass> = {
  'ios-app': 'ios-phone',
  'android-app': 'android-phone'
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

/** The contract every end-to-end test declares. */
export interface EdgeE2eSpec {
  /** `<category>/<feature>/<behaviour>`: the file's path under `e2e/tests/`. */
  id: string
  title: string
  kind: 'e2e' | 'integration'
  /** Globs of the code the test proves; `select` reads them. */
  covers: string[]
  surfaces: Partial<Record<Surface, { devices: DeviceRole[] }>>
  /** A pool stack of the test's own. */
  stack: 'isolated'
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
