import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { type Exec, execFile } from './exec'
import {
  bundleName,
  driversOf,
  type FetchBytes,
  MASON_CLI,
  masonCliBin,
  masonCliDir,
  type MasonCliSpec,
  type MasonRelease,
  newestCached,
  newestRelease,
  parseSums,
  resolvedMasonBin
} from './masonCli'
import spec from './masonRelease.json'

const V = '2.3.1'

const scratch = (): string => mkdtempSync(join(tmpdir(), 'edge-e2e-masoncli-'))

/** A whole bundle's bin/mason with drivers/ beside bin/, answering its path. */
function bundleAt(root: string, version = V): string {
  const bin = join(root, `mason-cli-${version}`, 'bin', 'mason')
  mkdirSync(join(root, `mason-cli-${version}`, 'bin'), { recursive: true })
  mkdirSync(join(root, `mason-cli-${version}`, 'drivers'), { recursive: true })
  writeFileSync(bin, '#!/bin/sh\necho mason\n', { mode: 0o755 })
  return bin
}

/** A release bundle's bytes and a release naming its SHA-256. */
async function release(
  options: { drivers?: boolean } = {}
): Promise<{ bytes: Buffer; release: MasonRelease }> {
  const root = scratch()
  bundleAt(root)
  if (options.drivers === false) {
    // A bundle without drivers/:
    const bare = scratch()
    mkdirSync(join(bare, `mason-cli-${V}`, 'bin'), { recursive: true })
    writeFileSync(join(bare, `mason-cli-${V}`, 'bin', 'mason'), 'x')
    const archive = join(scratch(), 'bundle.tar.gz')
    const made = await execFile('tar', ['-czf', archive, '-C', bare, '.'])
    assert.equal(made.code, 0, made.stderr)
    const bytes = readFileSync(archive)
    return { bytes, release: releaseOf(bytes) }
  }
  const archive = join(scratch(), 'bundle.tar.gz')
  const made = await execFile('tar', ['-czf', archive, '-C', root, '.'])
  assert.equal(made.code, 0, made.stderr)
  const bytes = readFileSync(archive)
  return { bytes, release: releaseOf(bytes) }
}

const sha256Of = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex')

const releaseOf = (bytes: Buffer): MasonRelease => ({
  version: V,
  release: `https://releases.example.test/v${V}`,
  sha256: { [bundleName('linux', 'x64', V)]: sha256Of(bytes) }
})

const SPEC: MasonCliSpec = {
  range: '^2.3.0',
  releases: 'https://api.example.test/releases',
  download: 'https://releases.example.test'
}

/** A release listing as GitHub answers it. */
const listing = (
  rows: Array<{ tag: string; draft?: boolean; prerelease?: boolean }>
): Buffer =>
  Buffer.from(
    JSON.stringify(
      rows.map(row => ({
        tag_name: row.tag,
        draft: row.draft === true,
        prerelease: row.prerelease === true
      }))
    )
  )

/** A fetch answering each URL from `answers`, recording what it was asked. */
function fetchFrom(answers: Record<string, Buffer | Error>): {
  fetched: string[]
  fetch: FetchBytes
} {
  const fetched: string[] = []
  return {
    fetched,
    fetch: async url => {
      fetched.push(url)
      const answer = answers[url]
      if (answer == null) throw new Error(`${url} answered 404`)
      if (answer instanceof Error) throw answer
      return answer
    }
  }
}

describe('masonRelease.json', () => {
  it('takes any 2.x from 2.3.0, listed and served by the GitHub releases', () => {
    assert.equal(spec.range, '^2.3.0')
    assert.deepEqual(MASON_CLI, {
      $about: spec.$about,
      range: '^2.3.0',
      releases:
        'https://api.github.com/repos/EdgeApp/mason/releases?per_page=100',
      download: 'https://github.com/EdgeApp/mason/releases/download'
    })
  })
})

