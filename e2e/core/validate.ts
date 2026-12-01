import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

import {
  APP_KINDS,
  DEVICE_CLASSES,
  type DeviceClass,
  type EdgeE2eSpec,
  type Surface,
  SURFACE_APP,
  SURFACES
} from './e2eSpec'
import { lintTree } from './lint'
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

/** The device class each surface runs on. */
const SURFACE_CLASS: Record<Surface, DeviceClass> = {
  'ios-app': 'ios-phone',
  'android-app': 'android-phone'
}

/** Every `*.e2e.ts` under `e2e/tests`, sorted. */
export function findSpecFiles(e2eDir: string): string[] {
  const walk = (dir: string): string[] =>
    (existsSync(dir) ? readdirSync(dir) : []).sort().flatMap(name => {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) return walk(path)
      return name.endsWith('.e2e.ts') ? [path] : []
    })
  return walk(join(e2eDir, 'tests'))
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

/** Checks one spec's shape against its file, and that its worlds exist. */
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
  if (!isStringList(spec.covers)) problems.push('covers must list strings')
  if (typeof spec.minutes !== 'number' || spec.minutes <= 0) {
    problems.push('minutes must be positive')
  }

  const surfaces = Object.entries(spec.surfaces ?? {})
  if (surfaces.length === 0) problems.push('surfaces must name at least one')
  for (const [surface, needs] of surfaces) {
    if (!(SURFACES as readonly string[]).includes(surface)) {
      problems.push(`unknown surface ${surface}`)
    }
    const devices: unknown = needs?.devices ?? []
    if (!Array.isArray(devices)) {
      problems.push(`${surface}: devices must be a list`)
      continue
    }
    if (devices.length === 0) problems.push(`${surface} needs a device`)
    const seen = new Set<unknown>()
    for (const need of devices as Array<{
      role?: unknown
      class?: unknown
    } | null>) {
      if (need == null || typeof need !== 'object') {
        problems.push(`${surface}: a device must be an object`)
        continue
      }
      if (typeof need.role !== 'string' || need.role === '') {
        problems.push(`${surface}: a device has no role`)
      }
      const wanted = SURFACE_CLASS[surface as Surface]
      if (
        wanted != null &&
        need.class !== wanted &&
        (DEVICE_CLASSES as readonly unknown[]).includes(need.class)
      ) {
        problems.push(
          `${surface}: role ${String(
            need.role
          )} needs a ${wanted}, not ${String(need.class)}`
        )
      }
      if (typeof need.role === 'string' && seen.has(need.role)) {
        problems.push(`${surface}: role ${need.role} is named twice`)
      }
      seen.add(need.role)
      if (!(DEVICE_CLASSES as readonly unknown[]).includes(need.class)) {
        problems.push(`${surface}: unknown device class ${String(need.class)}`)
      }
    }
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
    if (typeof run !== 'function')
      problems.push(`scenario ${name} is no function`)
  }

  const worlds: unknown = spec.worlds ?? []
  if (!isStringList(worlds)) {
    problems.push('worlds must list world names')
    return problems
  }
  for (const world of worlds as string[]) {
    const dir = join(e2eDir, 'fixtures', 'worlds', world)
    const worldFile = join(dir, 'world.ts')
    if (!existsSync(worldFile)) {
      problems.push(`world ${world} has no world.ts`)
      continue
    }
    let declared: Partial<WorldSpec> | undefined
    try {
      declared = loaders.world(worldFile) as Partial<WorldSpec> | undefined
    } catch (error: unknown) {
      problems.push(`world ${world}: world.ts does not load: ${String(error)}`)
      continue
    }
    if (!Array.isArray(declared?.accounts) || declared.accounts.length === 0) {
      problems.push(`world ${world}'s world.ts declares no accounts`)
    }
    if (!existsSync(join(dir, 'accounts.json'))) {
      problems.push(`world ${world} is not built: run world build`)
    }
  }
  return problems
}

export interface ValidateReport {
  specs: LoadedSpec[]
  problems: string[]
}

/** Loads and checks every spec; `strict` adds the lint of tests and rigs. */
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
    for (const v of lintTree(e2eDir)) {
      problems.push(`${v.file}:${v.line}: ${v.rule}: ${v.text}`)
    }
  }
  return { specs, problems }
}
