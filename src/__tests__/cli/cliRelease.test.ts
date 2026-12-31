import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { execFile, execFileSync } from 'child_process'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { promisify } from 'util'

import {
  buildCliRelease,
  CLI_NODE,
  type CliNodeRuntime,
  type CliPlatform,
  cliTarballName,
  fetchBytes,
  fetchParsed,
  hostPlatform,
  NPM_CI_ARGS,
  PLATFORMS,
  sha256
} from '../../../scripts/buildCliRelease'

// These tests run the real tar and install.sh, which take longer than Jest's
// five seconds on a busy machine.
jest.setTimeout(60000)

const run = promisify(execFile)

const ROOT = path.resolve(__dirname, '../../..')
const INSTALLER = path.join(ROOT, 'scripts/installCli.sh')
const NODE = '9.9.9'
const NPM = '8.8.8'
const SOURCE = 'https://nodejs.example/dist'

/**
 * A stand-in Node.js. As npm's ci it records its arguments and the git
 * sources it is told not to prepare beside the install, and makes the
 * package's node_modules; as the CLI it echoes its arguments, so a test sees
 * which file the launcher ran. A script given with -e runs in the real one.
 */
const FAKE_NODE = `#!/bin/sh
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
case "$1" in
  */npm-cli.js)
    shift
    echo "$@" > "$here/../../npm-args"
    echo "\${_PACOTE_NO_PREPARE_-unset}" > "$here/../../no-prepare"
    echo "npm ran"
    while [ $# -gt 0 ]; do
      if [ "$1" = --prefix ]; then mkdir -p "$2/node_modules"; fi
      shift
    done ;;
  */edgeCli.js)
    shift
    echo "cli $*" ;;
  -e)
    exec '${process.execPath}' "$@" ;;
esac
`

/** The runtime's file that takes the list of git sources not to prepare. */
const PACOTE_GIT = 'lib/node_modules/npm/node_modules/pacote/lib/git.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})
const tempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-release-'))
  dirs.push(dir)
  return dir
}

/**
 * nodejs.org/dist for `NODE`, as files. `pacoteGit` is its npm's
 * `PACOTE_GIT`, or null for an npm without one.
 */
function fakeNodeSource(
  dir: string,
  pacoteGit: string | null = 'process.env._PACOTE_NO_PREPARE_'
): Map<string, Buffer> {
  const files = new Map<string, Buffer>()
  for (const platform of PLATFORMS) {
    const top = `node-v${NODE}-${platform}`
    const tree = path.join(dir, 'trees', top)
    fs.mkdirSync(path.join(tree, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(tree, 'bin/node'), FAKE_NODE, { mode: 0o755 })
    fs.mkdirSync(path.join(tree, 'lib/node_modules/npm/bin'), {
      recursive: true
    })
    fs.writeFileSync(path.join(tree, 'lib/node_modules/npm/bin/npm-cli.js'), '')
    fs.writeFileSync(
      path.join(tree, 'lib/node_modules/npm/package.json'),
      JSON.stringify({ version: NPM })
    )
    if (pacoteGit != null) {
      const file = path.join(tree, PACOTE_GIT)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, pacoteGit)
    }
    fs.mkdirSync(path.join(tree, 'include/node'), { recursive: true })
    fs.writeFileSync(path.join(tree, 'include/node/node.h'), '')
    fs.mkdirSync(path.join(tree, 'share/doc'), { recursive: true })
    fs.writeFileSync(path.join(tree, 'README.md'), '')
    fs.writeFileSync(path.join(tree, 'LICENSE'), 'MIT')
    const archive = path.join(dir, `${top}.tar.gz`)
    execFileSync('tar', ['-czf', archive, '-C', path.join(dir, 'trees'), top])
    const bytes = fs.readFileSync(archive)
    files.set(`${SOURCE}/v${NODE}/${top}.tar.gz`, bytes)
  }
  return files
}

/** The runtime pin for a fake nodejs.org's files, as `CLI_NODE` pins one. */
function pinned(files: Map<string, Buffer>): CliNodeRuntime {
  const runtime: CliNodeRuntime = { version: NODE, npm: NPM, sha256: {} }
  for (const platform of PLATFORMS) {
    const bytes = files.get(
      `${SOURCE}/v${NODE}/node-v${NODE}-${platform}.tar.gz`
    )
    if (bytes != null) runtime.sha256[platform] = sha256(bytes)
  }
  return runtime
}

/** A package as `publish:cli --out` stages it. */
function stagedPackage(dir: string, version = '1.2.3'): string {
  const pkg = path.join(dir, 'staged')
  fs.mkdirSync(pkg, { recursive: true })
  fs.writeFileSync(
    path.join(pkg, 'package.json'),
    JSON.stringify({
      name: '@edgeapp/cli',
      version,
      bin: { 'edge-cli': 'edgeCli.js' }
    })
  )
  fs.writeFileSync(path.join(pkg, 'edgeCli.js'), '// the client')
  fs.writeFileSync(path.join(pkg, 'edgeEngine.js'), '// the engine')
  fs.writeFileSync(path.join(pkg, 'edge_api_signer.node'), 'darwin-arm64 addon')
  return pkg
}

