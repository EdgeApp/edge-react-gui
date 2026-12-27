/**
 * Builds the CLI's release: a tarball for each platform it is given (this
 * machine's by default) that installs on a machine with no Node.js, then
 * `install.sh` and `SHA256SUMS` over them all. Mason builds each platform on
 * its own OS, so each tarball carries a signer compiled for it.
 *
 * Each tarball holds three things under `edge-cli-<version>-<platform>/`:
 *
 *   - `node/`: the official Node.js runtime for that platform, npm included,
 *     the version `CLI_NODE` pins, refused unless it has the digest pinned
 *     there;
 *   - `package/`: the package `npm run publish:cli -- --out <dir>` staged,
 *     with the `npm-shrinkwrap.json` it resolved (or a `package-lock.json`
 *     resolved here, for a package without one);
 *   - `bin/edge-cli`: a launcher that runs the package with that runtime.
 *
 * The dependencies are not in the tarball. `install.sh` installs them on the
 * machine with the runtime's own npm, `npm ci` against the lockfile, so every
 * install of a release gets the dependency tree this build resolved, with
 * the native prebuilds for that machine. The Node signer is a native addon
 * for the machine that built it, so only that platform's tarball carries
 * it; the rest run without one, as an npm install without a signer does.
 *
 * `scripts/buildCliRelease.ts [--package build/cli-package] [--out build/cli-release]
 *   [--platform <platform>]…`
 */
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import fs from 'fs'
import path from 'path'
import { promisify } from 'util'

const run = promisify(execFile)

/** The platforms a release can carry, as Node.js names its builds. */
export const PLATFORMS = [
  'darwin-arm64',
  'darwin-x64',
  'linux-x64',
  'linux-arm64'
] as const
export type CliPlatform = (typeof PLATFORMS)[number]

/** The signer's file in the staged package, from `src/cli/npmMeta.ts`. */
const SIGNER = 'edge_api_signer.node'

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/** A Node.js release, and the SHA-256 of each platform's tarball of it. */
export interface CliNodeRuntime {
  version: string
  /** The npm it carries, which install.sh runs. */
  npm: string
  sha256: Partial<Record<CliPlatform, string>>
}

/**
 * The Node.js every release carries. The digests are pinned here, not read
 * from nodejs.org at build time, where the tarball and its SHASUMS256.txt
 * share an origin: a runtime whose digest this file does not hold is
 * refused. To move to another version, take the digests from that
 * release's SHASUMS256.txt.asc only after verifying its signature with a
 * key from https://github.com/nodejs/release-keys (`gpg --verify`), and
 * change them here in a reviewed commit, with the version of npm it
 * carries, which cliShrinkwrap.ts tries the staged package with. Then
 * check an install of a release built with it, as docs/EDGE_CLI.md says
 * under "Releases on GitHub": install.sh relies on npm's internal
 * `_PACOTE_NO_PREPARE_`, and a runtime whose npm lacks it is refused.
 *
 * 22.24.0: SHASUMS256.txt.asc signed by 5BE8A3F6C8A5C01D106C0AD820B1A390B168D356.
 */
export const CLI_NODE: CliNodeRuntime = {
  version: '22.24.0',
  npm: '10.9.9',
  sha256: {
    'darwin-arm64':
      '3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b',
    'darwin-x64':
      'c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741',
    'linux-arm64':
      'c43161714546e5d65752727747aa2cec49248b03429bc26d406a8c1b097cee85',
    'linux-x64':
      '041b90ba23e6cdf953295aa9eb437e4eba1e161eb492d52b63c1860ae428a463'
  }
}

/** The runtime's file that reads `_PACOTE_NO_PREPARE_`. */
const PACOTE_GIT = 'lib/node_modules/npm/node_modules/pacote/lib/git.js'

/**
 * Refuses a runtime whose npm install.sh cannot keep from installing the dev
 * tree of each git dependency, which no lockfile pins.
 */
function checkPacote(node: string): void {
  const file = path.join(node, PACOTE_GIT)
  if (
    !fs.existsSync(file) ||
    !fs.readFileSync(file, 'utf8').includes('_PACOTE_NO_PREPARE_')
  ) {
    throw new Error(
      `The runtime's ${PACOTE_GIT} does not read _PACOTE_NO_PREPARE_, which ` +
        "scripts/installCli.sh sets so npm installs no git dependency's dev tree"
    )
  }
}

