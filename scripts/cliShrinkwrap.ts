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
 * the lock does record is never replaced: a git dependency usually has no
 * integrity, and its `resolved` holds the commit the app pins, which the
 * registry's tarball of the same version does not satisfy.
 *
 * It then checks every entry the CLI's install places:
 *
 *   - its name and version are an entry of the app's lock;
 *   - a git source is the app's own, pinned to a full commit, in the form
 *     install.sh's npm fetches as one tarball, so an install needs no git;
 *   - any other source has an integrity, and is the one the app's lock
 *     records, or https://registry.npmjs.org/ where the lock records none;
 *   - a dependency asked for as a git repository is a pinned git source.
 *
 * It refuses any override but a plain range under a plain package name, too:
 * it does not follow nested ones or those for a `name@range`, so one could
 * hide a git dependency pinned to no commit.
 *
 * It refuses a git source with a `prepare` script, which npm runs on the
 * user's machine whatever --ignore-scripts says, reading the scripts from the
 * packages installed beside the app's lock.
 *
 * Last, it tries the `npm ci` install.sh runs in the stage, as a dry run: the
 * same arguments, with the version of npm the release's runtime carries. So a
 * package that npm would refuse to install is never packed.
 *
 * `scripts/cliShrinkwrap.ts <stage> <app package-lock.json>` fills the
 * stage's shrinkwrap in place, and exits 1 naming every entry it refuses, or
 * with npm's output when `npm ci` fails.
 */
import { execFile } from 'child_process'
import fs from 'fs'
import path from 'path'
import { promisify } from 'util'

import { CLI_NODE, fetchBytes, HttpError, NPM_CI_ARGS } from './buildCliRelease'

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
 * The git hosts whose pinned commits the runtime's npm fetches as tarballs.
 * gitlab.com is not one: the npm `CLI_NODE` carries asks it for an address
 * it answers with 404, and then runs git.
 */
const TARBALL_HOSTS = [
  'github.com',
  'gist.github.com',
  'bitbucket.org',
  'git.sr.ht'
]

/**
 * Whether install.sh's npm fetches a git source as one tarball. This is the
 * one form npm itself records for a host it knows. For another host, or a
 * 64-digit commit, npm runs git, which a user's machine may not have. Another
 * spelling of a known host it rewrites to this form before it looks in the
 * list install.sh takes from the lock, so it would not find the source there
 * and would install the package's dev tree.
 */
