/**
 * Makes the staged CLI package's npm-shrinkwrap.json the tree the app tested,
 * and refuses to leave one that is not.
 *
 * publish:cli locks the staged package seeded with the app's package-lock.json
 * and its overrides, resolving peers as the app does, so npm keeps the
 * versions the app locked instead of taking the newest in range. Many of the
 * app's entries carry no `resolved` or `integrity` (npm leaves them out of a
 * lock resolved with legacy peers), so this fills those in from the npm
 * registry for the exact version, which the registry never changes. A source
 * the lock does record is never replaced: a git dependency has no integrity,
 * and its `resolved` holds the commit the app pins, which the registry's
 * tarball of the same version does not satisfy.
 *
 * It then checks every entry the CLI's install places:
 *
 *   - its name and version are an entry of the app's lock;
 *   - a git source is the app's own, pinned to a full commit, in the form npm
 *     fetches as a tarball, so an install needs no git;
 *   - any other source has an integrity, and is the one the app's lock
 *     records, or https://registry.npmjs.org/ where the lock records none;
 *   - a dependency asked for as a git repository is a pinned git source.
 *
 * Last, it runs the `npm ci` install.sh runs, as a dry run, in the stage, so
 * a package npm would refuse to install is never packed.
 *
 * `scripts/cliShrinkwrap.ts <stage> <app package-lock.json>` fills the
 * stage's shrinkwrap in place, and exits 1 naming every entry it refuses, or
 * with npm's output when `npm ci` fails.
 */
import { execFile } from 'child_process'
import fs from 'fs'
import path from 'path'
import { promisify } from 'util'

import { NPM_CI_ARGS } from './buildCliRelease'

const run = promisify(execFile)

export const REGISTRY = 'https://registry.npmjs.org/'

export interface LockEntry {
  name?: string
  version?: string
  resolved?: string
  integrity?: string
  link?: boolean
  inBundle?: boolean
  extraneous?: boolean
  peer?: boolean
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

export interface Lockfile {
  packages: Record<string, LockEntry>
}

/** What the checks read of the stage's package.json. */
export interface StageManifest {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  overrides?: Record<string, unknown>
}

/**
 * The git hosts npm knows, each with the paths it serves files from, which
 * npm downloads as tarballs. Any other path there is a repository.
 */
const GIT_HOST_FILES: Record<string, RegExp> = {
  'github.com': /^\/[^/]+\/[^/]+\/(?!tree(?:\/|$))[^/]/,
  'gist.github.com': /^\/[^/]+\/[^/]+\/raw(?:\/|$)/,
  'gitlab.com': /\/-\/|\/archive\.tar\.gz/,
  'bitbucket.org': /^\/[^/]+\/[^/]+\/get(?:\/|$)/,
  'git.sr.ht': /^\/[^/]+\/[^/]+\/archive(?:\/|$)/
}

/** Whether a source is a git address pinned to a full commit hash. */
export function isPinnedGit(resolved: string): boolean {
  return /^git(?:\+[a-z]+)?:[^#]*#(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(
    resolved
  )
}

/**
 * Whether npm fetches a git source as a tarball. This is the one form npm
 * itself records for a host it knows. For any other it runs git, which a
 * user's machine may not have, and install.sh could not keep it from
 * installing the package's dev tree.
 */
export function isTarballGit(resolved: string): boolean {
  const match = /^git\+ssh:\/\/git@([^/]+)\/[^#]+\.git#[0-9a-f]{40}$/.exec(
    resolved
  )
  return match != null && Object.keys(GIT_HOST_FILES).includes(match[1])
}

/**
 * Whether a dependency range names a git repository. What is not git is
 * listed, and the rest is git, so an unknown form is refused, not let through.
 */
export function isGitSpec(spec: string): boolean {
  if (/^(?:npm:|file:|\.|\/|~\/|[a-z]:)/i.test(spec)) return false
  if (/^https?:/i.test(spec)) {
    let url: URL
    try {
      url = new URL(spec)
    } catch {
      return true
    }
    const files = GIT_HOST_FILES[url.hostname.replace(/^www\./, '')]
    return files != null && !files.test(url.pathname)
  }
  return /[/:]/.test(spec)
}

/** An entry's package name: its alias target's, or its install path's. */
export function packageName(key: string, entry: LockEntry): string {
  return (
    entry.name ??
    key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length)
  )
}

/** Whether npm downloads the entry itself, so its source must be pinned. */
const downloaded = (key: string, entry: LockEntry): boolean =>
  key.startsWith('node_modules/') &&
  entry.link !== true &&
  entry.inBundle !== true &&
  entry.extraneous !== true

/**
 * Drops what the seed carried over that no install places: the app's own
 * local packages, and entries npm marks extraneous.
 */
