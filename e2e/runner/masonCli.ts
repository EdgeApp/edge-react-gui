// The `mason` binary the runner runs (`mason ssh`, `mason scp`,
// `mason ssh-config`): a mason-cli release in masonRelease.json's range,
// never PATH's. (The file is not mason.json or masonCli.json: Node's require
// tries `.json` before `.ts`, so `require('./mason')` would load it in
// mason.ts's place.)
//
//   1. MASON_CLI_BIN when set: a whole bundle's bin/mason, with its drivers/
//      beside bin/ (a lone binary is refused);
//   2. else the newest published release in the range (`^2.3.0`: any 2.x
//      from 2.3.0, never 3.0), as GitHub lists them once per process. When
//      the listing fails, the newest whole bundle already cached in the range
//      is used instead. Its bundle for this platform lives under
//      ~/.cache/edge-e2e/mason/<version>/<os>-<arch>/: fetched once, checked
//      against the SHA-256 the release's SHA256SUMS.cli names, unpacked into
//      this run's own temporary directory beside it and renamed into place. A
//      download whose SHA-256 differs is never unpacked. Two runs unpacking at
//      once both end with the one bundle the first rename put in place.

import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { maxSatisfying, valid } from 'semver'

import { Blocked, HarnessFault } from './errors'
import { type Exec, execFile } from './exec'
import spec from './masonRelease.json'

/** Which mason-cli releases the runner takes, and where they are listed and served. */
export interface MasonCliSpec {
  /** A semver range: minor and patch releases of one major. */
  range: string
  /** GitHub's release listing. */
  releases: string
  /** Where each release's assets are, under v<version>/. */
  download: string
}

export const MASON_CLI: MasonCliSpec = spec

/** One release: its version, where its assets are, and their SHA-256s once read. */
export interface MasonRelease {
  version: string
  release: string
  sha256?: Record<string, string>
}

/** The release's bundle for a platform, `mason-cli-<version>-<os>-<arch>.tar.gz`. */
export const bundleName = (os: string, arch: string, version: string): string =>
  `mason-cli-${version}-${os}-${arch}.tar.gz`

/** The `drivers/` beside the `bin/` a binary sits in, where the CLI finds them. */
export const driversOf = (bin: string): string =>
  resolve(dirname(bin), '..', 'drivers')

/** Where every release's bundles are unpacked, one directory per version. */
export const masonCliRoot = (env: NodeJS.ProcessEnv): string =>
  join(env.HOME ?? homedir(), '.cache', 'edge-e2e', 'mason')

/** Where a release's bundle for a platform is unpacked. */
export function masonCliDir(
  env: NodeJS.ProcessEnv,
  os: string,
  arch: string,
  version: string
): string {
  return join(masonCliRoot(env), version, `${os}-${arch}`)
}

/** The bundle's bin/mason under a release's platform directory. */
const binIn = (dir: string, version: string): string =>
  join(dir, `mason-cli-${version}`, 'bin', 'mason')

const whole = (path: string): boolean =>
  existsSync(path) && existsSync(driversOf(path))

export type FetchBytes = (url: string) => Promise<Buffer>

/** Fetches a URL's bytes, following redirects; any answer but 200 is a fault. */
export const fetchBytes: FetchBytes = async url => {
  const reply = await fetch(url, { redirect: 'follow' })
  if (reply.status !== 200)
    throw new HarnessFault(`${url} answered ${reply.status}`)
  return Buffer.from(await reply.arrayBuffer())
}

export interface MasonCliOptions {
  env?: NodeJS.ProcessEnv
  os?: string
  arch?: string
  fetchBytes?: FetchBytes
  exec?: Exec
  /** A release to use as it is, instead of the newest in the range. */
  release?: MasonRelease
  spec?: MasonCliSpec
  say?: (line: string) => void
}

/**
 * The newest published release in the range, from GitHub's listing: drafts,
 * pre-releases and tags that are no version are skipped.
 */
export async function newestRelease(
  spec: MasonCliSpec,
  fetch: FetchBytes
): Promise<MasonRelease> {
  let listed: unknown
  try {
    listed = JSON.parse((await fetch(spec.releases)).toString('utf8'))
  } catch (error) {
    throw new HarnessFault(
      `could not list mason-cli releases: ${String(
        error instanceof Error ? error.message : error
      )}`
    )
  }
  if (!Array.isArray(listed))
    throw new HarnessFault(`${spec.releases} answered no list of releases`)
  const versions: string[] = []
  for (const row of listed) {
    if (row?.draft === true || row?.prerelease === true) continue
    const version = valid(String(row?.tag_name ?? '').replace(/^v/, ''))
    if (version != null) versions.push(version)
  }
  const version = maxSatisfying(versions, spec.range)
  if (version == null)
    throw new Blocked(
      `no published mason-cli release is in ${spec.range} (listed: ${
        versions.length > 0 ? versions.join(', ') : 'none'
      })`
    )
  return { version, release: `${spec.download}/v${version}` }
}