describe('the release in the range', () => {
  it('is the newest published 2.x from 2.3.0: no draft, pre-release or 3.0', async () => {
    const { fetch } = fetchFrom({
      [SPEC.releases]: listing([
        { tag: 'v3.0.0' },
        { tag: 'v2.5.0', draft: true },
        { tag: 'v2.4.0-dev.1', prerelease: true },
        { tag: 'v2.4.0-dev.2' },
        { tag: 'nightly' },
        { tag: 'v2.3.4' },
        { tag: 'v2.3.0' },
        { tag: 'v2.2.0' }
      ])
    })
    assert.deepEqual(await newestRelease(SPEC, fetch), {
      version: '2.3.4',
      release: 'https://releases.example.test/v2.3.4'
    })
  })

  it('blocks when none is in the range, and faults when the listing fails', async () => {
    await assert.rejects(
      newestRelease(
        SPEC,
        fetchFrom({ [SPEC.releases]: listing([{ tag: 'v2.2.0' }]) }).fetch
      ),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.match(
          error.message,
          /no published mason-cli release is in \^2\.3\.0 \(listed: 2\.2\.0\)/
        )
        return true
      }
    )
    await assert.rejects(
      newestRelease(SPEC, fetchFrom({}).fetch),
      (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.match(error.message, /^could not list mason-cli releases: .*404/)
        return true
      }
    )
    await assert.rejects(
      newestRelease(
        SPEC,
        fetchFrom({
          [SPEC.releases]: Buffer.from('{"message":"rate limited"}')
        }).fetch
      ),
      /answered no list of releases/
    )
  })

  it('reads SHA256SUMS.cli', () => {
    const a = 'a'.repeat(64)
    const b = 'b'.repeat(64)
    assert.deepEqual(
      parseSums(
        `${a}  mason-cli-2.3.1-linux-x64.tar.gz\n${b} *other.tar.gz\n\nnot a line\n`
      ),
      { 'mason-cli-2.3.1-linux-x64.tar.gz': a, 'other.tar.gz': b }
    )
  })

  it('lists, reads the sums, fetches and unpacks the newest; a later run fetches no bundle', async () => {
    const home = scratch()
    const { bytes } = await release()
    const name = bundleName('linux', 'x64', V)
    const { fetched, fetch } = fetchFrom({
      [SPEC.releases]: listing([{ tag: `v${V}` }, { tag: 'v2.3.0' }]),
      [`https://releases.example.test/v${V}/SHA256SUMS.cli`]: Buffer.from(
        `${sha256Of(bytes)}  ${name}\n`
      ),
      [`https://releases.example.test/v${V}/${name}`]: bytes
    })
    const options = {
      env: { HOME: home },
      os: 'linux',
      arch: 'x64',
      spec: SPEC,
      fetchBytes: fetch
    }
    const bin = await masonCliBin(options)
    assert.equal(
      bin,
      join(
        masonCliDir({ HOME: home }, 'linux', 'x64', V),
        `mason-cli-${V}`,
        'bin',
        'mason'
      )
    )
    assert.deepEqual(fetched, [
      SPEC.releases,
      `https://releases.example.test/v${V}/SHA256SUMS.cli`,
      `https://releases.example.test/v${V}/${name}`
    ])
    assert.equal(await masonCliBin(options), bin)
    assert.deepEqual(fetched.slice(3), [SPEC.releases])
  })

  it('uses the newest cached bundle in the range when the listing fails', async () => {
    const home = scratch()
    for (const version of ['2.3.0', '2.4.2', '3.0.0'])
      bundleAt(masonCliDir({ HOME: home }, 'linux', 'x64', version), version)
    // Not a whole bundle:
    mkdirSync(masonCliDir({ HOME: home }, 'linux', 'x64', '2.9.0'), {
      recursive: true
    })
    // Another platform's:
    bundleAt(masonCliDir({ HOME: home }, 'darwin', 'arm64', '2.8.0'), '2.8.0')
    assert.equal(
      newestCached({ HOME: home }, 'linux', 'x64', SPEC)?.version,
      '2.4.2'
    )
    const said: string[] = []
    const bin = await masonCliBin({
      env: { HOME: home },
      os: 'linux',
      arch: 'x64',
      spec: SPEC,
      say: line => said.push(line),
      fetchBytes: fetchFrom({ [SPEC.releases]: new Error('offline') }).fetch
    })
    assert.equal(
      bin,
      join(
        masonCliDir({ HOME: home }, 'linux', 'x64', '2.4.2'),
        'mason-cli-2.4.2',
        'bin',
        'mason'
      )
    )
    assert.deepEqual(said, [
      'could not list mason-cli releases: offline; using the cached mason 2.4.2'
    ])

    // Nothing cached in the range: the listing's fault stands.
    await assert.rejects(
      masonCliBin({
        env: { HOME: scratch() },
        os: 'linux',
        arch: 'x64',
        spec: SPEC,
        fetchBytes: fetchFrom({}).fetch
      }),
      /could not list mason-cli releases/
    )
    assert.equal(
      newestCached({ HOME: scratch() }, 'linux', 'x64', SPEC),
      undefined
    )
  })

  it('blocks a platform the release has no bundle for', async () => {
    const { fetch } = fetchFrom({
      [SPEC.releases]: listing([{ tag: `v${V}` }]),
      [`https://releases.example.test/v${V}/SHA256SUMS.cli`]: Buffer.from(
        `${'c'.repeat(64)}  ${bundleName('linux', 'x64', V)}\n`
      )
    })
    await assert.rejects(
      masonCliBin({
        env: { HOME: scratch() },
        os: 'plan9',
        arch: 'mips',
        spec: SPEC,
        fetchBytes: fetch
      }),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.match(
          error.message,
          /^no mason-cli 2\.3\.1 release for plan9-mips \(its SHA256SUMS\.cli lists mason-cli-2\.3\.1-linux-x64\.tar\.gz\)/
        )
        return true
      }
    )
  })
})

