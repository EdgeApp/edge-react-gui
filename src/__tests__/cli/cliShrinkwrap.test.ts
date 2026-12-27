import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { CLI_NODE, NPM_CI_ARGS } from '../../../scripts/buildCliRelease'
import {
  dropUninstalled,
  fillFromRegistry,
  finishShrinkwrap,
  isGitSpec,
  isPinnedGit,
  isTarballGit,
  type LockEntry,
  type Lockfile,
  main,
  npmCiDryRun,
  packageName,
  preparedGitSources,
  type PreparedManifest,
  shapingOverrides,
  shrinkwrapRefusals,
  type StageManifest
} from '../../../scripts/cliShrinkwrap'

const tgz = (name: string, version: string): string =>
  `https://registry.npmjs.org/${name}/-/${
    name.split('/').pop() ?? name
  }-${version}.tgz`

/** The app's lock: entries with their source, without, and one aliased. */
const app: Lockfile = {
  packages: {
    '': { name: 'edge-react-gui' },
    'node_modules/aes-js': {
      version: '3.1.2',
      resolved: tgz('aes-js', '3.1.2'),
      integrity: 'sha512-app-aes'
    },
    'node_modules/elliptic': { version: '6.5.4' },
    'node_modules/edge-currency-accountbased': {
      version: '4.109.0',
      resolved: 'https://balls.edge.app/20261201000000-accountbased.tgz',
      integrity: 'sha512-packed'
    },
    'node_modules/x/node_modules/@scope/y': { version: '1.0.0' },
    'node_modules/string-width-cjs': { name: 'string-width', version: '4.2.3' }
  }
}

describe('cliShrinkwrap', () => {
  it('names an entry by its install path, or its alias target', () => {
    expect(packageName('node_modules/a/node_modules/@s/b', {})).toBe('@s/b')
    expect(packageName('node_modules/alias', { name: 'real' })).toBe('real')
  })

  it('accepts the app’s own files, and its unsourced versions from the registry', () => {
    const wrap: Lockfile = {
      packages: {
        '': { name: '@edgeapp/cli' },
        'node_modules/aes-js': app.packages['node_modules/aes-js'],
        'node_modules/edge-currency-accountbased':
          app.packages['node_modules/edge-currency-accountbased'],
        // Placed elsewhere than in the app, the same version.
        'node_modules/q/node_modules/elliptic': {
          version: '6.5.4',
          resolved: tgz('elliptic', '6.5.4'),
          integrity: 'sha512-registry'
        },
        'node_modules/parent/node_modules/bundled': {
          version: '0.0.1',
          inBundle: true
        }
      }
    }
    expect(shrinkwrapRefusals(app, wrap)).toEqual([])
  })

  it('refuses a version, a source or an integrity the app’s lock does not hold', () => {
    const wrap: Lockfile = {
      packages: {
        '': {},
        // A newer release in range: what a fresh resolution would take.
        'node_modules/elliptic': {
          version: '6.6.1',
          resolved: tgz('elliptic', '6.6.1'),
          integrity: 'sha512-newer'
        },
        // The app's version from another file.
        'node_modules/aes-js': {
          version: '3.1.2',
          resolved: tgz('aes-js', '3.1.2'),
          integrity: 'sha512-substituted'
        },
        // An unsourced version from somewhere but the registry.
        'node_modules/x/node_modules/@scope/y': {
          version: '1.0.0',
          resolved: 'https://example.invalid/y-1.0.0.tgz',
          integrity: 'sha512-elsewhere'
        },
        // No source at all.
        'node_modules/edge-currency-accountbased': { version: '4.109.0' }
      }
    }
    expect(shrinkwrapRefusals(app, wrap)).toEqual([
      "node_modules/elliptic (elliptic@6.6.1): not a version the app's lock holds",
      `node_modules/aes-js (aes-js@3.1.2): ${tgz(
        'aes-js',
        '3.1.2'
      )} is not the source the app's lock records`,
      "node_modules/x/node_modules/@scope/y (@scope/y@1.0.0): https://example.invalid/y-1.0.0.tgz is not the source the app's lock records",
      'node_modules/edge-currency-accountbased (edge-currency-accountbased@4.109.0): no resolved URL and integrity'
    ])
  })

  it('fills a missing source from the registry’s record of the exact version', async () => {
    const wrap: Lockfile = {
      packages: {
        '': {},
        'node_modules/aes-js': app.packages['node_modules/aes-js'],
        'node_modules/x/node_modules/@scope/y': { version: '1.0.0' },
        'node_modules/linked': { link: true }
      }
    }
    const asked: string[] = []
    const filled = await fillFromRegistry(wrap, async url => {
      asked.push(url)
      return {
        dist: { tarball: tgz('@scope/y', '1.0.0'), integrity: 'sha512-y' }
      }
    })
    expect(filled).toEqual({ count: 1, absent: new Set() })
    expect(asked).toEqual(['https://registry.npmjs.org/@scope%2fy/1.0.0'])
    expect(wrap.packages['node_modules/x/node_modules/@scope/y']).toEqual({
      version: '1.0.0',
      resolved: tgz('@scope/y', '1.0.0'),
      integrity: 'sha512-y'
    })
    await expect(
      fillFromRegistry(
        { packages: { 'node_modules/z': { version: '1.0.0' } } },
        async () => ({})
      )
    ).rejects.toThrow('gives no tarball and integrity')
  })

  it('asks for an aliased entry by its target’s name, and judges it by that', async () => {
    const key = 'node_modules/string-width-cjs'
    const wrap: Lockfile = { packages: { [key]: { ...app.packages[key] } } }
    const { asked, fetchJson } = registry()
    await fillFromRegistry(wrap, fetchJson)
    expect(asked).toEqual(['https://registry.npmjs.org/string-width/4.2.3'])
    expect(wrap.packages[key].resolved).toBe(tgz('string-width', '4.2.3'))
    // The app may hold the target under its own name, or another alias.
    const target: Lockfile = {
      packages: { 'node_modules/string-width': { version: '4.2.3' } }
    }
    for (const lock of [app, target])
      expect(shrinkwrapRefusals(lock, wrap)).toEqual([])
    // The alias is not the package of that name.
    const namesake = { packages: { [key]: { version: '4.2.3' } } }
    expect(shrinkwrapRefusals(namesake, wrap)).toEqual([
      `${key} (string-width@4.2.3): not a version the app's lock holds`
    ])
  })

  it('drops the app’s local packages and extraneous entries the seed carried', () => {
    const wrap: Lockfile = {
      packages: {
        '': {},
        'scripts/r3-hack': { version: '0.0.1', extraneous: true },
        'node_modules/old': { version: '1.0.0', extraneous: true },
        'node_modules/kept': { version: '1.0.0' }
      }
    }
    dropUninstalled(wrap)
    expect(Object.keys(wrap.packages)).toEqual(['', 'node_modules/kept'])
  })
})

