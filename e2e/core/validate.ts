import { existsSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

import {
  APP_KINDS,
  CLASS_SURFACE,
  DEVICE_CLASSES,
  type DeviceClass,
  type EdgeE2eSpec,
  FEATURES,
  isFullCommit,
  KINDS,
  PUSH_MODES,
  RUN_BUILD,
  STACK_OPTIONS,
  type Surface,
  SURFACE_APP,
  SURFACES,
  WORLD_KINDS
} from './e2eSpec'
import { walkFiles } from './files'
import {
  lintGoldens,
  lintSecretSpends,
  lintStandingSpends,
  lintTree
} from './lint'
import { manifestProblem } from './manifest'
import {
  isSecretWorld,
  readCapturedAt,
  readWorldPin,
  secretAccountProblems,
  secretWorldStrays,
  WORLD_PIN,
  type WorldSpec
} from './worlds'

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
  if (spec.photos != null && typeof spec.photos !== 'boolean') {
    problems.push('photos must be a boolean')
  }
  if (spec.showsKeys != null && typeof spec.showsKeys !== 'boolean') {
    problems.push('showsKeys must be a boolean')
  }
  problems.push(...stackOptionsProblems(spec), ...buildsProblems(spec))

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
  const worlds = fixtures as string[]
  problems.push(...secretFixtureProblems(spec.world, worlds))
  for (const world of worlds) {
    problems.push(...worldProblems(world, e2eDir, loaders))
  }
  return problems
}