async function build(
  dir: string,
  options: {
    platforms?: CliPlatform[]
    files?: Map<string, Buffer>
    node?: CliNodeRuntime
    version?: string
    /** The staged npm-shrinkwrap.json; without one, a lock is resolved. */
    shrinkwrap?: string
  } = {}
): Promise<{ out: string; files: string[] }> {
  const source = options.files ?? fakeNodeSource(dir)
  const out = path.join(dir, 'release')
  const packageDir = stagedPackage(dir, options.version)
  if (options.shrinkwrap != null)
    fs.writeFileSync(
      path.join(packageDir, 'npm-shrinkwrap.json'),
      options.shrinkwrap
    )
  const files = await buildCliRelease({
    packageDir,
    out,
    platforms: options.platforms ?? ['darwin-arm64', 'linux-x64'],
    node: options.node ?? pinned(source),
    nodeSource: SOURCE,
    signerPlatform: 'darwin-arm64',
    lock: async pkg => {
      fs.writeFileSync(
        path.join(pkg, 'package-lock.json'),
        '{"lockfileVersion":3}'
      )
    },
    download: async url => {
      const bytes = source.get(url)
      if (bytes == null) throw new Error(`404 ${url}`)
      return bytes
    }
  })
  return { out, files }
}

const entries = async (tarball: string): Promise<string[]> =>
  (await run('tar', ['-tzf', tarball])).stdout
    .split('\n')
    .filter(line => line !== '')
    .map(line => line.replace(/\/$/, ''))

/** This machine's platform, as the installer and Node.js name it. */
const here = `${process.platform}-${process.arch}`
const installable = (PLATFORMS as readonly string[]).includes(here)
const itInstalls = installable ? it : it.skip

async function install(
  args: string[],
  env: Record<string, string>,
  umask = '022'
): Promise<{ code: number; out: string }> {
  try {
    const { stdout, stderr } = await run(
      'bash',
      ['-c', `umask ${umask} && exec bash "$0" "$@"`, INSTALLER, ...args],
      {
        env: {
          NODE_ENV: 'test',
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          ...env
        }
      }
    )
    return { code: 0, out: stdout + stderr }
  } catch (error: any) {
    return {
      code: error.code ?? -1,
      out: `${error.stdout ?? ''}${error.stderr ?? ''}`
    }
  }
}