const BS58 = 'ab5b5e509f1754cb4764496df89d49bccfd48753'
const GROESTL = 'ef6a04f1c4d2f0448f0882b5f213ef7a0659baee'
const bs58Key = 'node_modules/wifgrs/node_modules/bs58grscheck'
const groestlKey = 'node_modules/groestl-hash-js'
const bs58Git = `git+ssh://git@github.com/Groestlcoin/bs58grscheck.git#${BS58}`
const groestlGit = `git+ssh://git@github.com/Groestlcoin/groestl-hash-js.git#${GROESTL}`

/** The Groestlcoin packages, as npm locks them from the app's lock. */
const groestlLock = (): Lockfile => ({
  packages: {
    '': { name: '@edgeapp/cli' },
    'node_modules/wifgrs': {
      version: '2.0.6',
      resolved: tgz('wifgrs', '2.0.6'),
      integrity: 'sha512-wifgrs',
      dependencies: {
        bs58grscheck: 'https://github.com/Groestlcoin/bs58grscheck.git'
      }
    },
    [bs58Key]: {
      version: '3.0.1',
      resolved: bs58Git,
      dependencies: {
        'groestl-hash-js':
          'https://github.com/Groestlcoin/groestl-hash-js.git#master'
      }
    },
    [groestlKey]: { version: '1.0.0', resolved: groestlGit }
  }
})

/** A registry that has every version it is asked for. */
function registry(): {
  asked: string[]
  fetchJson: (url: string) => Promise<any>
} {
  const asked: string[] = []
  return {
    asked,
    fetchJson: async url => {
      asked.push(url)
      const [name, version] = url
        .replace('https://registry.npmjs.org/', '')
        .replace('%2f', '~')
        .split('/')
      return {
        dist: {
          tarball: tgz(name.replace('~', '/'), version),
          integrity: `sha512-registry-${name}`
        }
      }
    }
  }
}