export function isTarballGit(resolved: string): boolean {
  const match = /^git\+ssh:\/\/git@([^/]+)\/[^#]+\.git#[0-9a-f]{40}$/.exec(
    resolved
  )
  return match != null && TARBALL_HOSTS.includes(match[1])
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

/** A registry document, or undefined when the registry does not have it. */
export type FetchJson = (url: string) => Promise<any>

export interface Filled {
  /** How many entries it filled. */
  count: number
  /** The install paths of the entries the registry does not have. */
  absent: Set<string>
}

/**
 * Fills what the lock leaves out of each downloaded entry, from the
 * registry's record of its exact version: the source of one that has none,
 * and the integrity of a registry source. Any other source stays as it is, and
 * so does an entry the registry does not have, for the checks to refuse.
 */
export async function fillFromRegistry(
  lock: Lockfile,
  fetchJson: FetchJson,
  concurrency = 16
): Promise<Filled> {
  const missing = Object.entries(lock.packages).filter(
    ([key, entry]) =>
      downloaded(key, entry) &&
      entry.version != null &&
      (entry.resolved == null ||
        (entry.integrity == null && entry.resolved.startsWith(REGISTRY)))
  )
  let next = 0
  const filled: Filled = { count: 0, absent: new Set() }
  const worker = async (): Promise<void> => {
    while (next < missing.length) {
      const [key, entry] = missing[next++]
      const name = packageName(key, entry)
      const url = `${REGISTRY}${name.replace('/', '%2f')}/${String(
        entry.version
      )}`
      const found = await fetchJson(url)
      if (found == null) {
        filled.absent.add(key)
        continue
      }
      const { dist } = found
      if (
        typeof dist?.tarball !== 'string' ||
        typeof dist?.integrity !== 'string'
      ) {
        throw new Error(`${url} gives no tarball and integrity`)
      }
      entry.resolved ??= dist.tarball
      entry.integrity ??= dist.integrity
      ++filled.count
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  return filled
}

/** Why the app's lock does not vouch for an entry, if it does not. */
function entryRefusal(
  entry: LockEntry,
  candidates: LockEntry[],
  absent: boolean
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
      return `${resolved} is not in a form install.sh's npm fetches as one tarball`
    return candidates.some(
      a => a.resolved === resolved && a.integrity === integrity
    )
      ? undefined
      : notTheApps
  }
  if (resolved == null || integrity == null) {
    const lacks = []
    if (resolved == null) lacks.push('resolved URL')
    if (integrity == null) lacks.push('integrity')
    const why = absent ? ', and the npm registry has no such version' : ''
    return `no ${lacks.join(' and ')}${why}`
  }
  // The very file the app installs, or the registry's, for a version the
  // app's lock names without its source. An integrity it records must match.
  const vouched = candidates.some(
    a =>
      (a.resolved == null
        ? resolved.startsWith(REGISTRY)
        : a.resolved === resolved) &&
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
 * one under its plain name, except '' and '*', which npm ignores. An object,
 * or a `name@range` key, is not followed here: shrinkwrapRefusals refuses a
 * stage that has one.
 */
function effectiveSpec(
  manifest: StageManifest,
  name: string,
  spec: string
): string {
  const override = manifest.overrides?.[name]
  if (typeof override !== 'string' || override === '' || override === '*')
    return spec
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

/** Where an override's key turns from its package's name to a range, or -1. */
const rangeStart = (key: string): number => key.indexOf('@', 1)

/**
 * The app's overrides that shape the shrinkwrap's tree: those for a package
 * it places. One for a `name@range` stays, for shrinkwrapRefusals to refuse.
 */
export function shapingOverrides(
  overrides: Record<string, unknown>,
  wrap: Lockfile
): Record<string, unknown> {
  const placed = new Set(
    Object.keys(wrap.packages).map(key => packageName(key, {}))
  )
  return Object.fromEntries(
    Object.entries(overrides).filter(([key]) => {
      const at = rangeStart(key)
      return placed.has(at < 0 ? key : key.slice(0, at))
    })
  )
}

/**
 * Every entry of the shrinkwrap the app's lock does not vouch for, every
 * dependency on a git repository that is pinned to no commit, and every
 * override whose ranges are not followed, which could hide such a dependency.
 * `absent` is what fillFromRegistry found the registry to lack.
 */
export function shrinkwrapRefusals(
  app: Lockfile,
  wrap: Lockfile,
  manifest: StageManifest = {},
  absent: ReadonlySet<string> = new Set()
): string[] {
  const idOf = (key: string, entry: LockEntry): string =>
    `${packageName(key, entry)}@${String(entry.version)}`
  const tested = new Map<string, LockEntry[]>()
  for (const [key, entry] of Object.entries(app.packages)) {
    if (key === '') continue
    const id = idOf(key, entry)
    tested.set(id, [...(tested.get(id) ?? []), entry])
  }

  // A git dependency whose entry records no source would have been filled
  // from the registry, which does not satisfy it: npm would go and ask the
  // repository for its default branch. By install path, for the first parent.
  const unpinned = new Map<string, string>()
  for (const [parentKey, parent] of Object.entries(wrap.packages)) {
    const ranges = { ...parent.dependencies, ...parent.optionalDependencies }
    for (const [name, range] of Object.entries(ranges)) {
      const spec = effectiveSpec(manifest, name, range)
      if (!isGitSpec(spec)) continue
      const key = placedKey(wrap, parentKey, name)
      if (key == null || unpinned.has(key)) continue
      const entry = wrap.packages[key]
      if (!downloaded(key, entry) || isPinnedGit(entry.resolved ?? '')) continue
      const by = parentKey === '' ? 'the package' : parentKey
      unpinned.set(
        key,
        `asked for by ${by} as ${spec}, and pinned to no commit`
      )
    }
  }
  // Each entry is refused once. Where it has no source at all, what asks for
  // it as a git repository says more than that.
  const refusals: string[] = []
  for (const [key, entry] of Object.entries(wrap.packages)) {
    if (!downloaded(key, entry)) continue
    const id = idOf(key, entry)
    const own = entryRefusal(entry, tested.get(id) ?? [], absent.has(key))
    const asked = unpinned.get(key)
    const reason = entry.resolved == null ? asked ?? own : own ?? asked
    if (reason != null) refusals.push(`${key} (${id}): ${reason}`)
  }
  const unfollowed = Object.entries(manifest.overrides ?? {})
    .filter(
      ([key, override]) => typeof override !== 'string' || rangeStart(key) >= 0
    )
    .map(
      ([key]) =>
        `the override of ${key}: not a plain range under a plain name, so ` +
        'it is not followed and could hide an unpinned git dependency'
    )
  return [...unfollowed, ...refusals]
}

const fetchRegistryJson: FetchJson = async url => {
  try {
    return JSON.parse((await fetchBytes(url)).toString('utf8'))
  } catch (error: unknown) {
    if (error instanceof HttpError) {
      if (error.status === 404) return
      throw error
    }
    // Neither fetch's own error nor JSON.parse's names the URL, and fetch
    // keeps what went wrong in its cause.
    const { cause, message } = error as { cause?: unknown; message?: string }
    const reason = cause instanceof Error ? ` (${cause.message})` : ''
    throw Object.assign(
      new Error(`${url}: ${message ?? String(error)}${reason}`),
      { cause: error }
    )
  }
}

/** What npm reads of a git dependency to decide whether to prepare it. */
export interface PreparedManifest {
  scripts?: Record<string, string>
  workspaces?: unknown
}

/** The scripts npm prepares a git dependency for, from pacote's lib/git.js. */
const PREPARED_SCRIPTS = [
  'postinstall',
  'build',
  'preinstall',
  'install',
  'prepack',
  'prepare'
]

/** Gives the package.json installed at a path of the app's lock, if any. */
export type ReadManifest = (key: string) => PreparedManifest | undefined

/** Reads the packages installed beside the app's lock. */
export const installedManifests =
  (appLockFile: string): ReadManifest =>
  key => {
    const file = path.join(path.dirname(appLockFile), key, 'package.json')
    return fs.existsSync(file)
      ? JSON.parse(fs.readFileSync(file, 'utf8'))
      : undefined
  }

/**
 * The shrinkwrap's git sources whose package.json `matches`. A lock does not
 * record a package's scripts, so they are read from the installed package, and
 * a source with none to read matches.
 */
function gitSourcesWhere(
  app: Lockfile,
  wrap: Lockfile,
  readManifest: ReadManifest,
  matches: (manifest: PreparedManifest) => boolean
): string[] {
  const sources = Object.values(wrap.packages)
    .map(entry => entry.resolved ?? '')
    .filter(resolved => /^git[+:]/.test(resolved))
  return [...new Set(sources)].filter(source => {
    const key = Object.keys(app.packages).find(
      key => app.packages[key].resolved === source
    )
    const manifest = key == null ? undefined : readManifest(key)
    return manifest == null || matches(manifest)
  })
}

/**
 * The shrinkwrap's git sources that npm 10 and 11 prepare: before they pack
 * one, they install that package's own dev tree, which no lockfile pins.
 * install.sh stops that, but nothing in a package can stop it for their
 * `npm install -g` or `npx`. (npm 12 installs a published package without its
 * shrinkwrap, and refuses git dependencies by default.)
 */
export function preparedGitSources(
  app: Lockfile,
  wrap: Lockfile,
  readManifest: ReadManifest
): string[] {
  return gitSourcesWhere(
    app,
    wrap,
    readManifest,
    manifest =>
      manifest.workspaces != null ||
      PREPARED_SCRIPTS.some(name => manifest.scripts?.[name] != null)
  )
}

/** The npm install.sh runs, as a package. */
const RUNTIME_NPM = `npm@${CLI_NODE.npm}`

/** Whether a command ran to its end, how it stopped, and what it printed. */
function commandFailure(error: unknown): {
  exited: boolean
  reason: string
  output: string
} {
  const { code, message, signal, stderr, stdout } = error as {
    code?: number | string | null
    message?: string
    signal?: string | null
    stderr?: string
    stdout?: string
  }
  const exited = typeof code === 'number'
  let reason = message ?? String(error)
  if (exited) reason = `exit code ${code}`
  // A string code is Node's own, and its message says more than the signal.
  else if (typeof code !== 'string' && signal != null)
    reason = `killed by ${signal}`
  const output = `${stdout ?? ''}${stderr ?? ''}`.trim()
  return { exited, reason, output: output === '' ? '' : `\n${output}` }
}

/**
 * Tries the installer's `npm ci` in the stage as a dry run, which writes no
 * node_modules, and throws with npm's output when it fails. The npm on the
 * PATH only fetches and starts the runtime's version, because another version
 * can judge a tree differently: npm 12 does not read npm-shrinkwrap.json.
 */
export async function npmCiDryRun(stage: string): Promise<void> {
  const npm = async (args: string[]): Promise<void> => {
    await run('npm', ['exec', '--yes', '--', RUNTIME_NPM, ...args], {
      cwd: stage,
      // Named, because a test's process.env is Jest's copy, not the default.
      env: process.env,
      maxBuffer: 64 * 1024 * 1024
    })
  }
  // On its own, so that failing to fetch or start it is not taken for npm
  // refusing the package.
  try {
    await npm(['--version'])
  } catch (error: unknown) {
    const { reason, output } = commandFailure(error)
    throw Object.assign(
      new Error(
        `Could not run ${RUNTIME_NPM}, the npm install.sh runs, to try the ` +
          `staged package's install (${reason})${output}`
      ),
      { cause: error }
    )
  }
  const args = [...NPM_CI_ARGS, '--dry-run']
  try {
    await npm(args)
  } catch (error: unknown) {
    const { exited, reason, output } = commandFailure(error)
    const meaning = exited
      ? 'so no release of it would install'
      : 'before npm could judge it'
    throw Object.assign(
      new Error(
        `${RUNTIME_NPM} ${args.join(' ')} failed in the staged package ` +
          `(${reason}), ${meaning}${output}`
      ),
      { cause: error }
    )
  }
}

export interface FinishOptions {
  fetchJson?: FetchJson
  /** Throws when npm would not install the stage: `npmCiDryRun` by default. */
  checkInstall?: (stage: string) => Promise<void>
  log?: (text: string) => void
  error?: (text: string) => void
}

/**
 * Fills and checks the stage's npm-shrinkwrap.json against the app's lock,
 * then tries its install, and returns the exit code: 1 when it refuses an
 * entry or a git source's `prepare` script, naming each, or when the install
 * fails.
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
  const refusals = shrinkwrapRefusals(app, wrap, manifest, filled.absent)
  if (refusals.length > 0) {
    error(
      "The app's package-lock.json does not vouch for the staged package " +
        `(${refusals.length} refused), so the CLI could install a tree the ` +
        'app never tested:'
    )
    for (const refusal of refusals) error(`  ${refusal}`)
    return 1
  }
  const preparing = gitSourcesWhere(
    app,
    wrap,
    installedManifests(appLockFile),
    manifest => manifest.scripts?.prepare != null
  )
  if (preparing.length > 0) {
    error(
      'These git dependencies have a `prepare` script, which npm would run on ' +
        "each user's machine despite --ignore-scripts, or are not installed " +
        "beside the app's package-lock.json, so their scripts cannot be read:"
    )
    for (const source of preparing) error(`  ${source}`)
    return 1
  }
  const count = Object.keys(wrap.packages).length - 1
  log(
    `npm-shrinkwrap.json: ${count} entries, each the app's (${filled.count} sources filled from the registry)`
  )
  try {
    await checkInstall(stage)
  } catch (failure: unknown) {
    error(failure instanceof Error ? failure.message : String(failure))
    return 1
  }
  log(
    "npm ci --dry-run: the staged package installs with install.sh's npm version and flags"
  )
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