export function dropUninstalled(lock: Lockfile): void {
  lock.packages = Object.fromEntries(
    Object.entries(lock.packages).filter(
      ([key, entry]) =>
        key === '' ||
        (key.startsWith('node_modules/') && entry.extraneous !== true)
    )
  )
}

/**
 * Fills what the lock leaves out of each downloaded entry, from the
 * registry's record of its exact version: the source of one that has none,
 * and the integrity of a registry source. Any other source stays as it is.
 */
export async function fillFromRegistry(
  lock: Lockfile,
  fetchJson: (url: string) => Promise<any>,
  concurrency = 16
): Promise<number> {
  const missing = Object.entries(lock.packages).filter(
    ([key, entry]) =>
      downloaded(key, entry) &&
      entry.version != null &&
      (entry.resolved == null ||
        (entry.integrity == null && entry.resolved.startsWith(REGISTRY)))
  )
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < missing.length) {
      const [key, entry] = missing[next++]
      const name = packageName(key, entry)
      const url = `${REGISTRY}${name.replace('/', '%2f')}/${String(
        entry.version
      )}`
      const { dist } = await fetchJson(url)
      if (
        typeof dist?.tarball !== 'string' ||
        typeof dist?.integrity !== 'string'
      ) {
        throw new Error(`${url} gives no tarball and integrity`)
      }
      entry.resolved ??= dist.tarball
      entry.integrity ??= dist.integrity
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  return missing.length
}

/** Why the app's lock does not vouch for an entry, if it does not. */
function entryRefusal(
  entry: LockEntry,
  candidates: LockEntry[]
): string | undefined {
  const { resolved, integrity } = entry
  if (candidates.length === 0) return "not a version the app's lock holds"
  const notTheApps = `${String(
    resolved
  )} is not the source the app's lock records`
  if (resolved != null && isGitSpec(resolved)) {
    if (!isPinnedGit(resolved))
      return `${resolved} is a git address with no pinned commit`
    if (!isTarballGit(resolved))
      return `${resolved} is not in the form npm installs without git`
    return candidates.some(
      a => a.resolved === resolved && a.integrity === integrity
    )
      ? undefined
      : notTheApps
  }
  if (resolved == null || integrity == null)
    return 'no resolved URL and integrity'
  const vouched = candidates.some(a =>
    a.resolved == null
      ? // A version the app's lock names without its source: the registry's.
        resolved.startsWith(REGISTRY)
      : // The very file the app installs.
        a.resolved === resolved &&
        (a.integrity == null || a.integrity === integrity)
  )
  return vouched ? undefined : notTheApps
}

/** Where npm finds a dependency of the entry at `key`: the nearest one up. */
function placedKey(
  lock: Lockfile,
  key: string,
  name: string
): string | undefined {
  for (let from = key; ; ) {
    const candidate = `${from === '' ? '' : `${from}/`}node_modules/${name}`
    if (lock.packages[candidate] != null) return candidate
    if (from === '') return
    from = from.slice(0, Math.max(0, from.lastIndexOf('/node_modules/')))
  }
}

/**
 * The range npm resolves a dependency by: an override's, where the stage has
 * one under its plain name. Other override forms are not followed, and
 * publish:cli keeps none; judging the package's own range can only refuse.
 */
function effectiveSpec(
  manifest: StageManifest,
  name: string,
  spec: string
): string {
  const override = manifest.overrides?.[name]
  if (typeof override !== 'string') return spec
  if (!override.startsWith('$')) return override
  const ref = override.slice(1)
  return (
    manifest.devDependencies?.[ref] ??
    manifest.optionalDependencies?.[ref] ??
    manifest.dependencies?.[ref] ??
    manifest.peerDependencies?.[ref] ??
    spec
  )
}

/**
 * Every entry of the shrinkwrap the app's lock does not vouch for, and every
 * dependency on a git repository that is pinned to no commit.
 */