describe('cliShrinkwrap, git dependencies', () => {
  it('keeps the commit a git dependency is pinned to, asking the registry nothing', async () => {
    const wrap = groestlLock()
    const { asked, fetchJson } = registry()
    expect((await fillFromRegistry(wrap, fetchJson)).count).toBe(0)
    expect(asked).toEqual([])
    expect(JSON.stringify(wrap)).toBe(JSON.stringify(groestlLock()))
    expect(shrinkwrapRefusals(groestlLock(), wrap)).toEqual([])
  })

  it('keeps every git entry of the app’s own lock', async () => {
    const real: Lockfile = JSON.parse(
      fs.readFileSync(
        path.resolve(__dirname, '../../../package-lock.json'),
        'utf8'
      )
    )
    const git = Object.entries(real.packages).filter(([, entry]) =>
      /^git[+:]/.test(entry.resolved ?? '')
    )
    expect(git.length).toBeGreaterThan(0)
    const wrap: Lockfile = {
      packages: Object.fromEntries(git.map(([key, e]) => [key, { ...e }]))
    }
    const { asked, fetchJson } = registry()
    expect((await fillFromRegistry(wrap, fetchJson)).count).toBe(0)
    expect(asked).toEqual([])
    expect(wrap.packages).toEqual(Object.fromEntries(git))
    for (const [, entry] of git)
      expect(isPinnedGit(entry.resolved ?? '')).toBe(true)
  })

  it('refuses the registry’s tarball in place of a pinned git source, once', () => {
    const wrap = groestlLock()
    for (const [key, name, version] of [
      [bs58Key, 'bs58grscheck', '3.0.1'],
      [groestlKey, 'groestl-hash-js', '1.0.0']
    ])
      Object.assign(wrap.packages[key], {
        resolved: tgz(name, version),
        integrity: 'sha512-registry'
      })
    expect(shrinkwrapRefusals(groestlLock(), wrap)).toEqual([
      `${bs58Key} (bs58grscheck@3.0.1): ${tgz(
        'bs58grscheck',
        '3.0.1'
      )} is not the source the app's lock records`,
      `${groestlKey} (groestl-hash-js@1.0.0): ${tgz(
        'groestl-hash-js',
        '1.0.0'
      )} is not the source the app's lock records`
    ])
  })

  /** The refusals of one entry, given what the app's lock records for it. */
  const judge = (ours: LockEntry, theirs: LockEntry): string[] =>
    shrinkwrapRefusals(
      { packages: { 'node_modules/g': { version: '1.0.0', ...theirs } } },
      { packages: { 'node_modules/g': { version: '1.0.0', ...ours } } }
    ).map(refusal => refusal.replace('node_modules/g (g@1.0.0): ', ''))

  it('refuses a git source with no full commit, or another than the app’s', () => {
    const repo = 'git+ssh://git@github.com/o/r.git'
    for (const resolved of [repo, `${repo}#main`, `${repo}#ab5b5e5`])
      expect(judge({ resolved }, { resolved })).toEqual([
        `${resolved} is a git address with no pinned commit`
      ])
    const resolved = `${repo}#${BS58}`
    const other = `${repo}#${GROESTL}`
    expect(judge({ resolved: other }, { resolved })).toEqual([
      `${other} is not the source the app's lock records`
    ])
    // Accepted with the same integrity on both sides, or on neither.
    const integrity = 'sha512-g'
    expect(judge({ resolved }, { resolved })).toEqual([])
    expect(judge({ resolved, integrity }, { resolved, integrity })).toEqual([])
    const refused = [`${resolved} is not the source the app's lock records`]
    expect(
      judge({ resolved, integrity }, { resolved, integrity: 'sha512-h' })
    ).toEqual(refused)
    expect(judge({ resolved }, { resolved, integrity })).toEqual(refused)
    expect(judge({ resolved, integrity }, { resolved })).toEqual(refused)
  })

  it('lets any copy the app’s lock holds of a version vouch for it', () => {
    const git: LockEntry = {
      version: '1.0.0',
      resolved: `git+ssh://git@github.com/o/g.git#${BS58}`
    }
    const packed: LockEntry = {
      version: '1.0.0',
      resolved: 'https://balls.edge.app/g.tgz',
      integrity: 'sha512-packed'
    }
    const third = { ...packed, resolved: 'https://example.invalid/g.tgz' }
    for (const [first, second] of [
      [git, packed],
      [packed, git]
    ]) {
      const lock: Lockfile = {
        packages: {
          'node_modules/g': first,
          'node_modules/a/node_modules/g': second
        }
      }
      const refusals = (entry: LockEntry): string[] =>
        shrinkwrapRefusals(lock, { packages: { 'node_modules/g': entry } })
      expect(refusals(git)).toEqual([])
      expect(refusals(packed)).toEqual([])
      expect(refusals(third)).toEqual([
        `node_modules/g (g@1.0.0): ${third.resolved} is not the source the app's lock records`
      ])
    }
  })

  it('refuses a pin install.sh’s npm would not fetch as one tarball, even the app’s own', () => {
    for (const resolved of [
      // These two need git.
      `git+ssh://git@git.example.com/o/r.git#${BS58}`,
      `git+ssh://git@github.com/o/r.git#${'a'.repeat(64)}`,
      // GitLab answers the address npm asks it for with 404, so this does too.
      `git+ssh://git@gitlab.com/group/sub/r.git#${BS58}`,
      // npm rewrites these, so install.sh's list would miss them.
      `git+https://github.com/o/r.git#${BS58}`,
      `git://github.com/o/r.git#${BS58}`,
      `git+ssh://git@github.com/o/r#${BS58}`
    ]) {
      expect(isPinnedGit(resolved)).toBe(true)
      expect(isTarballGit(resolved)).toBe(false)
      expect(judge({ resolved }, { resolved })).toEqual([
        `${resolved} is not in a form install.sh's npm fetches as one tarball`
      ])
    }
    for (const repo of [
      'github.com/o/r',
      'gist.github.com/0123abcd',
      'bitbucket.org/o/r',
      'git.sr.ht/~u/r'
    ]) {
      const resolved = `git+ssh://git@${repo}.git#${BS58}`
      expect(isTarballGit(resolved)).toBe(true)
      expect(judge({ resolved }, { resolved })).toEqual([])
    }
  })

  /**
   * `parent` asks for `g` as a git repository the app's lock has no source of.
   */
  async function unsourced(
    key: string,
    field: 'dependencies' | 'optionalDependencies',
    manifest?: StageManifest,
    entry: LockEntry = {}
  ): Promise<string[]> {
    const lock = (): Lockfile => ({
      packages: {
        '': { name: '@edgeapp/cli' },
        'node_modules/parent': {
          version: '2.0.0',
          resolved: tgz('parent', '2.0.0'),
          integrity: 'sha512-parent',
          [field]: { g: 'github:o/g', unplaced: 'github:o/unplaced' }
        },
        [key]: { version: '1.0.0', ...entry }
      }
    })
    const wrap = lock()
    await fillFromRegistry(wrap, registry().fetchJson)
    return shrinkwrapRefusals(lock(), wrap, manifest)
  }
  const hoisted = 'node_modules/g'
  const nested = 'node_modules/parent/node_modules/g'

  it('refuses a git dependency whose entry the app’s lock records no source of', async () => {
    for (const field of ['dependencies', 'optionalDependencies'] as const)
      for (const key of [hoisted, nested])
        expect(await unsourced(key, field)).toEqual([
          `${key} (g@1.0.0): asked for by node_modules/parent as github:o/g, and pinned to no commit`
        ])
    // The package's own dependency, too.
    const lock: Lockfile = {
      packages: {
        '': { dependencies: { g: 'o/g' } },
        [hoisted]: {
          version: '1.0.0',
          resolved: tgz('g', '1.0.0'),
          integrity: 'sha512-g'
        }
      }
    }
    expect(shrinkwrapRefusals(lock, lock)).toEqual([
      `${hoisted} (g@1.0.0): asked for by the package as o/g, and pinned to no commit`
    ])
  })

  it('judges the copy nearest the package that asks', () => {
    const between = 'node_modules/a/node_modules/g'
    const lock: Lockfile = {
      packages: {
        '': { name: '@edgeapp/cli' },
        'node_modules/a/node_modules/b': {
          version: '2.0.0',
          resolved: tgz('b', '2.0.0'),
          integrity: 'sha512-b',
          dependencies: { g: 'github:o/g' }
        },
        [between]: {
          version: '1.0.0',
          resolved: tgz('g', '1.0.0'),
          integrity: 'sha512-g'
        },
        // Pinned, but not the one b gets.
        [hoisted]: {
          version: '1.1.0',
          resolved: `git+ssh://git@github.com/o/g.git#${BS58}`
        }
      }
    }
    expect(shrinkwrapRefusals(lock, lock)).toEqual([
      `${between} (g@1.0.0): asked for by node_modules/a/node_modules/b as github:o/g, and pinned to no commit`
    ])
  })

  it('judges the range an override puts in a git dependency’s place', async () => {
    const field = 'dependencies'
    expect(
      await unsourced(hoisted, field, { overrides: { g: '1.0.0' } })
    ).toEqual([])
    expect(
      await unsourced(hoisted, field, {
        dependencies: { g: '^1.0.0' },
        overrides: { g: '$g' }
      })
    ).toEqual([])
    expect(
      await unsourced(hoisted, field, { overrides: { g: 'github:fork/g' } })
    ).toEqual([
      `${hoisted} (g@1.0.0): asked for by node_modules/parent as github:fork/g, and pinned to no commit`
    ])
    // npm ignores an empty override and '*'. A reference to nothing leaves
    // the package's own range too.
    for (const g of ['', '*', '$missing'])
      expect(await unsourced(hoisted, field, { overrides: { g } })).toEqual([
        `${hoisted} (g@1.0.0): asked for by node_modules/parent as github:o/g, and pinned to no commit`
      ])
  })

  it('finds the range a $name override refers to where npm does', async () => {
    const git = 'github:fork/g'
    const fields = [
      'devDependencies',
      'optionalDependencies',
      'dependencies',
      'peerDependencies'
    ] as const
    const overrides = { g: '$g' }
    for (const [i, field] of fields.entries()) {
      const only = { [field]: { g: '^1.0.0' }, overrides }
      expect(await unsourced(hoisted, 'dependencies', only)).toEqual([])
      // The earlier field wins over every later one.
      const manifest: StageManifest = { ...only }
      for (const later of fields.slice(i + 1)) manifest[later] = { g: git }
      expect(await unsourced(hoisted, 'dependencies', manifest)).toEqual([])
    }
  })

  it('refuses an override that is not a plain range under a plain name', () => {
    // Under a range that is a version, each would hide a git dependency.
    const lock = (): Lockfile => ({
      packages: {
        '': { dependencies: { g: '^1.0.0' } },
        [hoisted]: {
          version: '1.0.0',
          resolved: tgz('g', '1.0.0'),
          integrity: 'sha512-g'
        }
      }
    })
    expect(shrinkwrapRefusals(lock(), lock(), {})).toEqual([])
    for (const [name, override] of [
      ['g', { '.': 'github:fork/g' }],
      ['parent', { g: 'github:fork/g' }],
      ['g@^1.0.0', 'github:fork/g'],
      ['@scope/g@1', '1.0.0']
    ] as const)
      expect(
        shrinkwrapRefusals(lock(), lock(), { overrides: { [name]: override } })
      ).toEqual([
        `the override of ${name}: not a plain range under a plain name, so it is not followed and could hide an unpinned git dependency`
      ])
    // A scope's own @ starts no range.
    expect(
      shrinkwrapRefusals(lock(), lock(), { overrides: { '@scope/g': '1.0.0' } })
    ).toEqual([])
  })

  it('keeps the overrides of what the tree places, whatever their form', () => {
    const wrap: Lockfile = {
      packages: { '': {}, [nested]: {}, 'node_modules/@scope/y': {} }
    }
    const shaping = {
      g: '1.0.0',
      'g@^1.0.0': 'github:fork/g',
      '@scope/y': { '.': '1.0.0' },
      '@scope/y@1': '1.0.0'
    }
    expect(
      shapingOverrides(
        { ...shaping, absent: '1.0.0', 'absent@1': '1.0.0', '@scope/z': '1' },
        wrap
      )
    ).toEqual(shaping)
  })

  it('accepts a git dependency bundled in its parent, which npm does not fetch', async () => {
    expect(
      await unsourced(nested, 'dependencies', undefined, { inBundle: true })
    ).toEqual([])
  })

  it('finds the git sources npm would prepare', () => {
    // As the app has them: groestl-hash-js has a build script.
    const installed: Record<string, PreparedManifest | undefined> = {
      [bs58Key]: { scripts: { test: 'x', lint: 'x' } },
      [groestlKey]: { scripts: { build: 'grunt' } }
    }
    const prepared = (wrap: Lockfile = groestlLock()): string[] =>
      preparedGitSources(groestlLock(), wrap, key => installed[key])
    expect(prepared()).toEqual([groestlGit])
    for (const script of [
      'preinstall',
      'install',
      'postinstall',
      'prepack',
      'prepare'
    ]) {
      installed[groestlKey] = { scripts: { [script]: 'x' } }
      expect(prepared()).toEqual([groestlGit])
    }
    installed[groestlKey] = { workspaces: ['a'] }
    expect(prepared()).toEqual([groestlGit])
    installed[groestlKey] = {}
    expect(prepared()).toEqual([])

    // Placed twice, named once.
    const twice = groestlLock()
    twice.packages['node_modules/q/node_modules/bs58grscheck'] =
      twice.packages[bs58Key]
    // One that is not installed, or not the app's, cannot be ruled out.
    installed[bs58Key] = undefined
    expect(prepared(twice)).toEqual([bs58Git])
    const other = groestlLock()
    other.packages[groestlKey].resolved = groestlGit.replace(GROESTL, BS58)
    installed[bs58Key] = {}
    expect(prepared(other)).toEqual([groestlGit.replace(GROESTL, BS58)])
  })

  it('tells a git repository from every other range', () => {
    const git = [
      'git://example.com/o/r',
      'git+ssh://git@example.com/o/r.git',
      'git+https://example.com/r.git',
      'git+file:///x/y',
      'ssh://git@github.com/o/r.git',
      'git@github.com:o/r.git',
      'o/r',
      'o/r#semver:^1',
      'github:o/r',
      'gitlab:o/r',
      'bitbucket:o/r',
      'gist:0123abcd',
      'sourcehut:~u/r',
      'http://github.com/o/r',
      'https://github.com/o/r',
      'https://github.com/o/r/',
      'https://github.com/o/r/tree/main',
      'https://www.github.com/o/r.git#main',
      'https://gitlab.com/group/sub/r',
      'https://bitbucket.org/o/r',
      'https://gist.github.com/u/0123abcd',
      'https://git.sr.ht/~u/r',
      // Unreadable, so not known to be anything else.
      'https://['
    ]
    const notGit = [
      '',
      '*',
      'latest',
      '^1.0.0',
      '>=1 <2 || 3.x',
      'npm:a@1',
      'npm:@a/b@^1.0.0',
      'file:../x',
      './x',
      '../x.tgz',
      '/x/y',
      '~/x',
      'C:\\x',
      'c:/x',
      'https://github.com/o/r/releases/download/v1/a.tgz',
      'https://github.com/o/r/archive/main.tar.gz',
      'https://github.com/o/r/tarball/main',
      'https://gitlab.com/g/r/-/archive/main/r.tar.gz',
      'https://gitlab.com/g/r/repository/archive.tar.gz?ref=main',
      'https://bitbucket.org/o/r/get/main.tar.gz',
      'https://gist.github.com/u/0123abcd/raw/a.tgz',
      'https://git.sr.ht/~u/r/archive/main.tar.gz',
      'https://codeload.github.com/o/r/tar.gz/main',
      'https://balls.edge.app/a.tgz'
    ]
    expect(git.filter(spec => !isGitSpec(spec))).toEqual([])
    expect(notGit.filter(isGitSpec)).toEqual([])
  })

  it('replaces neither a source nor an integrity the lock records', async () => {
    const lock = (): Lockfile => ({
      packages: {
        'node_modules/a': { version: '1.0.0', resolved: tgz('a', '1.0.0') },
        'node_modules/b': { version: '1.0.0', integrity: 'sha512-app-b' }
      }
    })
    const wrap = lock()
    const theirs = 'https://registry.npmjs.org/other.tgz'
    const filled = await fillFromRegistry(wrap, async () => ({
      dist: { tarball: theirs, integrity: 'sha512-theirs' }
    }))
    expect(filled.count).toBe(2)
    expect(wrap.packages).toEqual({
      'node_modules/a': {
        version: '1.0.0',
        resolved: tgz('a', '1.0.0'),
        integrity: 'sha512-theirs'
      },
      'node_modules/b': {
        version: '1.0.0',
        resolved: theirs,
        integrity: 'sha512-app-b'
      }
    })
    expect(shrinkwrapRefusals(lock(), wrap)).toEqual([])
    // An integrity recorded without its source still has to match.
    wrap.packages['node_modules/b'].integrity = 'sha512-theirs'
    expect(shrinkwrapRefusals(lock(), wrap)).toEqual([
      `node_modules/b (b@1.0.0): ${theirs} is not the source the app's lock records`
    ])
  })

  it('gives an integrity to a registry source only', async () => {
    const lock = (): Lockfile => ({
      packages: {
        'node_modules/a': { version: '1.0.0', resolved: tgz('a', '1.0.0') },
        'node_modules/b': {
          version: '1.0.0',
          resolved: 'https://example.invalid/b.tgz'
        }
      }
    })
    const wrap = lock()
    const { asked, fetchJson } = registry()
    expect((await fillFromRegistry(wrap, fetchJson)).count).toBe(1)
    expect(asked).toEqual(['https://registry.npmjs.org/a/1.0.0'])
    expect(wrap.packages['node_modules/a']).toEqual({
      version: '1.0.0',
      resolved: tgz('a', '1.0.0'),
      integrity: 'sha512-registry-a'
    })
    expect(shrinkwrapRefusals(lock(), wrap)).toEqual([
      'node_modules/b (b@1.0.0): no integrity'
    ])
    // Not where the app's lock records another URL.
    const app = lock()
    app.packages['node_modules/a'].resolved = tgz('a', '1.0.0-other')
    expect(shrinkwrapRefusals(app, wrap)[0]).toContain(
      "is not the source the app's lock records"
    )
  })
})