describe('buildCliRelease', () => {
  it('builds a tarball per platform: the runtime with npm, the package and a launcher', async () => {
    const dir = tempDir()
    const { out, files } = await build(dir)
    expect(files.map(file => path.basename(file))).toEqual([
      'edge-cli-1.2.3-darwin-arm64.tar.gz',
      'edge-cli-1.2.3-linux-x64.tar.gz',
      'install.sh',
      'SHA256SUMS'
    ])
    expect(fs.readdirSync(out).sort()).toEqual([
      'SHA256SUMS',
      'edge-cli-1.2.3-darwin-arm64.tar.gz',
      'edge-cli-1.2.3-linux-x64.tar.gz',
      'install.sh'
    ])
    for (const platform of ['darwin-arm64', 'linux-x64'] as const) {
      const top = `edge-cli-1.2.3-${platform}`
      const listed = await entries(
        path.join(out, cliTarballName('1.2.3', platform))
      )
      expect(
        listed.every(entry => entry === top || entry.startsWith(`${top}/`))
      ).toBe(true)
      expect(listed).toEqual(
        expect.arrayContaining([
          `${top}/bin/edge-cli`,
          `${top}/node/bin/node`,
          `${top}/node/lib/node_modules/npm/bin/npm-cli.js`,
          `${top}/node/LICENSE`,
          `${top}/package/package.json`,
          `${top}/package/package-lock.json`,
          `${top}/package/edgeCli.js`,
          `${top}/package/edgeEngine.js`
        ])
      )
      // Headers and manuals stay out; nothing is compiled on install.
      for (const gone of ['include', 'share', 'README.md'])
        expect(
          listed.some(entry => entry.startsWith(`${top}/node/${gone}`))
        ).toBe(false)
      // The signer is built for one platform, and only its tarball has it.
      expect(listed.includes(`${top}/package/edge_api_signer.node`)).toBe(
        platform === 'darwin-arm64'
      )
    }
    expect(fs.readFileSync(path.join(out, 'install.sh'), 'utf8')).toBe(
      fs.readFileSync(INSTALLER, 'utf8')
    )
    expect(fs.statSync(path.join(out, 'install.sh')).mode & 0o111).not.toBe(0)
    // No work directory is left beside the release.
    expect(fs.existsSync(path.join(out, '.work'))).toBe(false)
  })

  it('lists every file in SHA256SUMS with its digest', async () => {
    const dir = tempDir()
    const { out } = await build(dir)
    const lines = fs
      .readFileSync(path.join(out, 'SHA256SUMS'), 'utf8')
      .trim()
      .split('\n')
    expect(lines).toHaveLength(3)
    for (const line of lines) {
      const [digest, name] = line.split('  ')
      expect(sha256(fs.readFileSync(path.join(out, name)))).toBe(digest)
    }
  })

  it('runs the CLI with the runtime beside it, through a symlink too', async () => {
    const dir = tempDir()
    const { out } = await build(dir, { platforms: ['linux-x64'] })
    const unpacked = path.join(dir, 'unpacked')
    fs.mkdirSync(unpacked)
    await run('tar', [
      '-xzf',
      path.join(out, 'edge-cli-1.2.3-linux-x64.tar.gz'),
      '-C',
      unpacked
    ])
    const launcher = path.join(
      unpacked,
      'edge-cli-1.2.3-linux-x64/bin/edge-cli'
    )
    expect(fs.statSync(launcher).mode & 0o111).not.toBe(0)
    const link = path.join(dir, 'edge-cli')
    fs.symlinkSync(launcher, link)
    for (const file of [launcher, link])
      expect((await run(file, ['--version'])).stdout).toBe('cli --version\n')
  })

  it('refuses a runtime that does not match its pinned digest, whatever the source says', async () => {
    const dir = tempDir()
    const files = fakeNodeSource(dir)
    const node = pinned(files)
    // The source serves another tarball, with sums of its own to match.
    const tampered = Buffer.from('tampered')
    files.set(`${SOURCE}/v${NODE}/node-v${NODE}-linux-x64.tar.gz`, tampered)
    files.set(
      `${SOURCE}/v${NODE}/SHASUMS256.txt`,
      Buffer.from(`${sha256(tampered)}  node-v${NODE}-linux-x64.tar.gz\n`)
    )
    await expect(
      build(dir, { files, node, platforms: ['linux-x64'] })
    ).rejects.toThrow(
      `node-v${NODE}-linux-x64.tar.gz does not match its pinned digest`
    )
  })

  it('refuses a platform with no pinned digest', async () => {
    const dir = tempDir()
    const files = fakeNodeSource(dir)
    await expect(
      build(dir, {
        files,
        node: { version: NODE, npm: NPM, sha256: {} },
        platforms: ['linux-arm64']
      })
    ).rejects.toThrow(
      `No digest is pinned for node-v${NODE}-linux-arm64.tar.gz`
    )
  })

  it('refuses a runtime whose npm cannot be told not to prepare git dependencies', async () => {
    for (const pacoteGit of [null, 'module.exports = class GitFetcher {}']) {
      const dir = tempDir()
      const built = build(dir, {
        files: fakeNodeSource(dir, pacoteGit),
        platforms: ['linux-x64']
      })
      await expect(built).rejects.toThrow(
        `The runtime's ${PACOTE_GIT} does not read _PACOTE_NO_PREPARE_, which scripts/installCli.sh sets`
      )
    }
  })

  it('refuses a runtime that carries another npm than its pin names', async () => {
    const dir = tempDir()
    const files = fakeNodeSource(dir)
    await expect(
      build(dir, {
        files,
        node: { ...pinned(files), npm: '7.7.7' },
        platforms: ['linux-x64']
      })
    ).rejects.toThrow(`The runtime carries npm ${NPM}, not the pinned 7.7.7`)
  })

  it('pins a Node.js runtime for every platform', () => {
    expect(CLI_NODE.npm).toMatch(/^\d+\.\d+\.\d+$/)
    expect(CLI_NODE.version).toMatch(/^\d+\.\d+\.\d+$/)
    for (const platform of PLATFORMS)
      expect(CLI_NODE.sha256[platform]).toMatch(/^[0-9a-f]{64}$/)
  })

  it('builds this machine’s platform when it is given none', () => {
    if (installable) expect(hostPlatform()).toBe(here)
    else
      expect(() => hostPlatform()).toThrow(
        `No CLI release is built for ${here}`
      )
  })

  it('installs a package that brings its npm-shrinkwrap.json from it, resolving nothing', async () => {
    const dir = tempDir()
    const pkg = stagedPackage(dir)
    fs.writeFileSync(
      path.join(pkg, 'npm-shrinkwrap.json'),
      '{"lockfileVersion":3,"from":"publish"}'
    )
    let locked = false
    const source = fakeNodeSource(dir)
    const out = path.join(dir, 'release')
    await buildCliRelease({
      packageDir: pkg,
      out,
      platforms: ['linux-x64'],
      node: pinned(source),
      nodeSource: SOURCE,
      signerPlatform: 'darwin-arm64',
      lock: async () => {
        locked = true
      },
      download: async url => {
        const bytes = source.get(url)
        if (bytes == null) throw new Error(`404 ${url}`)
        return bytes
      }
    })
    expect(locked).toBe(false)
    const listed = await entries(
      path.join(out, 'edge-cli-1.2.3-linux-x64.tar.gz')
    )
    expect(listed).toContain(
      'edge-cli-1.2.3-linux-x64/package/npm-shrinkwrap.json'
    )
    expect(listed).not.toContain(
      'edge-cli-1.2.3-linux-x64/package/package-lock.json'
    )
  })

  it('refuses a package whose version is not semver', async () => {
    const dir = tempDir()
    await expect(build(dir, { version: 'next' })).rejects.toThrow(
      'is not semver'
    )
  })
})