/** Refuses a runtime that carries another npm than its pin names. */
function checkNpm(node: string, expected: string): void {
  const file = path.join(node, 'lib/node_modules/npm/package.json')
  const { version } = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (version !== expected) {
    throw new Error(
      `The runtime carries npm ${String(version)}, not the pinned ` +
        `${expected}, which scripts/cliShrinkwrap.ts tries the package with`
    )
  }
}

export const cliTarballName = (
  version: string,
  platform: CliPlatform
): string => `edge-cli-${version}-${platform}.tar.gz`

/**
 * The launcher every tarball carries. It runs the CLI with the runtime
 * beside it, through a symlink too, so the engine the CLI spawns
 * (`process.execPath`) is that runtime as well.
 */
export const LAUNCHER = `#!/bin/sh
# Runs the Edge CLI with the Node.js runtime that ships beside it.
dir=$(CDPATH= cd -- "$(dirname -- "$(readlink -f -- "$0" 2>/dev/null || echo "$0")")/.." && pwd)
exec "$dir/node/bin/node" "$dir/package/edgeCli.js" "$@"
`

/** This machine's platform, which a release carries by default. */
export function hostPlatform(): CliPlatform {
  const platform = `${process.platform}-${process.arch}`
  if (!(PLATFORMS as readonly string[]).includes(platform)) {
    throw new Error(`No CLI release is built for ${platform}`)
  }
  return platform as CliPlatform
}

export interface CliReleaseOptions {
  /** The package `publish:cli --out` staged. */
  packageDir: string
  out: string
  /** This machine's platform by default. */
  platforms?: readonly CliPlatform[]
  /** The Node.js each tarball carries: `CLI_NODE` by default. */
  node?: CliNodeRuntime
  /** nodejs.org/dist, or a mirror. */
  nodeSource?: string
  /** The platform the staged signer was built for: this machine's by default. */
  signerPlatform?: string
  /** `install.sh`'s source: scripts/installCli.sh by default. */
  installer?: string
  /** Writes `package-lock.json` into a package directory. */
  lock?: (dir: string) => Promise<void>
  /** A URL's bytes. */
  download?: (url: string) => Promise<Buffer>
  log?: (text: string) => void
}

export const sha256 = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex')

/** A URL answered with a status that is not a success. */
export class HttpError extends Error {
  readonly status: number

  constructor(url: string, status: number, detail = '') {
    super(`${url}: HTTP ${status}${detail === '' ? '' : ` (${detail})`}`)
    this.name = 'HttpError'
    this.status = status
  }
}

/** The most of an error's body a message quotes, in characters. */
const MAX_DETAIL = 300

/** The longest body judged for one: a page longer than this says little. */
const MAX_BODY = 8 * 1024

/**
 * What an error's body can hold that a build log must not: a credential or
 * its name, an address with a query, which may be signed, or any run of
 * characters long enough to be a key.
 */
const PRIVATE_DETAIL =
  /token|secret|signature|credential|authorization|bearer|passw|\bsig\b|key\b|key.?id|cookie|:\/\/\S*[?@]|[\w+/=.~%-]{32,}/i

/** The start of an error's body on one line, or nothing when it may be private. */
async function errorDetail(response: Response): Promise<string> {
  try {
    const body = await response.text()
    if (body.length > MAX_BODY) return 'body withheld, it is too long'
    const text = body
      .replace(/<[^>]*>/g, ' ')
      .replace(/[\s\p{C}]+/gu, ' ')
      .trim()
    // Judged whole and with its markup, since a tag can be all that names a
    // secret, and as it would be quoted.
    if (PRIVATE_DETAIL.test(body) || PRIVATE_DETAIL.test(text)) {
      return 'body withheld, it may be private'
    }
    return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text
  } catch {
    // The status is the error, whatever becomes of its body.
    return ''
  }
}

