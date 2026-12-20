import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, describe, it } from 'node:test'

import { execFile } from '../exec'
import {
  fakeRegistry,
  fixtureGit,
  type ModuleWorld,
  moduleWorld
} from '../test/fakes'
import {
  BASE58,
  buildBranchOf,
  buildBranchPrefixOf,
  checkPinTargets,
  type Composition,
  type CompositionContext,
  compositionHash,
  MODULES,
  newRunId,
  parseWiths,
  registryEntry,
  resolveComposition
} from './compositions'

const SHA = 'a'.repeat(40)

describe('--with parsing', () => {
  it('reads versions and refs, in modules.json order', () => {
    assert.deepEqual(
      parseWiths([
        'zcash-native=v2.56.0',
        `edge-currency-accountbased=${SHA}`,
        'edge-core-js=2.56.0',
        'edge-sync-client=jon/fixLogin',
        'edge-login-ui-rn=1.2.3-beta.1',
        'edge-info-server=develop'
      ]),
      [
        { module: 'edge-core-js', ref: '2.56.0', version: true },
        { module: 'edge-sync-client', ref: 'jon/fixLogin', version: false },
        { module: 'edge-login-ui-rn', ref: '1.2.3-beta.1', version: true },
        { module: 'edge-currency-accountbased', ref: SHA, version: false },
        { module: 'zcash-native', ref: 'v2.56.0', version: false },
        { module: 'edge-info-server', ref: 'develop', version: false }
      ]
    )
  })

  it('blocks an unknown module, listing the modules', () => {
    assert.throws(
      () => parseWiths(['edge-nope=x']),
      /no known module edge-nope; the modules are edge-react-gui, edge-core-js, .*edge-info-server/
    )
  })

  it('blocks a module named twice, an empty side, and a version for the GUI or a server', () => {
    assert.throws(
      () => parseWiths(['edge-core-js=a', 'edge-core-js=b']),
      /names edge-core-js twice/
    )
    assert.throws(() => parseWiths(['=x']), /takes <module>=<ref>/)
    assert.throws(() => parseWiths(['edge-core-js=']), /takes <module>=<ref>/)
    assert.throws(() => parseWiths(['edge-core-js']), /takes <module>=<ref>/)
    assert.throws(
      () => parseWiths(['edge-react-gui=4.40.0']),
      /edge-react-gui takes a branch or commit, not 4\.40\.0/
    )
    assert.throws(
      () => parseWiths(['edge-info-server=1.0.0']),
      /edge-info-server takes a branch or commit/
    )
  })

  it('needs edge-core-js at a branch to name edge-sync-client', () => {
    const message =
      /edge-sync-client is pinned through edge-core-js; name edge-core-js at a branch \(--with edge-core-js=<branch>\)/
    assert.throws(() => {
      checkPinTargets(parseWiths(['edge-sync-client=paul/sync']))
    }, message)
    assert.throws(() => {
      checkPinTargets(
        parseWiths(['edge-sync-client=paul/sync', 'edge-core-js=2.57.0'])
      )
    }, message)
    checkPinTargets(
      parseWiths(['edge-sync-client=paul/sync', 'edge-core-js=jon/fixLogin'])
    )
  })

  it('knows every module the plan names', () => {
    assert.equal(MODULES['edge-sync-client'].pack?.installer, 'yarn')
    assert.deepEqual(MODULES['zcash-native'].pinnedInto, ['root', '*'])
    assert.deepEqual(MODULES['zcash-native'].pack?.requires, [
      'xcodebuild',
      'rustup',
      'cargo'
    ])
    assert.equal(
      MODULES['edge-currency-accountbased'].pack?.env?.NODE_OPTIONS,
      '--max-old-space-size=8192'
    )
    for (const name of ['edge-login-server', 'edge-sync-server'])
      assert.equal(MODULES[name].kind, 'server')
  })
})

