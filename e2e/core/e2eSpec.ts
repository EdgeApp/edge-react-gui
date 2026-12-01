import type { EdgeE2eContext } from './context'

export const SURFACES = ['ios-app', 'android-app'] as const
export type Surface = (typeof SURFACES)[number]

export const DEVICE_CLASSES = ['ios-phone', 'android-phone'] as const
export type DeviceClass = (typeof DEVICE_CLASSES)[number]

export const APP_KINDS = ['edge-ios', 'edge-android'] as const
export type AppKind = (typeof APP_KINDS)[number]

/** The app each surface runs. */
export const SURFACE_APP: Record<Surface, AppKind> = {
  'ios-app': 'edge-ios',
  'android-app': 'edge-android'
}

/** What a scenario needs of one device: a class, never a device's name. */
export interface DeviceNeed {
  role: string
  class: DeviceClass
}

/** The contract every end-to-end test declares. */
export interface EdgeE2eSpec {
  /** `<category>/<feature>/<behaviour>`: the file's path under `e2e/tests/`. */
  id: string
  title: string
  covers: string[]
  surfaces: Partial<Record<Surface, { devices: DeviceNeed[] }>>
  apps: AppKind[]
  worlds?: string[]
  minutes: number
  scenarios: Record<string, (ctx: EdgeE2eContext) => Promise<void>>
}

/** Types a spec; a test file's default export. */
export function defineSpec(spec: EdgeE2eSpec): EdgeE2eSpec {
  return spec
}