/** The newest release in the range with a whole bundle for this platform already cached. */
export function newestCached(
  env: NodeJS.ProcessEnv,
  os: string,
  arch: string,
  spec: MasonCliSpec
): MasonRelease | undefined {
  const root = masonCliRoot(env)
  const versions = existsSync(root)
    ? readdirSync(root).filter(
        version =>
          valid(version) === version &&
          whole(binIn(masonCliDir(env, os, arch, version), version))
      )
    : []
  const version = maxSatisfying(versions, spec.range)
  return version == null
    ? undefined
    : { version, release: `${spec.download}/v${version}` }
}

/** A release's SHA256SUMS.cli: `<sha256>  <file>` per line. */
export function parseSums(text: string): Record<string, string> {
  const sums: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64})\s+\*?(\S+)\s*$/.exec(line.trim())
    if (match != null) sums[match[2]] = match[1]
  }
  return sums
}

/** Resolves the `mason` binary: the newest release in the range, fetching it once when needed. */
export async function masonCliBin(
  options: MasonCliOptions = {}
): Promise<string> {
  const env = options.env ?? process.env
  const spec = options.spec ?? MASON_CLI
  const say = options.say ?? (() => undefined)
  const fetch = options.fetchBytes ?? fetchBytes
  const given = env.MASON_CLI_BIN
  if (given != null && given !== '') {
    if (!existsSync(given))
      throw new Blocked(`MASON_CLI_BIN names ${given}, which is no file`)
    if (!existsSync(driversOf(given)))
      throw new Blocked(
        `MASON_CLI_BIN names ${given}, which has no drivers/ beside its bin/ (${driversOf(
          given
        )}): give a whole mason-cli ${spec.range} bundle's bin/mason`
      )
    return given
  }
  const os = options.os ?? process.platform
  const arch = options.arch ?? process.arch
  let release = options.release
  if (release == null) {
    try {
      release = await newestRelease(spec, fetch)
    } catch (error) {
      const cached = newestCached(env, os, arch, spec)
      if (!(error instanceof HarnessFault) || cached == null) throw error
      say(`${error.message}; using the cached mason ${cached.version}`)
      release = cached
    }
  }
  const dir = masonCliDir(env, os, arch, release.version)
  const bundle = `mason-cli-${release.version}`
  const bin = binIn(dir, release.version)
  if (whole(bin)) return bin
  if (existsSync(dir))
    throw new HarnessFault(
      `${dir} holds no whole mason-cli ${release.version} bundle (no ${bin} with drivers/ beside it): remove that directory and run again`
    )
  const name = bundleName(os, arch, release.version)
  const sums =
    release.sha256 ??
    parseSums(
      (await fetch(`${release.release}/SHA256SUMS.cli`)).toString('utf8')
    )
  const sha = sums[name]
  if (sha == null)
    throw new Blocked(
      `no mason-cli ${
        release.version
      } release for ${os}-${arch} (its SHA256SUMS.cli lists ${
        Object.keys(sums).length > 0 ? Object.keys(sums).join(', ') : 'nothing'
      })`
    )
  const url = `${release.release}/${name}`
  say(`fetching ${url}`)
  const bytes = await fetch(url)
  const got = createHash('sha256').update(bytes).digest('hex')
  if (got !== sha)
    throw new HarnessFault(
      `${name} has SHA-256 ${got}, not the ${sha} its release's SHA256SUMS.cli names; it was not unpacked`
    )
  mkdirSync(dirname(dir), { recursive: true })
  // This run's own directory beside the bundle's: two runs fetching at once
  // never share an archive or an unpacking.
  const unpacking = mkdtempSync(join(dirname(dir), `${os}-${arch}.unpacking-`))
  try {
    const archive = join(unpacking, name)
    writeFileSync(archive, bytes)
    const untar = await (options.exec ?? execFile)('tar', [
      '-xzf',
      archive,
      '-C',
      unpacking
    ])
    if (untar.code !== 0)
      throw new HarnessFault(`tar -xzf ${name} failed: ${untar.stderr.trim()}`)
    rmSync(archive, { force: true })
    if (!whole(join(unpacking, bundle, 'bin', 'mason')))
      throw new HarnessFault(
        `${name} holds no ${bundle}/bin/mason with drivers/ beside it`
      )
    try {
      renameSync(unpacking, dir)
    } catch (error) {
      // Another run put its whole bundle in place first: that one is used.
      if (!whole(bin)) throw error
      say(`mason ${release.version}: ${bin}, put in place by another run`)
      return bin
    }
  } finally {
    rmSync(unpacking, { recursive: true, force: true })
  }
  say(`mason ${release.version}: ${bin} (SHA-256 checked)`)
  return bin
}

const resolved = new Map<string, Promise<string>>()

/**
 * The binary, resolved once per process for each MASON_CLI_BIN and HOME, so
 * a run lists the releases at most once. A failed resolve is asked again
 * next time.
 */
export async function resolvedMasonBin(
  options: MasonCliOptions = {}
): Promise<string> {
  const env = options.env ?? process.env
  const key = `${env.MASON_CLI_BIN ?? ''}\u0000${env.HOME ?? homedir()}`
  let resolving = resolved.get(key)
  if (resolving == null) {
    resolving = masonCliBin(options)
    resolved.set(key, resolving)
    resolving.catch(() => resolved.delete(key))
  }
  return await resolving
}