/** Why a fetch failed: its own message says no more than `fetch failed`. */
function causeOf(error: unknown): string {
  const { cause } = error as { cause?: unknown }
  if (cause == null) return ''
  const { code, errors, message } = cause as {
    code?: string
    /** Every address tried, when a host has more than one. */
    errors?: Array<{ message?: string }>
    message?: string
  }
  const tried = (errors ?? []).map(one => one.message ?? '').join(', ')
  const reason = [message, tried, code].find(
    text => text != null && text !== ''
  )
  return ` (${reason ?? 'no reason given'})`
}

/**
 * What `read` makes of a URL's bytes, with two retries for a dropped
 * connection, an error status, or bytes `read` throws on, such as a proxy's
 * page. A 404 is an answer, and is not asked for again.
 */
export async function fetchParsed<T>(
  url: string,
  read: (bytes: Buffer) => T
): Promise<T> {
  let last: unknown
  for (let attempt = 0; attempt < 3; ++attempt) {
    try {
      const response = await fetch(url)
      if (!response.ok) {
        throw new HttpError(url, response.status, await errorDetail(response))
      }
      return read(Buffer.from(await response.arrayBuffer()))
    } catch (error: unknown) {
      if (error instanceof HttpError) {
        if (error.status === 404) throw error
        last = error
        continue
      }
      // Neither fetch's own error nor a parser's names the URL.
      const { message } = error as { message?: string }
      last = Object.assign(
        new Error(`${url}: ${message ?? String(error)}${causeOf(error)}`),
        { cause: error }
      )
    }
  }
  throw last
}

/** A URL's bytes, fetched as `fetchParsed` does. */
export const fetchBytes = async (url: string): Promise<Buffer> =>
  await fetchParsed(url, bytes => bytes)

/**
 * npm's arguments for a package's lockfile, into `package-lock.json`, as
 * `npm ci` will read it. publish:cli resolves its npm-shrinkwrap.json with
 * the same arguments, seeded with the app's package-lock.json, so it keeps
 * the app's versions. Peers resolve as this repository's .npmrc resolves
 * them, with legacy peers, which a directory outside it does not read: the
 * app's tree satisfies its dependencies only that way, so a strict lock
 * would move hundreds of them off the versions the app tested. `npm ci`
 * of the lock takes `--legacy-peer-deps` for the same reason.
 */
export const NPM_LOCK_ARGS = [
  'install',
  '--package-lock-only',
  '--ignore-scripts',
  '--legacy-peer-deps',
  '--no-audit',
  '--no-fund'
]

/**
 * npm's arguments for installing a release's dependencies, as
 * scripts/installCli.sh passes them. scripts/cliShrinkwrap.ts tries the
 * staged package with the same ones, and the same version of npm, before it
 * is packed.
 */
export const NPM_CI_ARGS = [
  'ci',
  '--omit=dev',
  '--omit=peer',
  '--ignore-scripts',
  '--legacy-peer-deps',
  '--no-audit',
  '--no-fund'
]

async function npmLock(dir: string): Promise<void> {
  await run('npm', NPM_LOCK_ARGS, { cwd: dir, maxBuffer: 64 * 1024 * 1024 })
}

