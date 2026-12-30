// The runner's side of the harness, `e2e/core/harness.ts`, which load.ts
// imports: the shapes the runner reads and writes, kept as loose as the
// runner's own reading of them (a spec is any object with an id and
// scenarios). realHarness.test.ts runs both specs through the real harness.

import type { DeviceAttachOptions } from '@edge.app/mason'

import type { PhotoLibraryMaker } from '../core/context'
import type { EdgeDevice } from '../core/device'
import type { PhoneNetworkMaker } from '../core/network'
import type { WorldAccount } from '../stack/world'
import { Blocked, HarnessFault } from './errors'

export type DeviceClass = string

/**
 * A stack's push server: `capture` (the default) records each push in
 * `push-captures`; `deliver` sends it through Firebase.
 */
export const PUSH_MODES = ['capture', 'deliver'] as const
export type PushMode = (typeof PUSH_MODES)[number]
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
  /** Where the accounts come from; absent from an older harness, as `funds` is. */
  world?: 'fixture' | 'fresh' | 'secret'
  /** The scenarios spend from the fund pool. */
  funds?: boolean
  fixtures: string[]
  secrets: string[]
  /** The spec calls `ctx.cli`: the runner builds the checkout's CLI and hands a session. */
  cli?: boolean
  /** The spec adds pictures to its phones' libraries, with `ctx.photoLibrary`. */
  photos?: boolean
  /** The spec cuts or slows its phones' networks, with `ctx.network`. */
  network?: boolean
  /** The spec uses a shared browser beside its phones, with `ctx.browser`. */
  browser?: boolean
  /** The scenarios show a private key or a seed on their phones. */
  showsKeys?: boolean
  stack: 'isolated'
  /** Scenario name → its stack's needs (`push: 'deliver'`); absent from an older harness. */
  stackOptions?: Record<string, { push?: PushMode }>
  /** Scenario name → its own minutes; an older harness gives one number for them all. */
  minutes: Record<string, number>
}

export interface StackHandle {
  name: string
  /** A stack lacks the hosts of the servers it predates: rates, push, referral or logs. */
  hosts: Record<'login' | 'sync' | 'info' | 'change' | 'control', string> &
    Partial<Record<'rates' | 'push' | 'referral' | 'logs', string>>
  control: { url: string; token: string }
  commits: Record<string, string>
  /** `deliver` when the stack's push server sends through Firebase; absent for capture-only. */
  push?: 'deliver'
}

export interface Handoff {
  /**
   * Role → the Mason device id, the lease id, its class, and what its
   * goldens' keys name: its `model` (goldens.ts `modelNameOf`), `os` and
   * `osMajor`, from Mason's listing.
   */
  devices: Record<
    string,
    {
      id: string
      deviceClass: DeviceClass
      lease: string
      model: string
      os: 'ios' | 'android'
      osMajor: number
      /** What the harness's attach adds (devices.ts `attachOptionsOf`). */
      attach: Pick<
        DeviceAttachOptions,
        'appFile' | 'typingFrequency' | 'artifacts' | 'discardReports'
      >
    }
  >
  apps: Partial<Record<AppKind, string>>
  stack: StackHandle
  composition: Record<string, string>
  /**
   * World → its directory in the checkout. A secret world's holds only its
   * declaration, expected.json and pin; its accounts come in `Live.worlds`.
   */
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
    live: {
      mason: unknown
      edgeDevice: unknown
      cli?: unknown
      accounts?: unknown
      oneRunSeed?: unknown
      oneRunPrivateKey?: unknown
      standingKeys?: unknown
      photoLibrary?: PhotoLibraryMaker
      network?: PhoneNetworkMaker
      browser?: EdgeDevice
      /** Secret world → its accounts. */
      worlds?: Record<string, WorldAccount[]>
      hide?: (value: unknown) => unknown
    },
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
    secrets: Array.isArray(needs.secrets) ? needs.secrets : [],
    cli: needs.cli === true,
    photos: needs.photos === true,
    network: needs.network === true,
    browser: needs.browser === true,
    showsKeys: needs.showsKeys === true
  }
}

/** Whether the scenario's phones may show what no capture may hold. */
export const needsNoCaptures = (
  needs: Pick<NormalizedNeeds, 'photos' | 'showsKeys'>
): boolean => needs.photos === true || needs.showsKeys === true

/**
 * The push mode a scenario's stack needs: `deliver` only when the spec's
 * `stackOptions` says so for it, else `capture`.
 */
export function pushModeOf(
  needs: Pick<NormalizedNeeds, 'stackOptions'>,
  scenario: string
): PushMode {
  return needs.stackOptions?.[scenario]?.push === 'deliver'
    ? 'deliver'
    : 'capture'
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