describe('finishShrinkwrap', () => {
  const dirs: string[] = []
  const realFetch = global.fetch
  const realPath = process.env.PATH
  afterEach(() => {
    global.fetch = realFetch
    process.env.PATH = realPath
    // jestSetup.js makes console's functions mocks, whose calls a restore
    // keeps.
    jest.clearAllMocks()
    jest.restoreAllMocks()
    for (const dir of dirs.splice(0))
      fs.rmSync(dir, { recursive: true, force: true })
  })

  /** Installs a package in `dir`, as far as its package.json. */
  function install(dir: string, key: string, manifest: PreparedManifest): void {
    fs.mkdirSync(path.join(dir, key), { recursive: true })
    fs.writeFileSync(
      path.join(dir, key, 'package.json'),
      JSON.stringify(manifest)
    )
  }

  /** A stage holding `wrap`, and the app's lock beside it. */
  function stageOf(
    wrap: Lockfile,
    appLock: Lockfile,
    manifest: StageManifest = {}
  ): { stage: string; appLockFile: string; read: () => Lockfile } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-shrinkwrap-'))
    dirs.push(dir)
    const file = path.join(dir, 'npm-shrinkwrap.json')
    const appLockFile = path.join(dir, 'app-lock.json')
    fs.writeFileSync(file, JSON.stringify(wrap))
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest))
    fs.writeFileSync(appLockFile, JSON.stringify(appLock))
    // The app's git dependencies, as installed beside its lock.
    install(dir, bs58Key, {})
    install(dir, groestlKey, { scripts: { build: 'grunt' } })
    return {
      stage: dir,
      appLockFile,
      read: () => JSON.parse(fs.readFileSync(file, 'utf8'))
    }
  }

  /** The Groestlcoin packages, and one the app's lock has no source of. */
  const lockWithElliptic = (): Lockfile => {
    const lock = groestlLock()
    lock.packages['node_modules/elliptic'] = { version: '6.5.4' }
    return lock
  }

  /** Puts an `npm` that runs `script` first on the PATH. */
  function standInNpm(script: string): void {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-shrinkwrap-npm-'))
    dirs.push(bin)
    fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\n${script}\n`, {
      mode: 0o755
    })
    process.env.PATH = `${bin}${path.delimiter}${String(realPath)}`
  }

  it('writes the filled shrinkwrap, then tries its install', async () => {
    const { stage, appLockFile, read } = stageOf(
      lockWithElliptic(),
      lockWithElliptic()
    )
    const lines: string[] = []
    const checked: Array<[string, Lockfile]> = []
    const code = await finishShrinkwrap(stage, appLockFile, {
      fetchJson: registry().fetchJson,
      checkInstall: async dir => {
        checked.push([dir, read()])
      },
      log: text => lines.push(text),
      error: text => lines.push(text)
    })
    expect(lines).toEqual([
      "npm-shrinkwrap.json: 4 entries, each the app's (1 sources filled from the registry)",
      "npm ci --dry-run: the staged package installs with install.sh's npm version and flags"
    ])
    expect(code).toBe(0)
    // Once, on the file as it stays.
    expect(checked).toEqual([[stage, read()]])
    const { packages } = read()
    expect(packages[bs58Key].resolved).toBe(bs58Git)
    expect(packages[groestlKey]).toEqual({
      version: '1.0.0',
      resolved: groestlGit
    })
    expect(packages['node_modules/elliptic'].resolved).toBe(
      tgz('elliptic', '6.5.4')
    )
  })

  it('names each entry it refuses', async () => {
    const wrap = groestlLock()
    wrap.packages[bs58Key].resolved = bs58Git.replace(/#.*/, '')
    wrap.packages[groestlKey].version = '2.0.0'
    const { stage, appLockFile } = stageOf(wrap, groestlLock())
    const errors: string[] = []
    const checkInstall = jest.fn(async () => {})
    const code = await finishShrinkwrap(stage, appLockFile, {
      fetchJson: registry().fetchJson,
      checkInstall,
      error: text => errors.push(text)
    })
    expect(code).toBe(1)
    expect(errors[0]).toContain('(2 refused)')
    expect(errors.slice(1)).toEqual([
      `  ${bs58Key} (bs58grscheck@3.0.1): git+ssh://git@github.com/Groestlcoin/bs58grscheck.git is a git address with no pinned commit`,
      `  ${groestlKey} (groestl-hash-js@2.0.0): not a version the app's lock holds`
    ])
    expect(checkInstall).not.toHaveBeenCalled()
  })

  it('refuses a git source whose prepare script would run, or is unknown', async () => {
    const { stage, appLockFile } = stageOf(groestlLock(), groestlLock())
    install(stage, groestlKey, { scripts: { prepare: 'grunt' } })
    fs.rmSync(path.join(stage, bs58Key), { recursive: true })
    const errors: string[] = []
    const checkInstall = jest.fn(async () => {})
    const code = await finishShrinkwrap(stage, appLockFile, {
      fetchJson: registry().fetchJson,
      checkInstall,
      error: text => errors.push(text)
    })
    expect(code).toBe(1)
    expect(errors[0]).toContain('have a `prepare` script')
    expect(errors.slice(1).sort()).toEqual([`  ${bs58Git}`, `  ${groestlGit}`])
    expect(checkInstall).not.toHaveBeenCalled()
  })

  it('fails when the install does', async () => {
    const { stage, appLockFile } = stageOf(groestlLock(), groestlLock())
    const logs: string[] = []
    const errors: string[] = []
    const code = await finishShrinkwrap(stage, appLockFile, {
      fetchJson: registry().fetchJson,
      checkInstall: async () => {
        throw new Error('npm refuses it')
      },
      log: text => logs.push(text),
      error: text => errors.push(text)
    })
    expect(code).toBe(1)
    expect(errors).toEqual(['npm refuses it'])
    expect(logs.join()).not.toContain('npm ci')
  })

  it('tries the installer’s npm ci in the stage, as a dry run', async () => {
    const { stage } = stageOf(groestlLock(), groestlLock())
    standInNpm('pwd -P >> ran; echo "$@" >> ran')
    await npmCiDryRun(stage)
    const cwd = fs.realpathSync(stage)
    const npm = `exec --yes -- npm@${CLI_NODE.npm}`
    expect(fs.readFileSync(path.join(stage, 'ran'), 'utf8')).toBe(
      `${cwd}\n${npm} --version\n${cwd}\n${npm} ${NPM_CI_ARGS.join(
        ' '
      )} --dry-run\n`
    )
  })

  /** Shell that runs only for the `npm ci`, not for the `--version` before. */
  const onCi = (script: string): string =>
    `case "$*" in *--version) exit 0 ;; esac; ${script}`

  it('gives npm’s output when the npm ci fails', async () => {
    const { stage } = stageOf(groestlLock(), groestlLock())
    standInNpm(
      onCi('echo "on stdout"; echo "npm error code EUSAGE" >&2; exit 1')
    )
    await expect(npmCiDryRun(stage)).rejects.toThrow(
      /failed in the staged package \(exit code 1\), so no release of it would install\non stdout\nnpm error code EUSAGE$/
    )
  })

  it('does not blame the package when npm is stopped or never starts', async () => {
    const { stage } = stageOf(groestlLock(), groestlLock())
    const failure = async (): Promise<Error & { cause?: unknown }> =>
      await npmCiDryRun(stage).then(
        () => {
          throw new Error('npm ci passed')
        },
        (error: unknown) => error as Error
      )
    standInNpm(onCi('echo "npm warn something harmless"; kill -9 $$'))
    const killed = await failure()
    expect(killed.message).toMatch(
      /\(killed by SIGKILL\), before npm could judge it\nnpm warn something harmless$/
    )
    expect(killed.cause).toMatchObject({ signal: 'SIGKILL' })

    // The runtime's npm cannot be fetched.
    standInNpm('echo "npm error code ENOTFOUND" >&2; exit 1')
    const { message } = await failure()
    expect(message).toMatch(
      /^Could not run npm@.* \(exit code 1\)\nnpm error code ENOTFOUND$/
    )
    expect(message).not.toContain('no release')

    process.env.PATH = path.join(stage, 'nowhere')
    expect((await failure()).message).toMatch(/\(spawn npm ENOENT\)$/)
  })

  it('tries the install by default, and fails with npm’s output', async () => {
    const { stage, appLockFile } = stageOf(groestlLock(), groestlLock())
    jest.spyOn(console, 'log').mockImplementation(() => {})
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    standInNpm(onCi('echo "npm error code EUSAGE" >&2; exit 1'))
    expect(await main([stage, appLockFile])).toBe(1)
    expect(error.mock.calls).toEqual([
      [expect.stringMatching(/\(exit code 1\).*\nnpm error code EUSAGE$/)]
    ])
  })

  it('retries the registry twice, then fails', async () => {
    const { stage, appLockFile } = stageOf(
      lockWithElliptic(),
      lockWithElliptic()
    )
    jest.spyOn(console, 'log').mockImplementation(() => {})
    standInNpm('exit 0')
    let calls = 0
    const answer = (failures: number): void => {
      calls = 0
      global.fetch = (async (url: string) => {
        if (++calls <= failures) return { ok: false, status: 503 }
        const document = JSON.stringify(await registry().fetchJson(url))
        return { ok: true, arrayBuffer: async () => Buffer.from(document) }
      }) as any
    }
    answer(3)
    await expect(main([stage, appLockFile])).rejects.toThrow(
      'https://registry.npmjs.org/elliptic/6.5.4: HTTP 503'
    )
    expect(calls).toBe(3)
    answer(2)
    expect(await main([stage, appLockFile])).toBe(0)
    expect(calls).toBe(3)

    // A proxy's page in place of the registry's JSON is no answer either.
    const { fetch } = global
    let pages = 0
    global.fetch = (async (url: string) => {
      if (++pages > 1) return await fetch(url)
      const page = Buffer.from('<html>proxy</html>')
      return { ok: true, arrayBuffer: async () => page }
    }) as any
    const again = stageOf(lockWithElliptic(), lockWithElliptic())
    calls = 3
    expect(await main([again.stage, again.appLockFile])).toBe(0)
    expect(pages).toBe(2)
  })

  it('judges by the stage’s overrides, and drops what no install places', async () => {
    const g: LockEntry = {
      version: '1.0.0',
      resolved: tgz('g', '1.0.0'),
      integrity: 'sha512-g'
    }
    const lock: Lockfile = {
      packages: {
        '': { dependencies: { g: '^1.0.0' } },
        'node_modules/g': g,
        'node_modules/old': { version: '1.0.0', extraneous: true },
        'scripts/r3-hack': { version: '0.0.1' }
      }
    }
    const { stage, appLockFile, read } = stageOf(lock, lock, {
      overrides: { g: 'github:fork/g' }
    })
    const errors: string[] = []
    const code = await finishShrinkwrap(stage, appLockFile, {
      fetchJson: registry().fetchJson,
      error: text => errors.push(text)
    })
    expect(code).toBe(1)
    expect(errors.slice(1)).toEqual([
      '  node_modules/g (g@1.0.0): asked for by the package as github:fork/g, and pinned to no commit'
    ])
    expect(Object.keys(read().packages)).toEqual(['', 'node_modules/g'])
  })

  it('names every refusal when the registry lacks a git dependency', async () => {
    const lock = groestlLock()
    lock.packages['node_modules/p'] = {
      version: '2.0.0',
      resolved: tgz('p', '2.0.0'),
      integrity: 'sha512-p',
      dependencies: { g: 'github:o/g' }
    }
    // Asked for as a git repository, with no source in the app's lock.
    lock.packages['node_modules/g'] = { version: '1.0.0' }
    lock.packages['node_modules/private'] = { version: '1.0.0' }
    lock.packages['node_modules/sourced'] = {
      version: '1.0.0',
      resolved: tgz('sourced', '1.0.0')
    }
    const wrap: Lockfile = JSON.parse(JSON.stringify(lock))
    wrap.packages[groestlKey].version = '2.0.0'
    const { stage, appLockFile } = stageOf(wrap, lock)
    global.fetch = (async () => ({ ok: false, status: 404 })) as any
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    expect(await main([stage, appLockFile])).toBe(1)
    expect(error.mock.calls.slice(1)).toEqual([
      [
        `  ${groestlKey} (groestl-hash-js@2.0.0): not a version the app's lock holds`
      ],
      [
        '  node_modules/g (g@1.0.0): asked for by node_modules/p as github:o/g, and pinned to no commit'
      ],
      [
        '  node_modules/private (private@1.0.0): no resolved URL and integrity, and the npm registry has no such version'
      ],
      [
        '  node_modules/sourced (sourced@1.0.0): no integrity, and the npm registry has no such version'
      ]
    ])
  })

  it('names the address when the registry cannot be reached or read', async () => {
    const { stage, appLockFile } = stageOf(
      lockWithElliptic(),
      lockWithElliptic()
    )
    const url = 'https://registry.npmjs.org/elliptic/6.5.4'
    const failed = Object.assign(new TypeError('fetch failed'), {
      cause: new Error('getaddrinfo ENOTFOUND registry.npmjs.org')
    })
    global.fetch = (async () => {
      throw failed
    }) as any
    await expect(main([stage, appLockFile])).rejects.toMatchObject({
      message: `${url}: fetch failed (getaddrinfo ENOTFOUND registry.npmjs.org)`,
      cause: failed
    })
    const page = Buffer.from('<html>proxy</html>')
    global.fetch = (async () => ({
      ok: true,
      arrayBuffer: async () => page
    })) as any
    await expect(main([stage, appLockFile])).rejects.toThrow(
      `${url}: the answer is not JSON`
    )
  })

  it('exits 1 when it refuses a stage or cannot read one', () => {
    // publish:cli reads nothing but this status before it packs the stage.
    const exec = (stage: string, appLockFile: string): [unknown, string] => {
      const { status, stderr } = spawnSync(
        process.execPath,
        [
          '-r',
          'sucrase/register',
          'scripts/cliShrinkwrap.ts',
          stage,
          appLockFile
        ],
        { cwd: path.resolve(__dirname, '../../..'), encoding: 'utf8' }
      )
      return [status, stderr]
    }
    const wrap = groestlLock()
    wrap.packages[groestlKey].version = '2.0.0'
    const { stage, appLockFile } = stageOf(wrap, groestlLock())
    expect(exec(stage, appLockFile)).toEqual([
      1,
      expect.stringContaining('(1 refused)')
    ])
    fs.rmSync(path.join(stage, 'npm-shrinkwrap.json'))
    expect(exec(stage, appLockFile)).toEqual([
      1,
      expect.stringContaining('ENOENT')
    ])
  })

  it('needs a stage and the app’s lock', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    expect(await main([])).toBe(2)
    expect(await main(['stage'])).toBe(2)
    expect(error).toHaveBeenCalledWith(
      'usage: cliShrinkwrap.ts <stage> <app package-lock.json>'
    )
  })
})