/** Builds the release into `options.out` and returns its files. */
export async function buildCliRelease(
  options: CliReleaseOptions
): Promise<string[]> {
  const log = options.log ?? (() => {})
  const download = options.download ?? fetchBytes
  const pin = options.node ?? CLI_NODE
  const nodeSource = options.nodeSource ?? 'https://nodejs.org/dist'
  const signerPlatform =
    options.signerPlatform ?? `${process.platform}-${process.arch}`
  const installer = options.installer ?? path.join(__dirname, 'installCli.sh')

  const { version } = JSON.parse(
    fs.readFileSync(path.join(options.packageDir, 'package.json'), 'utf8')
  ) as { version: string }
  if (!SEMVER.test(version)) {
    throw new Error(`The staged package's version ${version} is not semver`)
  }

  fs.mkdirSync(options.out, { recursive: true })
  const work = path.join(options.out, '.work')
  fs.rmSync(work, { recursive: true, force: true })
  fs.mkdirSync(work, { recursive: true })

  try {
    // The package and its lockfile, once for every platform. A staged
    // package brings its npm-shrinkwrap.json, which npm ci reads as it reads
    // a package-lock.json, so a release installs the tree it holds.
    const staged = path.join(work, 'package')
    fs.cpSync(options.packageDir, staged, { recursive: true })
    if (fs.existsSync(path.join(staged, 'npm-shrinkwrap.json'))) {
      log("Installing from the package's npm-shrinkwrap.json\n")
    } else {
      log('Resolving the dependency tree into package-lock.json\n')
      await (options.lock ?? npmLock)(staged)
      if (!fs.existsSync(path.join(staged, 'package-lock.json'))) {
        throw new Error('No package-lock.json was written for the package')
      }
    }

    const runtimes = `${nodeSource}/v${pin.version}`
    const files: string[] = []
    for (const platform of options.platforms ?? [hostPlatform()]) {
      const top = `edge-cli-${version}-${platform}`
      const root = path.join(work, platform, top)
      fs.mkdirSync(root, { recursive: true })

      const runtime = `node-v${pin.version}-${platform}.tar.gz`
      const expected = pin.sha256[platform]
      if (expected == null) {
        throw new Error(`No digest is pinned for ${runtime}`)
      }
      log(`Fetching ${runtime}\n`)
      const bytes = await download(`${runtimes}/${runtime}`)
      if (sha256(bytes) !== expected) {
        throw new Error(`${runtime} does not match its pinned digest`)
      }
      const archive = path.join(work, runtime)
      fs.writeFileSync(archive, bytes)
      const node = path.join(root, 'node')
      fs.mkdirSync(node)
      await run('tar', ['-xzf', archive, '-C', node, '--strip-components', '1'])
      checkNpm(node, pin.npm)
      checkPacote(node)
      // npm stays: install.sh installs the dependencies with it. The headers
      // and manuals do not, since no dependency is compiled on install.
      for (const extra of ['include', 'share', 'CHANGELOG.md', 'README.md']) {
        fs.rmSync(path.join(node, extra), { recursive: true, force: true })
      }

      fs.cpSync(staged, path.join(root, 'package'), { recursive: true })
      if (platform !== signerPlatform) {
        fs.rmSync(path.join(root, 'package', SIGNER), { force: true })
      }
      fs.mkdirSync(path.join(root, 'bin'))
      fs.writeFileSync(path.join(root, 'bin', 'edge-cli'), LAUNCHER, {
        mode: 0o755
      })

      const tarball = path.join(options.out, cliTarballName(version, platform))
      // No extended attributes, and on macOS no AppleDouble `._` files,
      // which Linux would unpack as real files beside each one.
      await run(
        'tar',
        ['--no-xattrs', '-czf', tarball, '-C', path.join(work, platform), top],
        { env: { ...process.env, COPYFILE_DISABLE: '1' } }
      )
      files.push(tarball)
      log(`Built ${path.basename(tarball)}\n`)
    }

    const script = path.join(options.out, 'install.sh')
    fs.copyFileSync(installer, script)
    fs.chmodSync(script, 0o755)
    files.push(script)

    const lines = files.map(
      file => `${sha256(fs.readFileSync(file))}  ${path.basename(file)}`
    )
    const sumsFile = path.join(options.out, 'SHA256SUMS')
    fs.writeFileSync(sumsFile, lines.join('\n') + '\n')
    return [...files, sumsFile]
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

async function main(argv: string[]): Promise<number> {
  const value = (flag: string): string | undefined => {
    const i = argv.indexOf(flag)
    return i < 0 ? undefined : argv[i + 1]
  }
  const platforms = argv.flatMap((arg, i) =>
    arg === '--platform' ? [argv[i + 1]] : []
  )
  for (const platform of platforms) {
    if (!(PLATFORMS as readonly string[]).includes(platform)) {
      console.error(
        `Unknown platform ${platform}: one of ${PLATFORMS.join(', ')}`
      )
      return 2
    }
  }
  const files = await buildCliRelease({
    packageDir: path.resolve(value('--package') ?? 'build/cli-package'),
    out: path.resolve(value('--out') ?? 'build/cli-release'),
    ...(platforms.length > 0 ? { platforms: platforms as CliPlatform[] } : {}),
    log: text => process.stdout.write(text)
  })
  for (const file of files) {
    const { size } = fs.statSync(file)
    console.log(
      `${(size / 1024 / 1024).toFixed(1).padStart(7)} MB  ${path.relative(
        process.cwd(),
        file
      )}`
    )
  }
  return 0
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