describe('fetchBytes', () => {
  const realFetch = global.fetch
  afterEach(() => {
    global.fetch = realFetch
  })
  const url = 'https://nodejs.example/dist/node.tar.gz'
  /** Answers each request with the next of these, then the last again. */
  const answer = (
    ...answers: Array<Error | (() => Response)>
  ): (() => number) => {
    let calls = 0
    global.fetch = async () => {
      const next = answers[Math.min(calls++, answers.length - 1)]
      if (next instanceof Error) throw next
      return next()
    }
    return () => calls
  }
  const status =
    (code: number, body = '') =>
    (): Response =>
      new Response(body, { status: code })

  it('names the URL and the cause of a failed download', async () => {
    const failed = (cause: unknown): Error =>
      Object.assign(new TypeError('fetch failed'), { cause })
    const reset = Object.assign(new Error('read ECONNRESET'), {
      code: 'ECONNRESET'
    })
    const calls = answer(failed(reset))
    await expect(fetchBytes(url)).rejects.toThrow(
      `${url}: fetch failed (read ECONNRESET)`
    )
    expect(calls()).toBe(3)
    // Node's error for a host whose every address refused has no message.
    const refused = Object.assign(new Error(''), {
      code: 'ECONNREFUSED',
      errors: [
        new Error('connect ECONNREFUSED ::1:443'),
        new Error('connect ECONNREFUSED 127.0.0.1:443')
      ]
    })
    answer(failed(refused))
    await expect(fetchBytes(url)).rejects.toThrow(
      `${url}: fetch failed (connect ECONNREFUSED ::1:443, connect ECONNREFUSED 127.0.0.1:443)`
    )
    answer(failed(Object.assign(new Error(''), { code: 'EPROTO' })))
    await expect(fetchBytes(url)).rejects.toThrow(
      `${url}: fetch failed (EPROTO)`
    )
  })

  it('says what an error status said, on one line and no longer than fits a log', async () => {
    const calls = answer(
      status(
        429,
        '<html>\n<b>Too many</b> requests.\u001b[31m Slow down.</html>'
      )
    )
    await expect(fetchBytes(url)).rejects.toThrow(
      `${url}: HTTP 429 (Too many requests. [31m Slow down.)`
    )
    expect(calls()).toBe(3)
    answer(status(503, 'busy '.repeat(200)))
    const error: any = await fetchBytes(url).catch((e: unknown) => e)
    expect(error.message).toBe(
      `${url}: HTTP 503 (${'busy '.repeat(200).slice(0, 300)}…)`
    )
    expect(error.status).toBe(503)
  })

  it('keeps a body that may be private out of the message', async () => {
    const long = 'x '.repeat(400)
    for (const body of [
      'The token abc123 has expired',
      'Try https://bucket.example/file?X-Amz-Expires=60',
      'https://user:pw@host.example/',
      '0123456789abcdef0123456789abcdef',
      'sig=abc123',
      '{"key":"abc123"}',
      // Named by its markup alone.
      '<password>hunter2</password>',
      '<Error><AWSAccessKeyId>AKIA0123</AWSAccessKeyId></Error>',
      // Past the cut, so the quoted start may be a part of it.
      `${long} password`
    ]) {
      answer(status(403, body))
      await expect(fetchBytes(url)).rejects.toThrow(
        new Error(`${url}: HTTP 403 (body withheld, it may be private)`)
      )
    }
    answer(status(403, 'busy '.repeat(2000)))
    await expect(fetchBytes(url)).rejects.toThrow(
      new Error(`${url}: HTTP 403 (body withheld, it is too long)`)
    )
  })

  it('reports the status even when the body cannot be read', async () => {
    answer(() => {
      const response = new Response('', { status: 502 })
      response.text = async () => {
        throw new Error('terminated')
      }
      return response
    })
    await expect(fetchBytes(url)).rejects.toThrow(new Error(`${url}: HTTP 502`))
  })

  it('asks once for a 404, and again after anything else', async () => {
    const missing = answer(status(404))
    await expect(fetchBytes(url)).rejects.toMatchObject({ status: 404 })
    expect(missing()).toBe(1)
    const calls = answer(new Error('dropped'), status(500), status(200, 'node'))
    expect((await fetchBytes(url)).toString()).toBe('node')
    expect(calls()).toBe(3)
  })

  it('asks again for bytes that cannot be read as what they should be', async () => {
    const parse = (bytes: Buffer): unknown => JSON.parse(bytes.toString('utf8'))
    const page = status(200, '<html>proxy</html>')
    const calls = answer(page, page, status(200, '{"ok":true}'))
    expect(await fetchParsed(url, parse)).toEqual({ ok: true })
    expect(calls()).toBe(3)
    answer(page)
    await expect(fetchParsed(url, parse)).rejects.toThrow(
      `${url}: Unexpected token`
    )
  })
})

