// Compositions: which branch of which module. `--with <module>=<ref>` names a
// branch, tag, commit or published npm version of any module in
// modules.json; this file parses those, finds the GUI ref, resolves each ref
// in the module cache (or on the npm registry), and names the composition:
// its hash and its build branch, `e2e-build_<identifier>_<hash8>_<run4>`.
//
// Unnamed modules are never resolved, fetched or checked: the app keeps its
// own versions of them.

import { createHash, randomInt } from 'node:crypto'
import { existsSync } from 'node:fs'

import { base16 } from 'rfc4648'

import { Blocked, HarnessFault } from '../errors'
import type { Exec } from '../exec'
import { identifierOf, ownerOf } from '../stacks/names'
import { byCodeUnit } from './build/tarball'
import {
  branchTip,
  type CacheContext,
  fetchOrigin,
  isAncestor,
  resolveRef
} from './cache'
import modulesJson from './modules.json'

export type ModuleKind = 'app' | 'dependency' | 'native' | 'server'

/** The local pack's recipe, copied from the module's Masonfile `PACK`. */
export interface PackRecipe {
  installer: 'npm' | 'yarn'
  native: boolean
  build: string[]
  /** Shell lines run before every build command and `npm pack`. */
  prelude?: string[]
  path?: string[]
  commands?: string[]
  /** Globs of the logs a failed native build leaves, whose ends are shown. */
  failureLogs?: string[]
  env?: Record<string, string>
  /** Commands that must be on PATH before any work (natives). */
  requires?: string[]
  /** The Xcode the module builds with, as a semver range (its `tools.xcode`). */
  xcode?: string
  /** The Android SDK packages it builds with, `ndk;<version>` (its `tools.android`). */
  android?: string[]
}

export interface ModuleSpec {
  kind: ModuleKind
  /** The EdgeApp/<repo> the module cache fetches. */
  repo: string
  /** The npm name (app dependencies and natives). */
  package?: string
  /** "root" (the GUI), a module name, or "*" (every packed module naming it). */
  pinnedInto?: string[]
  /** The builds server's project slug. */
  masonProject?: string
  defaultBranch?: string
  /** The branch that carries the Mason pack workflow. */
  packBranch?: string
  pack?: PackRecipe
}

export type Modules = Record<string, ModuleSpec>

export const MODULES: Modules = modulesJson as Modules
export const GUI = 'edge-react-gui'
export const REGISTRY = 'https://registry.npmjs.org'

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/

/** One `--with`, parsed. */
export interface NamedRef {
  module: string
  ref: string
  /** True for a published npm version, false for a branch, tag or commit. */
  version: boolean
}

/** Whether a module is one the app packs or pins (a library or a native). */
export const isAppDependency = (spec: ModuleSpec): boolean =>
  spec.kind === 'dependency' || spec.kind === 'native'

/** Parses every `--with <module>=<ref>`, answering them in modules.json order. */
export function parseWiths(
  withs: string[],
  modules: Modules = MODULES
): NamedRef[] {
  const named = new Map<string, NamedRef>()
  for (const item of withs) {
    const eq = item.indexOf('=')
    if (eq <= 0 || eq === item.length - 1)
      throw new Blocked(`--with takes <module>=<ref>, not ${item}`)
    const module = item.slice(0, eq)
    const ref = item.slice(eq + 1)
    const spec = modules[module]
    if (spec == null) {
      throw new Blocked(
        `--with names no known module ${module}; the modules are ${Object.keys(
          modules
        ).join(', ')}`
      )
    }
    if (named.has(module)) throw new Blocked(`--with names ${module} twice`)
    const version = VERSION.test(ref)
    if (version && !isAppDependency(spec))
      throw new Blocked(`${module} takes a branch or commit, not ${ref}`)
    named.set(module, { module, ref, version })
  }
  return Object.keys(modules)
    .filter(module => named.has(module))
    .map(module => named.get(module)!)
}