describe('masonCliBin', () => {
  it('uses MASON_CLI_BIN when its drivers/ sit beside its bin/', async () => {
    const bin = bundleAt(scratch())
    const fetched: string[] = []
    const got = await masonCliBin({
      env: { MASON_CLI_BIN: bin, HOME: scratch() },
      fetchBytes: async url => {
        fetched.push(url)
        return Buffer.alloc(0)
      }
    })
    assert.equal(got, bin)
    assert.equal(driversOf(bin), join(bin, '..', '..', 'drivers'))
    assert.deepEqual(fetched, [])
  })

  it('refuses MASON_CLI_BIN without drivers/ beside it, or missing', async () => {
    const lone = join(scratch(), 'mason')
    writeFileSync(lone, 'x')
    await assert.rejects(
      masonCliBin({ env: { MASON_CLI_BIN: lone, HOME: scratch() } }),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.match(error.message, /has no drivers\/ beside its bin\//)
        return true
      }
    )
    await assert.rejects(
      masonCliBin({
        env: { MASON_CLI_BIN: join(scratch(), 'none'), HOME: scratch() }
      }),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.match(error.message, /which is no file$/)
        return true
      }
    )
  })

  it('never unpacks a download whose SHA-256 differs', async () => {
    const home = scratch()
    const { release: pins } = await release()
    const ran: string[] = []
    const exec: Exec = async (file, args) => {
      ran.push(file)
      return { code: 0, stdout: '', stderr: '' }
    }
    await assert.rejects(
      masonCliBin({
        env: { HOME: home },
        os: 'linux',
        arch: 'x64',
        release: pins,
        exec,
        fetchBytes: async () => Buffer.from('not the bundle')
      }),
      (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.match(error.message, /has SHA-256 [0-9a-f]{64}, not the /)
        assert.match(error.message, /it was not unpacked$/)
        return true
      }
    )
    assert.deepEqual(ran, [])
    assert.equal(
      existsSync(masonCliDir({ HOME: home }, 'linux', 'x64', V)),
      false
    )
  })

  it('fetches, checks and unpacks the pinned bundle once; two runs at once end with one bundle', async () => {
    const home = scratch()
    const { bytes, release: pins } = await release()
    const fetched: string[] = []
    const said: string[] = []
    const options = {
      env: { HOME: home },
      os: 'linux',
      arch: 'x64',
      release: pins,
      say: (line: string) => said.push(line),
      fetchBytes: async (url: string) => {
        fetched.push(url)
        return bytes
      }
    }
    const [a, b] = await Promise.all([
      masonCliBin(options),
      masonCliBin(options)
    ])
    const dir = masonCliDir({ HOME: home }, 'linux', 'x64', V)
    assert.equal(dir, join(home, '.cache', 'edge-e2e', 'mason', V, 'linux-x64'))
    const bin = join(dir, `mason-cli-${V}`, 'bin', 'mason')
    assert.equal(a, bin)
    assert.equal(b, bin)
    assert.ok(existsSync(driversOf(bin)))
    // One bundle in place, and no unpacking directory left beside it:
    assert.deepEqual(readdirSync(join(dir, '..')), ['linux-x64'])
    assert.deepEqual(readdirSync(dir), [`mason-cli-${V}`])
    assert.deepEqual(fetched, [
      `https://releases.example.test/v${V}/mason-cli-${V}-linux-x64.tar.gz`,
      `https://releases.example.test/v${V}/mason-cli-${V}-linux-x64.tar.gz`
    ])
    assert.ok(said.some(line => line.includes('put in place by another run')))

    // A third run uses it without fetching:
    assert.equal(await masonCliBin(options), bin)
    assert.equal(fetched.length, 2)
  })

  it('never reads PATH', async () => {
    const home = scratch()
    const onPath = scratch()
    bundleAt(onPath)
    const { bytes, release: pins } = await release()
    const read: string[] = []
    const env = new Proxy(
      { HOME: home, PATH: join(onPath, `mason-cli-${V}`, 'bin') },
      {
        get: (target, name) => {
          read.push(String(name))
          return (target as any)[name]
        }
      }
    )
    const bin = await masonCliBin({
      env,
      os: 'linux',
      arch: 'x64',
      release: pins,
      fetchBytes: async () => bytes
    })
    assert.ok(bin.startsWith(join(home, '.cache', 'edge-e2e', 'mason')))
    assert.ok(!read.includes('PATH'), read.join(','))
  })

  it('blocks a platform the release lacks, and faults on a broken bundle', async () => {
    await assert.rejects(
      masonCliBin({
        env: { HOME: scratch() },
        os: 'plan9',
        arch: 'mips',
        release: releaseOf(Buffer.alloc(0)),
        fetchBytes: async () => Buffer.alloc(0)
      }),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.match(
          error.message,
          /^no mason-cli 2\.3\.1 release for plan9-mips/
        )
        return true
      }
    )

    // A directory already there without a whole bundle:
    const home = scratch()
    mkdirSync(masonCliDir({ HOME: home }, 'linux', 'x64', V), {
      recursive: true
    })
    const { bytes, release: pins } = await release()
    await assert.rejects(
      masonCliBin({
        env: { HOME: home },
        os: 'linux',
        arch: 'x64',
        release: pins,
        fetchBytes: async () => bytes
      }),
      /holds no whole mason-cli 2\.3\.1 bundle/
    )

    // tar fails:
    await assert.rejects(
      masonCliBin({
        env: { HOME: scratch() },
        os: 'linux',
        arch: 'x64',
        release: pins,
        fetchBytes: async () => bytes,
        exec: async () => ({ code: 2, stdout: '', stderr: 'bad archive\n' })
      }),
      /tar -xzf mason-cli-2\.3\.1-linux-x64\.tar\.gz failed: bad archive/
    )

    // A bundle without drivers/:
    const bare = await release({ drivers: false })
    const bareHome = scratch()
    await assert.rejects(
      masonCliBin({
        env: { HOME: bareHome },
        os: 'linux',
        arch: 'x64',
        release: bare.release,
        fetchBytes: async () => bare.bytes
      }),
      /holds no mason-cli-2\.3\.1\/bin\/mason with drivers\/ beside it/
    )
    assert.equal(
      existsSync(masonCliDir({ HOME: bareHome }, 'linux', 'x64', V)),
      false
    )
  })

  it('resolves once per process, and asks again after a failure', async () => {
    const bin = bundleAt(scratch())
    const home = scratch()
    const env = { MASON_CLI_BIN: bin, HOME: home }
    assert.equal(await resolvedMasonBin({ env }), bin)
    assert.equal(await resolvedMasonBin({ env }), bin)

    const later = {
      MASON_CLI_BIN: join(home, `mason-cli-${V}`, 'bin', 'mason'),
      HOME: home
    }
    await assert.rejects(resolvedMasonBin({ env: later }), /which is no file/)
    bundleAt(home)
    assert.equal(await resolvedMasonBin({ env: later }), later.MASON_CLI_BIN)
  })
})
