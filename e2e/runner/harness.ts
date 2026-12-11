// The runner's side of the GUI harness, version 2 (edge-react-gui
// `e2e/core/harness.ts`, R1 at 05804f88d2). These types are the runner's own
// copy of that file's, since edge-tester imports nothing from a GUI checkout
// but the test file and that harness entry, and that only at run time
// (load.ts). realHarness.test.ts runs both specs through the real one.

import { Blocked, HarnessFault } from './errors'

export type DeviceClass = string
export type SurfaceName = 'ios-app' | 'android-app'
export type AppKind = 'edge-ios' | 'edge-android'

/** A spec as the runner reads it; the harness owns the rest of its shape. */
export interface Spec {
  id: string
  title?: string
  scenarios: Record<string, unknown>
  [field: string]: unknown
}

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
  stack: 'isolated'
  minutes: number
}

export interface StackHandle {
  name: string
  /** A stack from before the rates, push and referral servers lacks those three. */
  hosts: Record<'login' | 'sync' | 'info' | 'change' | 'control', string> &
    Partial<Record<'rates' | 'push' | 'referral', string>>
  control: { url: string; token: string }
  commits: Record<string, string>
}

export interface Handoff {
  version: 2
  /**
   * Role → the Mason device id, the lease id, its class, and the OS its
   * goldens are drawn on (`os` and `osMajor`, from Mason's listing; absent
   * when the device reports no OS version and the scenario has no goldens).
   */
  devices: Record<
    string,
    {
      id: string
      deviceClass: DeviceClass
      lease: string
      os?: 'ios' | 'android'
      osMajor?: number
    }
  >
  apps: Partial<Record<AppKind, string>>
  stack: StackHandle
  composition: Record<string, string>
  /** World → the directory the runner restored it from. */
  fixtures: Record<string, string>
  build?: { masonRunId: string; buildId: string; branch: string }
  surface?: SurfaceName
  /** Only the names the spec declares. */
  secrets?: Record<string, string>
  /** The pinned images the runner fetched, and the stage it would accept into. */
  goldens?: { dir: string; stage: string }
  runDir: string
}

/** What the harness entry exports. */
export interface HarnessModule {
  HARNESS_VERSION: number
  normalizedNeeds: (spec: Spec) => NormalizedNeeds
  handoffProblem: (
    spec: Spec,
    scenario: string,
    handoff: Handoff
  ) => string | undefined
  runScenario: (
    spec: Spec,
    scenario: string,
    handoff: Handoff,
    live: { mason: unknown },
    opts?: { log?: (line: string) => void }
  ) => Promise<{ status?: string; [field: string]: unknown }>
}

/** The spec's needs through the harness, checked for the fields the runner reads. */
export function readNeeds(harness: HarnessModule, spec: Spec): NormalizedNeeds {
  const needs = harness.normalizedNeeds(spec)
  if (
    needs == null ||
    !Array.isArray(needs.surfaces) ||
    needs.surfaces.some(
      surface =>
        typeof surface?.surface !== 'string' ||
        !Array.isArray(surface.roles) ||
        !Array.isArray(surface.apps)
    )
  )
    throw new HarnessFault(`normalizedNeeds(${spec.id}) answered no surfaces`)
  return {
    ...needs,
    fixtures: Array.isArray(needs.fixtures) ? needs.fixtures : [],
    secrets: Array.isArray(needs.secrets) ? needs.secrets : []
  }
}

/** The scenario to run: the named one, or the spec's only one. */
export function scenarioOf(spec: Spec, named?: string): string {
  const names = Object.keys(spec.scenarios)
  if (named != null) {
    if (!names.includes(named))
      throw new Blocked(
        `${spec.id} has no scenario ${named}; it has ${names.join(', ')}`
      )
    return named
  }
  if (names.length !== 1)
    throw new Blocked(
      `${spec.id} has ${names.length} scenarios (${names.join(
        ', '
      )}); name one with --scenario`
    )
  return names[0]
}

/** The v2 handoff, from what the run procured. */
export function makeHandoff(parts: Omit<Handoff, 'version'>): Handoff {
  return { version: 2, ...parts }
}
