import { existsSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

import {
  APP_KINDS,
  CLASS_SURFACE,
  DEVICE_CLASSES,
  type DeviceClass,
  type EdgeE2eSpec,
  FEATURES,
  KINDS,
  PUSH_MODES,
  STACK_OPTIONS,
  type Surface,
  SURFACE_APP,
  SURFACES,
  WORLD_KINDS
} from './e2eSpec'
import { walkFiles } from './files'
import { lintGoldens, lintTree } from './lint'
import { manifestProblem } from './manifest'
import type { WorldSpec } from './worlds'

export interface LoadedSpec {
  file: string
  spec: EdgeE2eSpec
}

export interface Loaders {
  /** A test file's default export. */
  spec: (path: string) => unknown
  /** A world's `world.ts` export. */
  world: (path: string) => unknown
}

export const defaultLoaders: Loaders = {
  spec: path => require(path).default,
  world: path => require(path).world
}

/** Every `*.e2e.ts` under `e2e/tests`, sorted. */
export function findSpecFiles(e2eDir: string): string[] {
  return walkFiles(join(e2eDir, 'tests'), name => name.endsWith('.e2e.ts'))
}

/** `e2e/tests/accounts/login/wallets.e2e.ts` → `accounts/login/wallets`. */
export function specIdFor(e2eDir: string, file: string): string {
  return relative(join(e2eDir, 'tests'), file)
    .replace(/\.e2e\.ts$/, '')
    .split(sep)
    .join('/')
}

function isStringList(raw: unknown): boolean {
  return Array.isArray(raw) && raw.every(item => typeof item === 'string')
}

/** Checks one spec's shape against its file, and that its fixtures exist. */
export function validateSpec(
  raw: unknown,
  file: string,
  e2eDir: string,
  loaders: Loaders = defaultLoaders
): string[] {
  const problems: string[] = []
  if (raw == null || typeof raw !== 'object') {
    return ['has no default export spec']
  }
  const spec = raw as Partial<EdgeE2eSpec>
  const id = specIdFor(e2eDir, file)
  if (spec.id !== id) problems.push(`id must be ${id}`)
  if (typeof spec.title !== 'string' || spec.title === '') {
    problems.push('title is required')
  }
  if (!(KINDS as readonly unknown[]).includes(spec.kind)) {
    problems.push(`kind must be ${KINDS.join(' or ')}`)
  }
  if (!isStringList(spec.covers)) problems.push('covers must list globs')
  if (spec.stack !== 'isolated') problems.push("stack must be 'isolated'")
  problems.push(...worldKindProblems(spec), ...minutesProblems(spec))
  if (spec.secrets != null && !isStringList(spec.secrets)) {
    problems.push('secrets must list names')
  }
  if (spec.cli != null && typeof spec.cli !== 'boolean') {
    problems.push('cli must be a boolean')
  }
  problems.push(...stackOptionsProblems(spec))

  const surfaces = Object.entries(spec.surfaces ?? {})
  if (surfaces.length === 0) problems.push('surfaces must name at least one')
  for (const [surface, needs] of surfaces) {
    problems.push(...surfaceProblems(surface, needs))
  }
  const apps: unknown[] = Array.isArray(spec.apps) ? spec.apps : []
  if (!Array.isArray(spec.apps)) problems.push('apps must be a list')
  for (const app of apps) {
    if (!(APP_KINDS as readonly unknown[]).includes(app)) {
      problems.push(`unknown app ${String(app)}`)
    }
  }
  for (const [surface] of surfaces) {
    const app = SURFACE_APP[surface as Surface]
    if (app != null && !apps.includes(app)) {
      problems.push(`${surface} needs ${app} in apps`)
    }
  }

  const scenarios = Object.entries(spec.scenarios ?? {})
  if (scenarios.length === 0) problems.push('scenarios must name at least one')
  for (const [name, run] of scenarios) {
    if (typeof run !== 'function') {
      problems.push(`scenario ${name} is no function`)
    }
  }

  const fixtures: unknown = spec.fixtures ?? []
  if (!isStringList(fixtures)) {
    problems.push('fixtures must list world names')
    return problems
  }
  for (const world of fixtures as string[]) {
    problems.push(...worldProblems(world, e2eDir, loaders))
  }
  return problems
}

/** The world kind and the funds mark, and the CLI that each may need. */
function worldKindProblems(spec: Partial<EdgeE2eSpec>): string[] {
  const problems: string[] = []
  if (!(WORLD_KINDS as readonly unknown[]).includes(spec.world)) {
    problems.push(`world must be ${WORLD_KINDS.join(' or ')}`)
  }
  const funds: unknown = spec.funds
  if (funds !== undefined && funds !== true) {
    problems.push('funds must be true, or left out')
  }
  if (spec.cli !== true) {
    if (funds === true) problems.push('funds needs cli: true')
    if (spec.world === 'fresh' || spec.world === 'secret') {
      problems.push(`world '${spec.world}' needs cli: true`)
    }
  }
  return problems
}

function isPositive(raw: unknown): boolean {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
}

/** One positive figure, or a map with one for exactly the spec's scenarios. */
function minutesProblems(spec: Partial<EdgeE2eSpec>): string[] {
  const minutes: unknown = spec.minutes
  if (minutes == null || typeof minutes !== 'object') {
    return isPositive(minutes) ? [] : ['minutes must be positive']
  }
  if (Array.isArray(minutes)) return ['minutes must map scenarios to minutes']
  const scenarios = Object.keys(spec.scenarios ?? {})
  const figures = new Map<string, unknown>(Object.entries(minutes))
  const problems: string[] = []
  for (const name of scenarios) {
    if (!figures.has(name)) problems.push(`minutes misses scenario ${name}`)
  }
  for (const [name, figure] of figures) {
    if (!scenarios.includes(name)) {
      problems.push(`minutes names no scenario ${name}`)
    }
    if (!isPositive(figure)) problems.push(`minutes.${name} must be positive`)
  }
  return problems
}

/** Each scenario's stack options: a scenario the spec has, and a known push mode. */
function stackOptionsProblems(spec: Partial<EdgeE2eSpec>): string[] {
  if (spec.stackOptions == null) return []
  if (
    typeof spec.stackOptions !== 'object' ||
    Array.isArray(spec.stackOptions)
  ) {
    return ['stackOptions must map scenarios to options']
  }
  const scenarios = spec.scenarios ?? {}
  const problems: string[] = []
  for (const [name, options] of Object.entries(spec.stackOptions)) {
    if (!Object.prototype.hasOwnProperty.call(scenarios, name)) {
      problems.push(`stackOptions names no scenario ${name}`)
    }
    if (
      options == null ||
      typeof options !== 'object' ||
      Array.isArray(options)
    ) {
      problems.push(`stackOptions.${name} must be an object`)
      continue
    }
    for (const key of Object.keys(options)) {
      if (!(STACK_OPTIONS as readonly string[]).includes(key))
        problems.push(`stackOptions.${name} has no option ${key}`)
    }
    const push: unknown = (options as { push?: unknown }).push
    if (push != null && !(PUSH_MODES as readonly unknown[]).includes(push)) {
      problems.push(
        `stackOptions.${name}.push must be ${PUSH_MODES.join(' or ')}`
      )
    }
  }
  return problems
}

/** One surface's roles: each a known class that fits the surface, named once, never a simulator. */
function surfaceProblems(surface: string, needs: unknown): string[] {
  const problems: string[] = []
  if (!(SURFACES as readonly string[]).includes(surface)) {
    problems.push(`unknown surface ${surface}`)
  }
  const devices: unknown =
    (needs as { devices?: unknown } | null)?.devices ?? []
  if (!Array.isArray(devices)) return [`${surface}: devices must be a list`]
  if (devices.length === 0) problems.push(`${surface} needs a device`)
  // The classes that run the surface; none for an unknown surface:
  const fitting = DEVICE_CLASSES.filter(c => CLASS_SURFACE[c] === surface)
  const seen = new Set<unknown>()
  for (const raw of devices as unknown[]) {
    if (raw == null || typeof raw !== 'object') {
      problems.push(`${surface}: a role must be an object`)
      continue
    }
    const role = raw as {
      role?: unknown
      needs?: { class?: unknown; features?: unknown } | null
      simulator?: unknown
    }
    const name =
      typeof role.role === 'string' && role.role !== '' ? role.role : '?'
    if (typeof role.role !== 'string' || role.role === '') {
      problems.push(`${surface}: a role has no name`)
    } else if (seen.has(role.role)) {
      problems.push(`${surface}: role ${role.role} is named twice`)
    }
    seen.add(role.role)
    if (role.simulator !== 'never') {
      problems.push(`${surface}: role ${name} needs simulator: 'never'`)
    }
    const cls = role.needs?.class
    if (!(DEVICE_CLASSES as readonly unknown[]).includes(cls)) {
      problems.push(`${surface}: role ${name} has unknown class ${String(cls)}`)
    } else if (fitting.length > 0 && !fitting.includes(cls as DeviceClass)) {
      problems.push(
        `${surface}: role ${name} needs ${fitting.join(' or ')}, not ${String(
          cls
        )}`
      )
    }
    const features: unknown = role.needs?.features ?? []
    if (
      !Array.isArray(features) ||
      features.some(f => !(FEATURES as readonly unknown[]).includes(f))
    ) {
      problems.push(`${surface}: role ${name} has an unknown feature`)
    }
  }
  return problems
}

/** A fixture world exists: its `world.ts` loads and declares accounts, and it is built. */
function worldProblems(
  world: string,
  e2eDir: string,
  loaders: Loaders
): string[] {
  const dir = join(e2eDir, 'fixtures', 'worlds', world)
  const worldFile = join(dir, 'world.ts')
  if (!existsSync(worldFile)) return [`fixture ${world} has no world.ts`]
  let declared: Partial<WorldSpec> | undefined
  try {
    declared = loaders.world(worldFile) as Partial<WorldSpec> | undefined
  } catch (error: unknown) {
    return [`fixture ${world}: world.ts does not load: ${String(error)}`]
  }
  const problems: string[] = []
  if (!Array.isArray(declared?.accounts) || declared.accounts.length === 0) {
    problems.push(`fixture ${world}'s world.ts declares no accounts`)
  }
  if (!existsSync(join(dir, 'accounts.json'))) {
    problems.push(`fixture ${world} is not built: run world build`)
  }
  return problems
}

export interface ValidateReport {
  specs: LoadedSpec[]
  problems: string[]
}

/**
 * Loads and checks every spec. `strict` adds the lint of tests and rigs, the
 * check that every golden pin names a golden checkpoint, and the check that
 * `manifest.json` matches the specs.
 */
export function validateTree(
  e2eDir: string,
  strict: boolean,
  loaders: Loaders = defaultLoaders
): ValidateReport {
  const specs: LoadedSpec[] = []
  const problems: string[] = []
  for (const file of findSpecFiles(e2eDir)) {
    const name = relative(e2eDir, file)
    let raw: unknown
    try {
      raw = loaders.spec(file)
    } catch (error: unknown) {
      problems.push(`${name}: does not load: ${String(error)}`)
      continue
    }
    let found: string[]
    try {
      found = validateSpec(raw, file, e2eDir, loaders)
    } catch (error: unknown) {
      found = [`could not be checked: ${String(error)}`]
    }
    problems.push(...found.map(problem => `${name}: ${problem}`))
    if (found.length === 0) specs.push({ file, spec: raw as EdgeE2eSpec })
  }
  if (strict) {
    for (const v of [...lintTree(e2eDir), ...lintGoldens(e2eDir, specs)]) {
      problems.push(`${v.file}:${v.line}: ${v.rule}: ${v.text}`)
    }
    const stale = manifestProblem(e2eDir, specs)
    if (stale != null) problems.push(stale)
  }
  return { specs, problems }
}