/** A registry version's entry, as `GET <registry>/<package>/<version>` answers it. */
export interface RegistryEntry {
  name: string
  version: string
  gitHead?: string
  dist: { tarball: string; integrity?: string }
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

/** A package version's registry entry, or undefined when it is not published. */
export async function registryEntry(
  fetchFn: typeof fetch,
  pkg: string,
  version: string
): Promise<RegistryEntry | undefined> {
  const url = `${REGISTRY}/${pkg.replace('/', '%2f')}/${version}`
  const response = await fetchFn(url)
  if (response.status === 404) return undefined
  if (response.status !== 200)
    throw new HarnessFault(
      `the npm registry answered ${response.status} for ${url}`
    )
  return (await response.json()) as RegistryEntry
}

export interface ResolvedModule {
  module: string
  spec: ModuleSpec
  ref: string
  identifier: string
  owner?: string
  /** The full sha a branch, tag or commit resolves to; absent for a version. */
  commit?: string
  /** A named version's registry entry. */
  registry?: RegistryEntry
}

export interface Composition {
  gui: {
    ref: string
    identifier: string
    owner?: string
    commit: string
  }
  /** The named app dependencies and natives, in modules.json order. */
  modules: ResolvedModule[]
  /** Server refs: `build` accepts and ignores them. */
  servers: NamedRef[]
  /**
   * Whether the build is the production app, co.edgesecure.app, rather than
   * the develop app, app.edge.develop (`--production`). Part of the hash, so
   * a production composition has its own build branch and claim. What keeps
   * a develop build from a production run, and the reverse, is reuse's
   * filter on the build's recorded app (`findE2eBuilds`).
   */
  production: boolean
}

export interface CompositionContext {
  cache: CacheContext
  exec: Exec
  fetchFn: typeof fetch
  modules?: Modules
}

/**
 * Blocks a module pinned only through others (edge-sync-client, through
 * edge-core-js) unless each of those is named at a branch: a version module
 * is never packed, so it could take no pin.
 */
export function checkPinTargets(
  named: NamedRef[],
  modules: Modules = MODULES
): void {
  for (const item of named) {
    const into = modules[item.module].pinnedInto ?? []
    if (into.length === 0 || into.includes('root') || into.includes('*'))
      continue
    for (const target of into) {
      const consumer = named.find(other => other.module === target)
      if (consumer == null || consumer.version) {
        throw new Blocked(
          `${item.module} is pinned through ${target}; name ${target} at a branch (--with ${target}=<branch>)`
        )
      }
    }
  }
}

/**
 * The GUI ref: the named branch, or the checkout's branch at its HEAD. A run
 * that builds nothing (`noBuild`) needs it for its goldens' stage alone, and
 * refuses a named one.
 */
export async function guiRefOf(
  ctx: CompositionContext,
  named: NamedRef[],
  checkout: string | undefined,
  noBuild: boolean = false
): Promise<{ ref: string; commit: string }> {
  const gui = named.find(item => item.module === GUI)
  if (gui != null) {
    const commit = await resolveRef(ctx.cache, GUI, gui.ref)
    if ((await branchTip(ctx.cache, GUI, gui.ref)) == null) {
      throw new Blocked(
        `${GUI} runs on a branch: ${gui.ref} is a commit or tag; name a branch`
      )
    }
    return { ref: gui.ref, commit }
  }
  if (checkout == null) {
    throw new Blocked(
      `build needs the checkout's branch, or --with ${GUI}=<branch>`
    )
  }
  if (!existsSync(checkout))
    throw new Blocked(`the checkout ${checkout} does not exist`)
  const symbolic = await ctx.exec(
    'git',
    ['symbolic-ref', '--short', '-q', 'HEAD'],
    { cwd: checkout }
  )
  if (symbolic.code !== 0) {
    throw new Blocked(
      noBuild
        ? `check out a branch that is on origin (${checkout} is detached): the run builds nothing from it, but compares its checkpoints with the goldens of the branch's stage`
        : `check out a branch, or name --with ${GUI}=<branch> (${checkout} is detached)`
    )
  }
  const branch = symbolic.stdout.trim()
  const head = await ctx.exec('git', ['rev-parse', 'HEAD'], { cwd: checkout })
  if (head.code !== 0)
    throw new Blocked(`${checkout} has no commit: ${head.stderr.trim()}`)
  const commit = head.stdout.trim()
  await fetchOrigin(ctx.cache, GUI)
  if (
    (await branchTip(ctx.cache, GUI, branch)) == null ||
    !(await isAncestor(ctx.cache, GUI, commit, branch))
  ) {
    throw new Blocked(`push ${branch}: ${commit.slice(0, 8)} is not on origin`)
  }
  return { ref: branch, commit }
}

/** Resolves every named ref: branches in the module cache, versions on the registry. */
export async function resolveComposition(
  ctx: CompositionContext,
  named: NamedRef[],
  checkout?: string,
  options: { production?: boolean; noBuild?: boolean } = {}
): Promise<Composition> {
  const modules = ctx.modules ?? MODULES
  checkPinTargets(named, modules)
  const gui = await guiRefOf(ctx, named, checkout, options.noBuild)
  const out: ResolvedModule[] = []
  for (const item of named) {
    const spec = modules[item.module]
    if (!isAppDependency(spec)) continue
    const resolved: ResolvedModule = {
      module: item.module,
      spec,
      ref: item.ref,
      identifier: identifierOf(item.ref),
      owner: ownerOf(item.ref)
    }
    if (item.version) {
      const pkg = spec.package ?? item.module
      const entry = await registryEntry(ctx.fetchFn, pkg, item.ref)
      if (entry == null)
        throw new Blocked(`${pkg}@${item.ref} is not on the npm registry`)
      resolved.registry = entry
    } else {
      resolved.commit = await resolveRef(ctx.cache, item.module, item.ref)
    }
    out.push(resolved)
  }
  return {
    gui: {
      ...gui,
      identifier: identifierOf(gui.ref),
      owner: ownerOf(gui.ref)
    },
    modules: out,
    servers: named.filter(item => modules[item.module].kind === 'server'),
    production: options.production === true
  }
}

/**
 * The composition's hash: SHA-256 hex of the JSON of [module, value] pairs
 * sorted by module, the GUI's commit among them. Each app dependency's value
 * is `<commit>`, `<commit>-p<pinsHash6>` or `npm:<version>`. A production
 * composition adds the pair `["production", "true"]`, so its hash is its own;
 * a develop composition's hash is the one it always had.
 */
export function compositionHash(
  guiCommit: string,
  values: Array<[string, string]>,
  production: boolean = false
): string {
  const pairs: Array<[string, string]> = [
    [GUI, guiCommit] as [string, string],
    ...values,
    ...(production ? [['production', 'true'] as [string, string]] : [])
  ].sort((a, b) => byCodeUnit(a[0], b[0]))
  return base16
    .stringify(createHash('sha256').update(JSON.stringify(pairs)).digest())
    .toLowerCase()
}

/** The base58 alphabet: no 0, O, I or l. */
export const BASE58 =
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

/** A build branch's `<run4>`: four random base58 characters. */
export function newRunId(): string {
  let id = ''
  for (let i = 0; i < 4; i++) id += BASE58[randomInt(BASE58.length)]
  return id
}

/**
 * The composition's build branch prefix, `e2e-build_<identifier>_<hash8>`:
 * the identifier of the first module named by branch, in modules.json order
 * (so flag order does not matter), else the GUI ref's.
 */
export function buildBranchPrefixOf(
  composition: Composition,
  kept: Array<{ module: string; identifier: string; commit?: string }>,
  hash: string,
  modules: Modules = MODULES
): string {
  const order = Object.keys(modules)
  const first = [...kept]
    .filter(item => item.commit != null)
    .sort((a, b) => order.indexOf(a.module) - order.indexOf(b.module))[0]
  const identifier = first?.identifier ?? composition.gui.identifier
  return `e2e-build_${identifier}_${hash.slice(0, 8)}`
}

/**
 * One build's branch, `e2e-build_<identifier>_<hash8>_<run4>`. The
 * `<run4>` keeps two runs that build one composition at once off each
 * other's branch.
 */
export function buildBranchOf(
  composition: Composition,
  kept: Array<{ module: string; identifier: string; commit?: string }>,
  hash: string,
  run4: string = newRunId(),
  modules: Modules = MODULES
): string {
  return `${buildBranchPrefixOf(composition, kept, hash, modules)}_${run4}`
}