/** A spec's fixtures are secret worlds exactly when its world kind is `secret`. */
function secretFixtureProblems(kind: unknown, worlds: string[]): string[] {
  if (kind === 'secret') {
    return worlds.length > 0 && worlds.every(isSecretWorld)
      ? []
      : [
          "world 'secret' needs fixtures that name secret worlds, and no other world"
        ]
  }
  return worlds
    .filter(isSecretWorld)
    .map(world => `fixture ${world} needs world: 'secret'`)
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

/** The spec's builds: each a plain name, and the run's own build or a full commit. */
function buildsProblems(spec: Partial<EdgeE2eSpec>): string[] {
  const builds: unknown = spec.builds
  if (builds == null) return []
  if (typeof builds !== 'object' || Array.isArray(builds)) {
    return ['builds must map names to run or a commit']
  }
  const problems: string[] = []
  for (const [name, value] of Object.entries(builds)) {
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name)) {
      problems.push(
        `builds has a name that is not a letter followed by letters and digits: ${name}`
      )
    }
    if (value !== RUN_BUILD && !isFullCommit(value)) {
      problems.push(
        `builds.${name} must be ${RUN_BUILD} or a full 40-digit commit`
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

/**
 * A fixture world exists: its `world.ts` loads and declares accounts. A
 * public one is built; a secret one is pinned, says when it was captured, and
 * holds no credential.
 */
function worldProblems(
  world: string,
  e2eDir: string,
  loaders: Loaders
): string[] {
  const dir = worldDir(e2eDir, world)
  const problems = isSecretWorld(world) ? strayProblems(world, dir) : []
  const declared = declarationOf(world, dir, loaders)
  if (typeof declared === 'string') return [...problems, declared]
  if (!Array.isArray(declared.accounts) || declared.accounts.length === 0) {
    problems.push(`fixture ${world}'s world.ts declares no accounts`)
  }
  if (isSecretWorld(world)) {
    problems.push(
      ...declaredProblems(world, declared),
      ...capturedProblems(world, dir)
    )
  } else if (!existsSync(join(dir, 'accounts.json'))) {
    problems.push(`fixture ${world} is not built: run world build`)
  }
  return problems
}

const worldDir = (e2eDir: string, world: string): string =>
  join(e2eDir, 'fixtures', 'worlds', world)

/** What a `world.ts` exports, or the problem that it does not load. */
function declarationOf(
  world: string,
  dir: string,
  loaders: Loaders
): Partial<WorldSpec> | string {
  const path = join(dir, 'world.ts')
  if (!existsSync(path)) return `fixture ${world} has no world.ts`
  try {
    return (loaders.world(path) ?? {}) as Partial<WorldSpec>
  } catch (error: unknown) {
    return `fixture ${world}: world.ts does not load: ${String(error)}`
  }
}

const strayProblems = (world: string, dir: string): string[] =>
  secretWorldStrays(dir).map(
    name => `fixture ${world} is secret, so ${name} may not be in the checkout`
  )

/** What a secret world's declaration may not have, by account. */
function declaredProblems(
  world: string,
  { accounts }: Partial<WorldSpec>
): string[] {
  if (!Array.isArray(accounts)) return []
  return accounts.flatMap((account: unknown, i) =>
    secretAccountProblems(account).map(
      problem => `fixture ${world}'s world.ts accounts[${i}] ${problem}`
    )
  )
}

/** A secret world's `expected.json` says when it was captured, and its pin which blob holds it. */
function capturedProblems(world: string, dir: string): string[] {
  const problems: string[] = []
  const expected = readCapturedAt(dir)
  if ('problem' in expected) {
    problems.push(`fixture ${world} ${expected.problem}`)
  }
  if (readWorldPin(dir) == null) {
    problems.push(
      `fixture ${world}'s ${WORLD_PIN} holds no SHA-256: run world capture`
    )
  }
  return problems
}

/**
 * What no secret world may hold in the checkout, over every `secret*`
 * directory but those in `named`, which the specs' own checks read. A
 * directory with only a pin is a capture not yet written up.
 */
function unnamedSecretProblems(
  e2eDir: string,
  named: Set<string>,
  loaders: Loaders
): string[] {
  const worldsDir = join(e2eDir, 'fixtures', 'worlds')
  if (!existsSync(worldsDir)) return []
  return readdirSync(worldsDir, { withFileTypes: true })
    .filter(
      entry =>
        entry.isDirectory() &&
        isSecretWorld(entry.name) &&
        !named.has(entry.name)
    )
    .flatMap(({ name }) => {
      const dir = worldDir(e2eDir, name)
      const problems = strayProblems(name, dir)
      if (!existsSync(join(dir, 'world.ts'))) return problems
      const declared = declarationOf(name, dir, loaders)
      return typeof declared === 'string'
        ? [...problems, declared]
        : [...problems, ...declaredProblems(name, declared)]
    })
    .sort()
}

export interface ValidateReport {
  specs: LoadedSpec[]
  problems: string[]
}

/**
 * Loads and checks every spec, and every secret world's directory, named by a
 * spec or not. `strict` adds the lint of tests and rigs, the check that every
 * golden pin names a golden checkpoint, the one that no spec spends from a
 * secret world, and the check that `manifest.json` matches the specs.
 */
export function validateTree(
  e2eDir: string,
  strict: boolean,
  loaders: Loaders = defaultLoaders
): ValidateReport {
  const specs: LoadedSpec[] = []
  const problems: string[] = []
  const named = new Set<string>()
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
      // Checked whole, so the pass over the directories leaves them out:
      const { fixtures } = (raw ?? {}) as { fixtures?: unknown }
      if (isStringList(fixtures)) {
        for (const world of fixtures as string[]) named.add(world)
      }
    } catch (error: unknown) {
      found = [`could not be checked: ${String(error)}`]
    }
    problems.push(...found.map(problem => `${name}: ${problem}`))
    if (found.length === 0) specs.push({ file, spec: raw as EdgeE2eSpec })
  }
  problems.push(...unnamedSecretProblems(e2eDir, named, loaders))
  if (strict) {
    for (const v of [
      ...lintTree(e2eDir),
      ...lintGoldens(e2eDir, specs),
      ...lintSecretSpends(e2eDir, specs),
      ...lintStandingSpends(e2eDir, specs)
    ]) {
      problems.push(`${v.file}:${v.line}: ${v.rule}: ${v.text}`)
    }
    const stale = manifestProblem(e2eDir, specs)
    if (stale != null) problems.push(stale)
  }
  return { specs, problems }
}