describe('the composition hash and branch', () => {
  const gui = { ref: 'develop', identifier: 'develop', commit: SHA }
  const composition: Composition = {
    gui,
    modules: [],
    servers: [],
    production: false
  }

  it('is the same in any order, and changes with any value', () => {
    const a = compositionHash(SHA, [
      ['edge-core-js', 'c1-p123456'],
      ['edge-sync-client', 'c2'],
      ['zcash-native', 'npm:0.1.1']
    ])
    const b = compositionHash(SHA, [
      ['zcash-native', 'npm:0.1.1'],
      ['edge-sync-client', 'c2'],
      ['edge-core-js', 'c1-p123456']
    ])
    assert.equal(a, b)
    assert.match(a, /^[0-9a-f]{64}$/)
    for (const changed of [
      compositionHash('b'.repeat(40), [['edge-core-js', 'c1-p123456']]),
      compositionHash(SHA, [['edge-core-js', 'c1-p654321']]),
      compositionHash(SHA, [['edge-core-js', 'c9-p123456']]),
      compositionHash(SHA, [['zcash-native', 'npm:0.1.2']])
    ])
      assert.notEqual(changed, a)
  })

  it('keys a production composition apart, and keeps a develop one as it was', () => {
    const values: Array<[string, string]> = [['edge-core-js', 'c1']]
    const develop = compositionHash(SHA, values)
    // The hash before production was keyed, the SHA-256 of
    // [["edge-core-js","c1"],["edge-react-gui",SHA]], so a develop
    // composition still finds its existing build branches:
    assert.equal(
      develop,
      'c0a3b37248d3292dc0b704f09ab4d5a5af000f9145fc8e2d4c949e63d3be12dc'
    )
    assert.equal(compositionHash(SHA, values, false), develop)
    assert.notEqual(compositionHash(SHA, values, true), develop)
  })

  it('names the branch after the first branch module in modules.json order, else the GUI', () => {
    const kept = [
      { module: 'zcash-native', identifier: 'z_branch', commit: SHA },
      { module: 'edge-core-js', identifier: '2.57.0' },
      { module: 'edge-sync-client', identifier: 'paul_sync', commit: SHA }
    ]
    assert.equal(
      buildBranchPrefixOf(composition, kept, `0123456789${'f'.repeat(54)}`),
      'e2e-build_paul_sync_01234567'
    )
    assert.equal(
      buildBranchOf(composition, kept, `0123456789${'f'.repeat(54)}`, 'Zz9a'),
      'e2e-build_paul_sync_01234567_Zz9a'
    )
    assert.equal(
      buildBranchOf(composition, [kept[1]], 'abcdef0123', 'AAAA'),
      'e2e-build_develop_abcdef01_AAAA'
    )
    // A run id drawn by default is four base58 characters:
    assert.match(
      buildBranchOf(composition, [kept[1]], 'abcdef0123'),
      /^e2e-build_develop_abcdef01_[1-9A-HJ-NP-Za-km-z]{4}$/
    )
  })

  it('draws run ids from the base58 alphabet only', () => {
    assert.equal(BASE58.length, 58)
    assert.ok(!/[0OIl]/.test(BASE58))
    const seen = new Set<string>()
    for (let i = 0; i < 2000; i++) {
      const id = newRunId()
      assert.match(id, /^[1-9A-HJ-NP-Za-km-z]{4}$/)
      seen.add(id)
    }
    assert.ok(seen.size > 1900)
  })
})