describe('installCli.sh', () => {
  it('never lets npm run a dependency’s install script, nor install dev trees', () => {
    // Literal, because the installer's arguments are compared to this list:
    // a flag dropped from both would pass there.
    expect(NPM_CI_ARGS).toEqual(
      expect.arrayContaining(['--ignore-scripts', '--omit=dev'])
    )
  })

  /** A release for this machine, and a place to install it. */
  async function setUp(shrinkwrap?: string): Promise<{
    dir: string
    release: string
    env: Record<string, string>
    prefix: string
    bindir: string
  }> {
    const dir = tempDir()
    const { out } = await build(dir, {
      platforms: [here as CliPlatform],
      shrinkwrap
    })
    const prefix = path.join(dir, 'app')
    const bindir = path.join(dir, 'bin')
    return {
      dir,
      release: out,
      prefix,
      bindir,
      env: {
        HOME: path.join(dir, 'home'),
        TMPDIR: dir,
        EDGE_CLI_PREFIX: prefix,
        EDGE_CLI_BINDIR: bindir
      }
    }
  }

  itInstalls(
    'installs a release, installs its dependencies with its own npm, and links edge-cli',
    async () => {
      const { dir, release, env, prefix, bindir } = await setUp()
      const result = await install(['--user'], {
        ...env,
        EDGE_CLI_RELEASE_DIR: release
      })
      expect(result.out).toContain('Installed the Edge CLI 1.2.3')
      expect(result.code).toBe(0)

      expect(fs.readlinkSync(path.join(prefix, 'current'))).toBe('1.2.3')
      expect(fs.readlinkSync(path.join(bindir, 'edge-cli'))).toBe(
        path.join(prefix, 'current/bin/edge-cli')
      )
      const dest = path.join(prefix, '1.2.3')
      const tarball = fs.readFileSync(
        path.join(release, cliTarballName('1.2.3', here as CliPlatform))
      )
      expect(
        fs.readFileSync(path.join(dest, '.installed'), 'utf8').trim()
      ).toBe(sha256(tarball))
      // npm ran in the installer's work directory, not in the install.
      const work = path.join(dir, 'edge-cli-install.[A-Za-z0-9]+')
      expect(
        fs.readFileSync(path.join(dest, 'npm-args'), 'utf8').trim()
      ).toMatch(
        new RegExp(
          `^ci --prefix ${work}/stage/package --cache ${work}/npm-cache `
        )
      )
      // The arguments cliShrinkwrap.ts tries the staged package with.
      const [command, ...args] = fs
        .readFileSync(path.join(dest, 'npm-args'), 'utf8')
        .trim()
        .split(' ')
      expect([command, ...args.slice(4)]).toEqual([
        ...NPM_CI_ARGS,
        '--loglevel=error'
      ])
      expect(fs.existsSync(path.join(dest, 'package/node_modules'))).toBe(true)
      expect(fs.existsSync(path.join(dest, '.npm-cache'))).toBe(false)
      expect(fs.existsSync(`${dest}.partial`)).toBe(false)
      expect(
        (await run(path.join(bindir, 'edge-cli'), ['--version'])).stdout
      ).toBe('cli --version\n')

      // The same release again changes nothing.
      const again = await install(['--user'], {
        ...env,
        EDGE_CLI_RELEASE_DIR: release
      })
      expect(again.code).toBe(0)
      expect(again.out).toContain('The Edge CLI 1.2.3 is already installed')

      // Uninstalling removes the program; the CLI's data directory is not its.
      const removed = await install(['--user', 'uninstall'], env)
      expect(removed.code).toBe(0)
      expect(fs.existsSync(prefix)).toBe(false)
      expect(fs.existsSync(path.join(bindir, 'edge-cli'))).toBe(false)
    }
  )

  itInstalls(
    'tells npm to install each pinned git source as it is, preparing none',
    async () => {
      const commit = 'ab5b5e509f1754cb4764496df89d49bccfd48753'
      const one = `git+ssh://git@github.com/o/one.git#${commit}`
      const two = `git+ssh://git@github.com/o/two.git#${commit}`
      const packages = {
        '': { name: '@edgeapp/cli' },
        'node_modules/one': { resolved: one },
        'node_modules/two': { resolved: two },
        'node_modules/a/node_modules/one': { resolved: one },
        'node_modules/a': {
          resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz'
        }
      }
      const pinnedGit = await setUp(JSON.stringify({ packages }))
      const result = await install(['--user'], {
        ...pinnedGit.env,
        EDGE_CLI_RELEASE_DIR: pinnedGit.release
      })
      expect(result.out).toContain('Installed the Edge CLI 1.2.3')
      expect(
        fs.readFileSync(path.join(pinnedGit.prefix, '1.2.3/no-prepare'), 'utf8')
      ).toBe(`${one}\n${two}\n`)
    }
  )

  itInstalls(
    'gives npm an empty list for a package-lock.json with no git source',
    async () => {
      const none = await setUp()
      const plain = await install(['--user'], {
        ...none.env,
        EDGE_CLI_RELEASE_DIR: none.release
      })
      expect(plain.out).toContain('Installed the Edge CLI 1.2.3')
      expect(
        fs.readFileSync(path.join(none.prefix, '1.2.3/no-prepare'), 'utf8')
      ).toBe('\n')
    }
  )

  itInstalls(
    'stops before npm runs when the release’s lockfile cannot be read',
    async () => {
      const { release, env, prefix } = await setUp('{"packages":')
      const result = await install(['--user'], {
        ...env,
        EDGE_CLI_RELEASE_DIR: release
      })
      expect(result.code).toBe(1)
      expect(result.out).toContain(
        'install.sh: could not read the lockfile of the Edge CLI 1.2.3'
      )
      expect(result.out).not.toContain('npm ran')
      expect(fs.existsSync(path.join(prefix, '1.2.3'))).toBe(false)
    }
  )

  itInstalls(
    'refuses a tarball whose digest is not the release’s',
    async () => {
      const { release, env, prefix } = await setUp()
      const sums = path.join(release, 'SHA256SUMS')
      fs.writeFileSync(
        sums,
        fs.readFileSync(sums, 'utf8').replace(/^[0-9a-f]{64}/, '0'.repeat(64))
      )
      const result = await install(['--user'], {
        ...env,
        EDGE_CLI_RELEASE_DIR: release
      })
      expect(result.code).not.toBe(0)
      expect(result.out).toContain('checksum mismatch')
      expect(fs.existsSync(path.join(prefix, 'current'))).toBe(false)
    }
  )

  itInstalls(
    'points a machine the release has no tarball for at no other route',
    async () => {
      const { release, env, prefix } = await setUp()
      const sums = path.join(release, 'SHA256SUMS')
      fs.writeFileSync(
        sums,
        fs.readFileSync(sums, 'utf8').replace(here, 'other-machine')
      )
      const result = await install(['--user'], {
        ...env,
        EDGE_CLI_RELEASE_DIR: release
      })
      expect(result.code).toBe(1)
      expect(result.out).toContain(
        `the release has no ${here} tarball: there is no Edge CLI for this kind of machine yet, and it cannot be installed from npm yet either`
      )
      expect(fs.existsSync(prefix)).toBe(false)
    }
  )

  itInstalls(
    'refuses a release that is not the version asked for',
    async () => {
      const { release, env } = await setUp()
      const result = await install(['--user', '--version', '9.9.9'], {
        ...env,
        EDGE_CLI_RELEASE_DIR: release
      })
      expect(result.code).not.toBe(0)
      expect(result.out).toContain('asked for 9.9.9 but the release is 1.2.3')
    }
  )

  /**
   * A fake GitHub for one release: its API (the release list, and the
   * release and its assets for a token) and its public download links.
   * seen lists each request's path and Authorization header.
   */
  async function fakeGitHub(
    release: string,
    pages: string[][] = [
      [
        'v4.54.0',
        'cli-v1.2.4-dev-paul-cli',
        'cli-v1.2.3',
        'cli-v1.2.2',
        'v4.53.0'
      ]
    ]
  ): Promise<{
    url: string
    seen: string[]
    close: () => void
  }> {
    const files = fs.readdirSync(release)
    const seen: string[] = []
    const repo = '/repos/EdgeApp/edge-react-gui'
    const server = http.createServer((req, res) => {
      seen.push(`${req.url} ${req.headers.authorization ?? ''}`)
      const base = `http://127.0.0.1:${(server.address() as any).port}${repo}`
      const json = (body: unknown): void => {
        res.setHeader('Content-Type', 'application/json')
        // Pretty-printed, as GitHub answers.
        res.end(JSON.stringify(body, null, 2))
      }
      const download =
        /^\/EdgeApp\/edge-react-gui\/releases\/download\/cli-v1\.2\.3\/([^/]+)$/.exec(
          req.url ?? ''
        )
      const asset = /\/releases\/assets\/(\d+)$/.exec(req.url ?? '')
      const list =
        /^\/repos\/EdgeApp\/edge-react-gui\/releases\?per_page=100(?:&page=(\d+))?$/.exec(
          req.url ?? ''
        )
      if (list != null) {
        // Each page names the next in its Link header, as GitHub's do.
        const page = Number(list[1] ?? '1')
        if (page < pages.length)
          res.setHeader(
            'Link',
            `<${base}/releases?per_page=100&page=${
              page + 1
            }>; rel="next", <${base}/releases?per_page=100&page=${
              pages.length
            }>; rel="last"`
          )
        json(
          (pages[page - 1] ?? []).map((tag, id) => ({
            id: page * 100 + id,
            tag_name: tag,
            draft: false
          }))
        )
      } else if (req.url === `${repo}/releases/tags/cli-v1.2.3`)
        json({
          url: `${base}/releases/1`,
          tag_name: 'cli-v1.2.3',
          assets: files.map((name, id) => ({
            url: `${base}/releases/assets/${id + 10}`,
            id: id + 10,
            name,
            uploader: { login: 'mason' }
          }))
        })
      else if (download != null && files.includes(download[1]))
        res.end(fs.readFileSync(path.join(release, download[1])))
      else if (
        asset != null &&
        req.headers.accept === 'application/octet-stream' &&
        req.headers.authorization != null
      )
        res.end(
          fs.readFileSync(path.join(release, files[Number(asset[1]) - 10]))
        )
      else {
        res.statusCode = 404
        res.end('{}')
      }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    return {
      url: `http://127.0.0.1:${(server.address() as any).port}`,
      seen,
      close: () => server.close()
    }
  }

  /**
   * A PATH whose curl records its arguments before running the real one,
   * and whose gh records that it was asked for anything at all.
   */
  function spyPath(dir: string): {
    PATH: string
    curlArgs: string
    gh: string
  } {
    const bin = path.join(dir, 'spy-bin')
    fs.mkdirSync(bin)
    const curlArgs = path.join(dir, 'curl-args')
    const gh = path.join(dir, 'gh-called')
    fs.writeFileSync(
      path.join(bin, 'curl'),
      `#!/bin/sh\necho "$*" >> '${curlArgs}'\nexec /usr/bin/curl "$@"\n`,
      { mode: 0o755 }
    )
    fs.writeFileSync(
      path.join(bin, 'gh'),
      `#!/bin/sh\necho "$*" >> '${gh}'\necho gho_from_gh\n`,
      { mode: 0o755 }
    )
    return { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, curlArgs, gh }
  }

  itInstalls(
    'installs the newest cli-v release by its public download links, with no token, past any development prerelease',
    async () => {
      const { dir, release, env, prefix } = await setUp()
      const spy = spyPath(dir)
      const github = await fakeGitHub(release)
      try {
        const result = await install(['--user'], {
          ...env,
          PATH: spy.PATH,
          EDGE_CLI_GITHUB_API: github.url,
          EDGE_CLI_GITHUB_URL: github.url
        })
        expect(result.out).toContain('Installed the Edge CLI 1.2.3')
        expect(result.code).toBe(0)
      } finally {
        github.close()
      }
      expect(fs.readlinkSync(path.join(prefix, 'current'))).toBe('1.2.3')
      // One API call finds the release; its files come by download link.
      expect(github.seen[0]).toBe(
        '/repos/EdgeApp/edge-react-gui/releases?per_page=100 '
      )
      expect(github.seen.slice(1).map(line => line.split('/').pop())).toEqual([
        'SHA256SUMS ',
        `${cliTarballName('1.2.3', here as CliPlatform)} `
      ])
      // No token is sent, and the GitHub CLI is never asked for one.
      expect(github.seen.every(line => line.endsWith(' '))).toBe(true)
      expect(fs.existsSync(spy.gh)).toBe(false)

      // A version asked for needs no API call at all.
      const again = await fakeGitHub(release)
      try {
        const result = await install(['--user', '--version', '1.2.3'], {
          ...env,
          PATH: spy.PATH,
          EDGE_CLI_GITHUB_API: again.url,
          EDGE_CLI_GITHUB_URL: again.url
        })
        expect(result.code).toBe(0)
      } finally {
        again.close()
      }
      expect(again.seen.some(line => line.startsWith('/repos/'))).toBe(false)
    }
  )

  itInstalls(
    'sends a GITHUB_TOKEN set for a private repository from a file, never on curl’s command line',
    async () => {
      const { dir, release, env, prefix } = await setUp()
      const spy = spyPath(dir)
      const github = await fakeGitHub(release)
      try {
        const result = await install(['--user'], {
          ...env,
          PATH: spy.PATH,
          EDGE_CLI_GITHUB_API: github.url,
          // Never a real token, even to a local server.
          GITHUB_TOKEN: 'test-token'
        })
        expect(result.out).toContain('Installed the Edge CLI 1.2.3')
        expect(result.code).toBe(0)
      } finally {
        github.close()
      }
      expect(fs.readlinkSync(path.join(prefix, 'current'))).toBe('1.2.3')
      expect(github.seen[0]).toBe(
        '/repos/EdgeApp/edge-react-gui/releases?per_page=100 Bearer test-token'
      )
      expect(github.seen[1]).toBe(
        '/repos/EdgeApp/edge-react-gui/releases/tags/cli-v1.2.3 Bearer test-token'
      )
      expect(
        github.seen
          .slice(2)
          .every(
            line =>
              line.includes('/releases/assets/') &&
              line.endsWith('Bearer test-token')
          )
      ).toBe(true)
      // curl had the token only from the header file.
      const args = fs.readFileSync(spy.curlArgs, 'utf8')
      expect(args).toContain('-H @')
      expect(args).not.toContain('test-token')
      expect(fs.existsSync(spy.gh)).toBe(false)
    }
  )

  itInstalls(
    'installs for everyone with sudo only to copy, own and link the result, never to unpack or run it',
    async () => {
      const { dir, release, env } = await setUp()
      // A prefix the user cannot write, so the installer asks for sudo.
      const locked = path.join(dir, 'locked')
      fs.mkdirSync(locked, { mode: 0o555 })
      const prefix = path.join(locked, 'edge-cli')
      const bin = path.join(dir, 'sudo-bin')
      fs.mkdirSync(bin)
      const log = path.join(dir, 'sudo-log')
      // A stand-in sudo that records each command and runs it as this user:
      // it lets the user into the locked directory, and skips chown, which
      // only root can do.
      fs.writeFileSync(
        path.join(bin, 'sudo'),
        `#!/bin/sh\necho "$*" >> '${log}'\nchmod u+w '${locked}'\n[ "$1" = chown ] && exit 0\nexec "$@"\n`,
        { mode: 0o755 }
      )
      try {
        // A private umask, which the shared install must not keep.
        const result = await install(
          [],
          {
            ...env,
            EDGE_CLI_PREFIX: prefix,
            PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
            EDGE_CLI_RELEASE_DIR: release
          },
          '077'
        )
        expect(result.out).toContain('Installed the Edge CLI 1.2.3')
        expect(result.code).toBe(0)
      } finally {
        fs.chmodSync(locked, 0o755)
      }
      const commands = fs
        .readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map(line => line.split(' ')[0])
      expect(new Set(commands)).toEqual(
        new Set(['mkdir', 'rm', 'cp', 'chown', 'chmod', 'mv', 'ln'])
      )
      const dest = path.join(prefix, '1.2.3')
      const sudoLog = fs.readFileSync(log, 'utf8')
      expect(sudoLog).toContain(`chown -R -h 0:0 ${dest}.partial`)
      expect(sudoLog).toContain(`chmod -R u-s,g-s,go-w,a+rX ${dest}.partial`)
      // Nothing from the release ran under sudo.
      expect(sudoLog).not.toMatch(/\btar\b|node|npm/)
      expect(fs.readlinkSync(path.join(prefix, 'current'))).toBe('1.2.3')
      expect(fs.existsSync(path.join(dest, 'package/node_modules'))).toBe(true)
      // Everyone can read it and run its programs, despite the umask.
      const mode = (file: string): number =>
        fs.statSync(path.join(dest, file)).mode & 0o777
      expect(mode('.')).toBe(0o755)
      expect(mode('package')).toBe(0o755)
      expect(mode('node/bin/node')).toBe(0o755)
      expect(mode('package/package.json')).toBe(0o644)
    }
  )

  itInstalls(
    'follows the release list’s next pages to the newest cli-v release',
    async () => {
      const { release, env, prefix } = await setUp()
      const github = await fakeGitHub(release, [
        ['v4.55.0', 'cli-v1.2.4-dev-paul-cli'],
        ['v4.54.0', 'v4.53.0'],
        ['cli-v1.2.3', 'cli-v1.2.2']
      ])
      try {
        const result = await install(['--user'], {
          ...env,
          EDGE_CLI_GITHUB_API: github.url,
          EDGE_CLI_GITHUB_URL: github.url
        })
        expect(result.out).toContain('Installed the Edge CLI 1.2.3')
        expect(result.code).toBe(0)
      } finally {
        github.close()
      }
      expect(fs.readlinkSync(path.join(prefix, 'current'))).toBe('1.2.3')
      expect(github.seen.filter(line => line.startsWith('/repos/'))).toEqual([
        '/repos/EdgeApp/edge-react-gui/releases?per_page=100 ',
        '/repos/EdgeApp/edge-react-gui/releases?per_page=100&page=2 ',
        '/repos/EdgeApp/edge-react-gui/releases?per_page=100&page=3 '
      ])
    }
  )

  itInstalls(
    'works elsewhere when TMPDIR cannot hold the install’s work',
    async () => {
      const { dir, release, env, prefix } = await setUp()
      // Not there at all: as unusable to the installer as one mounted noexec.
      const result = await install(['--user'], {
        ...env,
        TMPDIR: path.join(dir, 'missing'),
        EDGE_CLI_RELEASE_DIR: release
      })
      expect(result.out).toContain('Installed the Edge CLI 1.2.3')
      expect(result.code).toBe(0)
      expect(fs.readlinkSync(path.join(prefix, 'current'))).toBe('1.2.3')
      expect(fs.existsSync(path.join(dir, 'missing'))).toBe(false)
    }
  )
})