export function shrinkwrapRefusals(
  app: Lockfile,
  wrap: Lockfile,
  manifest: StageManifest = {}
): string[] {
  const idOf = (key: string, entry: LockEntry): string =>
    `${packageName(key, entry)}@${String(entry.version)}`
  const tested = new Map<string, LockEntry[]>()
  for (const [key, entry] of Object.entries(app.packages)) {
    if (key === '') continue
    const id = idOf(key, entry)
    tested.set(id, [...(tested.get(id) ?? []), entry])
  }

  // By install path, so an entry is refused once, for the first reason.
  const refusals = new Map<string, string>()
  for (const [key, entry] of Object.entries(wrap.packages)) {
    if (!downloaded(key, entry)) continue
    const reason = entryRefusal(entry, tested.get(idOf(key, entry)) ?? [])
    if (reason != null) refusals.set(key, reason)
  }

  // A git dependency whose entry records no source would have been filled
  // from the registry, which does not satisfy it: npm would go and ask the
  // repository for its default branch.
  for (const [parentKey, parent] of Object.entries(wrap.packages)) {
    const ranges = { ...parent.dependencies, ...parent.optionalDependencies }
    for (const [name, range] of Object.entries(ranges)) {
      const spec = effectiveSpec(manifest, name, range)
      if (!isGitSpec(spec)) continue
      const key = placedKey(wrap, parentKey, name)
      if (key == null || refusals.has(key)) continue
      const entry = wrap.packages[key]
      if (!downloaded(key, entry) || isPinnedGit(entry.resolved ?? '')) continue
      const by = parentKey === '' ? 'the package' : parentKey
      refusals.set(
        key,
        `asked for by ${by} as ${spec}, and pinned to no commit`
      )
    }
  }
  return [...refusals].map(
    ([key, reason]) => `${key} (${idOf(key, wrap.packages[key])}): ${reason}`
  )
}

/** A registry document, with two retries for a dropped connection. */
async function fetchRegistryJson(url: string): Promise<any> {
  for (let attempt = 0; ; ++attempt) {
    try {
      const response = await fetch(url)
      if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
      return await response.json()
    } catch (error: unknown) {
      if (attempt >= 2) throw error
    }
  }
}

/**
 * Runs the installer's `npm ci` in the stage as a dry run, which writes no
 * node_modules, and throws with npm's output when npm refuses.
 */
export async function npmCiDryRun(stage: string): Promise<void> {
  const args = [...NPM_CI_ARGS, '--dry-run']
  try {
    await run('npm', args, {
      cwd: stage,
      // Named, because a test's process.env is Jest's copy, not the default.
      env: process.env,
      maxBuffer: 64 * 1024 * 1024
    })
  } catch (error: any) {
    const output = `${error.stdout ?? ''}${error.stderr ?? ''}`.trim()
    throw new Error(
      `npm ${args.join(' ')} failed in the staged package, so no release ` +
        `of it would install:\n${output === '' ? error.message : output}`
    )
  }
}

export interface FinishOptions {
  fetchJson?: (url: string) => Promise<any>
  /** Throws when npm would not install the stage: `npmCiDryRun` by default. */
  checkInstall?: (stage: string) => Promise<void>
  log?: (text: string) => void
  error?: (text: string) => void
}

/**
 * Fills and checks the stage's npm-shrinkwrap.json against the app's lock,
 * then tries its install, and returns the exit code: 1 when it refuses an
 * entry, naming each, or when the install fails.
 */
export async function finishShrinkwrap(
  stage: string,
  appLockFile: string,
  options: FinishOptions = {}
): Promise<number> {
  const {
    fetchJson = fetchRegistryJson,
    checkInstall = npmCiDryRun,
    log = console.log,
    error = console.error
  } = options
  const readJson = (file: string): any =>
    JSON.parse(fs.readFileSync(file, 'utf8'))
  const file = path.join(stage, 'npm-shrinkwrap.json')
  const wrap: Lockfile = readJson(file)
  const app: Lockfile = readJson(appLockFile)
  const manifest: StageManifest = readJson(path.join(stage, 'package.json'))
  dropUninstalled(wrap)
  const filled = await fillFromRegistry(wrap, fetchJson)
  fs.writeFileSync(file, JSON.stringify(wrap, null, 2) + '\n')
  const refusals = shrinkwrapRefusals(app, wrap, manifest)
  if (refusals.length > 0) {
    error(
      `npm-shrinkwrap.json holds ${refusals.length} entries the app's ` +
        'package-lock.json does not vouch for, so the CLI would install a ' +
        'tree the app never tested:'
    )
    for (const refusal of refusals) error(`  ${refusal}`)
    return 1
  }
  const count = Object.keys(wrap.packages).length - 1
  log(
    `npm-shrinkwrap.json: ${count} entries, each the app's (${filled} sources filled from the registry)`
  )
  try {
    await checkInstall(stage)
  } catch (failure: unknown) {
    error(failure instanceof Error ? failure.message : String(failure))
    return 1
  }
  log("npm ci --dry-run: the staged package installs with install.sh's flags")
  return 0
}

export async function main(argv: string[]): Promise<number> {
  const [stage, appLockFile] = argv
  if (stage == null || appLockFile == null) {
    console.error('usage: cliShrinkwrap.ts <stage> <app package-lock.json>')
    return 2
  }
  return await finishShrinkwrap(stage, appLockFile)
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    code => {
      process.exitCode = code
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error)
      process.exitCode = 1
    }
  )
}