describe('resolution', () => {
  let world: ModuleWorld
  before(() => {
    world = moduleWorld()
  })

  function context(registry = fakeRegistry(world.registry)): {
    ctx: CompositionContext
    registry: ReturnType<typeof fakeRegistry>
    dir: string
  } {
    const cache = world.cache()
    return {
      ctx: { cache, exec: execFile, fetchFn: registry.fetchFn },
      registry,
      dir: cache.dir
    }
  }

  it('resolves branches, commits and versions, with identifiers and owners, and fetches nothing unnamed', async () => {
    const { ctx, registry, dir } = context()
    const composition = await resolveComposition(
      ctx,
      parseWiths([
        'edge-react-gui=paul/e2eStackSwitch',
        'edge-core-js=jon/fixLogin',
        `edge-sync-client=${world.commits.sync}`,
        'edge-login-ui-rn=3.1.0',
        'edge-info-server=a/b/c'
      ])
    )
    assert.deepEqual(composition.gui, {
      ref: 'paul/e2eStackSwitch',
      commit: world.commits.gui,
      identifier: 'paul_e2eStackSwitch',
      owner: 'paul'
    })
    const [core, sync, loginUi] = composition.modules
    assert.equal(core.commit, world.commits.coreFix)
    assert.equal(core.identifier, 'jon_fixLogin')
    assert.equal(core.owner, 'jon')
    assert.equal(sync.commit, world.commits.sync)
    assert.equal(loginUi.registry?.version, '3.1.0')
    assert.equal(loginUi.commit, undefined)
    assert.deepEqual(composition.servers, [
      { module: 'edge-info-server', ref: 'a/b/c', version: false }
    ])
    assert.deepEqual(registry.urls, [
      'https://registry.npmjs.org/edge-login-ui-rn/3.1.0'
    ])
    assert.ok(!existsSync(join(dir, 'zcash-native.git')))
    assert.ok(!existsSync(join(dir, 'edge-info-server.git')))
  })

  it('blocks a missing ref and a missing registry version', async () => {
    const { ctx } = context()
    await assert.rejects(
      resolveComposition(
        ctx,
        parseWiths(['edge-react-gui=develop', 'edge-core-js=jon/nothing'])
      ),
      /edge-core-js has no branch, tag or commit jon\/nothing on origin/
    )
    await assert.rejects(
      resolveComposition(
        ctx,
        parseWiths(['edge-react-gui=develop', 'edge-core-js=9.9.9'])
      ),
      /edge-core-js@9\.9\.9 is not on the npm registry/
    )
  })

  it('runs the GUI on a branch only', async () => {
    const { ctx } = context()
    await assert.rejects(
      resolveComposition(
        ctx,
        parseWiths([`edge-react-gui=${world.commits.gui}`])
      ),
      /edge-react-gui runs on a branch: .* is a commit or tag/
    )
    await assert.rejects(
      resolveComposition(ctx, parseWiths(['edge-react-gui=v4.40.0'])),
      /is a commit or tag/
    )
    await assert.rejects(
      resolveComposition(ctx, parseWiths(['edge-core-js=jon/fixLogin'])),
      /build needs the checkout's branch, or --with edge-react-gui=<branch>/
    )
  })

  it("reads the checkout's branch and HEAD, and blocks detached or unpushed ones", async () => {
    const { ctx } = context()
    const checkout = mkdtempSync(join(tmpdir(), 'edge-e2e-checkout-'))
    fixtureGit(
      checkout,
      'clone',
      '--quiet',
      world.origins['edge-react-gui'],
      '.'
    )
    fixtureGit(checkout, 'checkout', '--quiet', 'paul/e2eStackSwitch')
    const named = parseWiths(['edge-core-js=jon/fixLogin'])
    const composition = await resolveComposition(ctx, named, checkout)
    assert.equal(composition.gui.ref, 'paul/e2eStackSwitch')
    assert.equal(composition.gui.commit, world.commits.gui)

    // An older commit of the branch is on origin too:
    fixtureGit(
      checkout,
      'checkout',
      '--quiet',
      '-B',
      'master',
      world.commits.guiOld
    )
    assert.equal(
      (await resolveComposition(ctx, [], checkout)).gui.commit,
      world.commits.guiOld
    )

    fixtureGit(checkout, 'checkout', '--quiet', '--detach')
    await assert.rejects(
      resolveComposition(ctx, named, checkout),
      /check out a branch, or name --with edge-react-gui=<branch>/
    )

    fixtureGit(checkout, 'checkout', '--quiet', '-b', 'jon/local')
    await assert.rejects(
      resolveComposition(ctx, named, checkout),
      /push jon\/local: [0-9a-f]{8} is not on origin/
    )
    fixtureGit(checkout, 'checkout', '--quiet', 'paul/e2eStackSwitch')
    writeFileSync(join(checkout, 'local.txt'), 'local\n')
    fixtureGit(checkout, 'add', 'local.txt')
    fixtureGit(checkout, 'commit', '--quiet', '--no-gpg-sign', '-m', 'local')
    await assert.rejects(
      resolveComposition(ctx, named, checkout),
      /push paul\/e2eStackSwitch: [0-9a-f]{8} is not on origin/
    )

    await assert.rejects(
      resolveComposition(ctx, named, join(checkout, 'nowhere')),
      /does not exist/
    )
    const empty = mkdtempSync(join(tmpdir(), 'edge-e2e-empty-'))
    fixtureGit(empty, 'init', '--quiet', '--initial-branch=master')
    await assert.rejects(resolveComposition(ctx, named, empty), /has no commit/)
  })

  it('blocks edge-sync-client without edge-core-js at a branch before any fetch', async () => {
    const { ctx, registry, dir } = context()
    await assert.rejects(
      resolveComposition(
        ctx,
        parseWiths(['edge-react-gui=develop', 'edge-sync-client=paul/sync'])
      ),
      /pinned through edge-core-js/
    )
    assert.deepEqual(registry.urls, [])
    assert.ok(!existsSync(join(dir, 'edge-react-gui.git')))
  })

  it('reports a registry that fails', async () => {
    const failing = (async () =>
      new Response('down', { status: 503 })) as unknown as typeof fetch
    await assert.rejects(
      registryEntry(failing, '@scope/pkg', '1.0.0'),
      /the npm registry answered 503 for https:\/\/registry\.npmjs\.org\/@scope%2fpkg\/1\.0\.0/
    )
  })
})
