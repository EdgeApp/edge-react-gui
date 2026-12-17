import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { before, describe, it } from 'node:test'

import { defaultConfig } from '../../config'
import { execFile } from '../../exec'
import {
  type FakeMason,
  fakeMason,
  TEST_MASON_URL,
  testTarget
} from '../../test/fakeMason'
import {
  commitFiles,
  DEV_SPACE,
  E2E_MASONFILE,
  fakeRegistry,
  fakeSpaces,
  fixtureGit,
  type ModuleWorld,
  moduleWorld,
  PACK_MASONFILE,
  PACK_ONLY_MASONFILE,
  PINS_ONLY_MASONFILE,
  registryIntegrity,
  scriptedExec
} from '../../test/fakes'
import { parseWiths, resolveComposition } from '../compositions'
import { masonClient } from './mason'
import {
  hasPackWorkflow,
  labelOf,
  packCacheKey,
  packPathOf,
  type PackRecord,
  type PackRunContext,
  planPacks,
  readPackRecord,
  runPacks,
  writePackRecord
} from './packs'
import { pinsHash, tarballName } from './tarball'

const BASE = 'https://balls.edge.app'
const KEY = { accessKey: 'TESTKEY', secretKey: 'test-secret-0001' }

let world: ModuleWorld
before(() => {
  world = moduleWorld()
  // A core branch that does not depend on edge-sync-client:
  const core = world.origins['edge-core-js']
  fixtureGit(core, 'checkout', '--quiet', '-b', 'paul/noSync')
  commitFiles(
    core,
    { 'package.json': { name: 'edge-core-js', version: '2.56.1' } },
    'no sync'
  )
  fixtureGit(core, 'checkout', '--quiet', 'master')
})

async function planOf(
  withs: string[],
  registryEntries: Record<string, any> = world.registry
): Promise<{
  plan: Awaited<ReturnType<typeof planPacks>>
  registry: ReturnType<typeof fakeRegistry>
  dir: string
}> {
  const registry = fakeRegistry(registryEntries)
  const cache = world.cache()
  const ctx = { cache, exec: execFile, fetchFn: registry.fetchFn }
  const composition = await resolveComposition(ctx, parseWiths(withs))
  const plan = await planPacks(
    { cache, fetchFn: registry.fetchFn, publicBase: BASE },
    composition
  )
  return { plan, registry, dir: cache.dir }
}

const syncUrl = (): string =>
  `${BASE}/${tarballName('edge-sync-client', '0.2.9', world.commits.sync, {})}`

describe('the pack plan', () => {
  it('packs edge-sync-client into edge-core-js, deepest first, and pins core at the root', async () => {
    const { plan } = await planOf([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-core-js=master',
      'edge-sync-client=paul/sync'
    ])
    const [core, sync] = plan.modules
    assert.equal(sync.level, 0)
    assert.equal(core.level, 1)
    assert.equal(sync.url, syncUrl())
    assert.deepEqual(core.pins, { 'edge-sync-client': syncUrl() })
    const hash = pinsHash(core.pins)
    assert.equal(
      core.url,
      `${BASE}/edge-core-js-2.56.0-${world.commits.core.slice(
        0,
        8
      )}-p${hash}.tgz`
    )
    assert.equal(core.value, `${world.commits.core}-p${hash}`)
    assert.equal(core.label, labelOf(world.commits.core, core.pins))
    assert.equal(sync.value, world.commits.sync)
    assert.deepEqual(
      plan.levels.map(level => level.map(m => m.module)),
      [['edge-sync-client'], ['edge-core-js']]
    )
    assert.deepEqual(plan.rootPins, { 'edge-core-js': core.url })
    assert.deepEqual(plan.dropped, [])
  })

  it('pins a native at the root and, through "*", into accountbased', async () => {
    const { plan } = await planOf([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-currency-accountbased=paul/widen',
      'zcash-native=master'
    ])
    const [accountbased, zcash] = plan.modules
    assert.equal(zcash.level, 0)
    assert.equal(accountbased.level, 1)
    assert.deepEqual(accountbased.pins, { 'zcash-native': zcash.url })
    assert.deepEqual(plan.rootPins, {
      'edge-currency-accountbased': accountbased.url,
      'zcash-native': zcash.url
    })
  })

  it('pins a named version as the bare version at the root and as its registry tarball into a packed consumer', async () => {
    const { plan, registry, dir } = await planOf([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-currency-accountbased=master',
      'zcash-native=0.1.1',
      'edge-core-js=2.57.0'
    ])
    const [core, accountbased, zcash] = plan.modules
    assert.equal(core.value, 'npm:2.57.0')
    assert.equal(zcash.value, 'npm:0.1.1')
    assert.deepEqual(accountbased.pins, {
      'zcash-native':
        'https://registry.npmjs.org/zcash-native/-/zcash-native-0.1.1.tgz'
    })
    assert.deepEqual(plan.rootPins, {
      'edge-core-js': '2.57.0',
      'edge-currency-accountbased': accountbased.url,
      'zcash-native': '0.1.1'
    })
    assert.deepEqual(
      plan.levels.map(level => level.map(m => m.module)),
      [['edge-currency-accountbased']]
    )
    // Nothing unnamed was fetched or looked up:
    assert.deepEqual(
      registry.urls.filter(
        url => !/(edge-core-js\/2\.57\.0|zcash-native\/0\.1\.1)$/.test(url)
      ),
      []
    )
    for (const unnamed of [
      'edge-sync-client',
      'edge-login-ui-rn',
      'zcash-native'
    ])
      assert.ok(!existsSync(join(dir, `${unnamed}.git`)))
  })

  it('leaves a consumer that names a native only as a peer unpinned', async () => {
    const { plan } = await planOf([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-currency-accountbased=paul/noZcash',
      'zcash-native=paul/nodePlugins'
    ])
    assert.deepEqual(plan.modules[0].pins, {})
    assert.deepEqual(
      plan.levels.map(level => level.length),
      [2]
    )
  })

  it('blocks an explicit pin the consumer does not take, and a root module the GUI does not name', async () => {
    await assert.rejects(
      planOf([
        'edge-react-gui=paul/e2eStackSwitch',
        'edge-core-js=paul/noSync',
        'edge-sync-client=paul/sync'
      ]),
      /edge-core-js@paul\/noSync does not depend on edge-sync-client/
    )
    await assert.rejects(
      planOf(
        ['edge-react-gui=paul/e2eStackSwitch', 'edge-currency-plugins=1.0.0'],
        {
          ...world.registry,
          'edge-currency-plugins/1.0.0': {
            name: 'edge-currency-plugins',
            version: '1.0.0',
            dist: { tarball: 'https://registry.npmjs.org/x.tgz' }
          }
        }
      ),
      /edge-react-gui@paul\/e2eStackSwitch does not depend on edge-currency-plugins/
    )
  })
})

describe('the peer check', () => {
  it("blocks a native outside the GUI lockfile's accountbased range, before any pack", async () => {
    await assert.rejects(
      planOf(['edge-react-gui=paul/e2eStackSwitch', 'zcash-native=master']),
      /zcash-native 0\.2\.0 is outside edge-currency-accountbased@4\.108\.0's peerDependencies range \^0\.1\.1; name a edge-currency-accountbased branch that widens it/
    )
  })

  it("blocks against a named consumer's own range, branch or version", async () => {
    await assert.rejects(
      planOf([
        'edge-react-gui=paul/e2eStackSwitch',
        'edge-currency-accountbased=master',
        'zcash-native=master'
      ]),
      /outside edge-currency-accountbased@master's peerDependencies range \^0\.1\.1/
    )
    await assert.rejects(
      planOf([
        'edge-react-gui=paul/e2eStackSwitch',
        'edge-currency-accountbased=4.110.0',
        'zcash-native=paul/nodePlugins'
      ]),
      /zcash-native 0\.1\.1 is outside edge-currency-accountbased@4\.110\.0's peerDependencies range \^0\.2\.0/
    )
  })

  it('passes with a consumer branch that widens the range, packing both, the native first', async () => {
    const { plan } = await planOf([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-currency-accountbased=paul/widen',
      'zcash-native=master'
    ])
    assert.deepEqual(
      plan.levels.map(level => level.map(m => m.module)),
      [['zcash-native'], ['edge-currency-accountbased']]
    )
  })
})

describe("the app's own", () => {
  it('drops a branch at a registry version gitHead and the same version, with their lines', async () => {
    const { plan } = await planOf([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-login-ui-rn=paul/same'
    ])
    assert.deepEqual(plan.modules, [])
    assert.deepEqual(plan.dropped, [
      "edge-login-ui-rn@paul/same is the app's own 3.0.0; nothing to pack"
    ])
    const same = await planOf([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-login-ui-rn=3.0.0'
    ])
    assert.deepEqual(same.plan.dropped, [
      "edge-login-ui-rn@3.0.0 is the app's own 3.0.0; nothing to pack"
    ])
    const other = await planOf([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-login-ui-rn=3.1.0',
      'edge-currency-accountbased=paul/noZcash'
    ])
    assert.deepEqual(other.plan.dropped, [])
  })

  it("packs a branch at the registry version's gitHead when the lockfile resolves a URL", async () => {
    // The lockfile resolves edge-core-js to a balls.edge.app tarball URL, and the
    // registry's 2.55.1 has core's master as its gitHead:
    const { plan } = await planOf([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-core-js=master'
    ])
    assert.deepEqual(plan.dropped, [])
    assert.equal(plan.modules[0].module, 'edge-core-js')
  })

  it('drops a branch whose planned URL is the lockfile URL, and what is pinned only into it', async () => {
    const plainUrl = `${BASE}/${tarballName(
      'edge-core-js',
      '2.56.0',
      world.commits.core,
      {}
    )}`
    const pinnedUrl = `${BASE}/${tarballName(
      'edge-core-js',
      '2.56.0',
      world.commits.core,
      { 'edge-sync-client': syncUrl() }
    )}`
    const lock = (url: string): object => ({
      lockfileVersion: 3,
      packages: {
        'node_modules/edge-core-js': { version: '2.56.0', resolved: url }
      }
    })
    world.pushGui('paul/plainPin', { 'package-lock.json': lock(plainUrl) })
    world.pushGui('paul/syncPin', { 'package-lock.json': lock(pinnedUrl) })
    const plain = await planOf([
      'edge-react-gui=paul/plainPin',
      'edge-core-js=master'
    ])
    assert.deepEqual(plain.plan.dropped, [
      `edge-core-js@master is the app's own ${plainUrl}; nothing to pack`
    ])
    const pinned = await planOf([
      'edge-react-gui=paul/syncPin',
      'edge-core-js=master',
      'edge-sync-client=paul/sync'
    ])
    assert.deepEqual(pinned.plan.dropped, [
      `edge-core-js@master is the app's own ${pinnedUrl}; nothing to pack`,
      'edge-sync-client@paul/sync is pinned only into dropped modules; nothing to pack'
    ])
    assert.deepEqual(pinned.plan.modules, [])
  })
})

describe('the pack cache and the packs', () => {
  it('reuses a record at the planned URL, and packs and records the rest, level by level', async () => {
    const { plan } = await planOf([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-core-js=master',
      'edge-sync-client=paul/sync'
    ])
    const [core, sync] = plan.modules
    const s3 = fakeSpaces()
    const packCache = { s3, key: KEY, bucket: 'fixture-bucket' }
    assert.equal(await readPackRecord(packCache, sync), undefined)
    const record: PackRecord = {
      url: sync.url,
      sha512: 'sha512-x',
      version: '0.2.9',
      commit: world.commits.sync,
      pins: {},
      uploaded: true,
      module: 'edge-sync-client',
      via: 'local',
      recordedAt: '2026-11-30T00:00:00.000Z'
    }
    await writePackRecord(packCache, sync, record)
    assert.equal(
      packCacheKey(sync),
      `packs/edge-sync-client/${world.commits.sync}.json`
    )
    assert.deepEqual(await readPackRecord(packCache, sync), record)
    // A record for another URL, or a broken one, is not a hit:
    s3.objects.set(
      `fixture-bucket/${packCacheKey(core)}`,
      Buffer.from(JSON.stringify({ ...record, url: 'https://elsewhere/x.tgz' }))
    )
    assert.equal(await readPackRecord(packCache, core), undefined)
    s3.objects.set(`fixture-bucket/${packCacheKey(core)}`, Buffer.from('{'))
    assert.equal(await readPackRecord(packCache, core), undefined)

    const exec = scriptedExec()
    const lines: string[] = []
    const devSpace = defaultConfig({ HOME: '/nowhere' }).devSpace
    const served = new Map<string, Buffer>()
    const dev = fakeSpaces()
    const ctx: PackRunContext = {
      cache: { ...world.cache(), exec: exec.exec },
      exec: exec.exec,
      env: { ...process.env },
      platform: 'linux',
      devSpace,
      devKey: async () => DEV_SPACE,
      s3For: () => dev,
      fetchFn: fakeRegistry(
        {},
        name =>
          dev.objects.get(`${DEV_SPACE.bucket}/${name}`) ?? served.get(name)
      ).fetchFn,
      say: line => lines.push(line),
      now: () => new Date('2026-12-01T10:00:00Z'),
      packCache,
      mason: masonClient({
        target: testTarget(),
        request: fakeMason().transport
      }),
      pause: async () => undefined,
      buildTimeoutMinutes: 90
    }
    const out = await runPacks(ctx, plan, new Map([[sync.module, record]]))
    assert.equal(out.get(sync.module), record)
    const coreRecord = out.get(core.module)
    assert.equal(coreRecord?.url, core.url)
    assert.equal(coreRecord?.via, 'local')
    assert.deepEqual(coreRecord?.pins, core.pins)
    assert.deepEqual(await readPackRecord(packCache, core), coreRecord)
    const packLines = lines.filter(line => line.startsWith('pack '))
    assert.deepEqual(packLines, [
      `pack edge-sync-client@${world.commits.sync.slice(0, 8)}: cache 0s`,
      `pack edge-core-js@${world.commits.core.slice(0, 8)}-p${pinsHash(
        core.pins
      )}: local 0s`
    ])
  })
})

describe('Mason pack runs', () => {
  interface MasonHarness {
    ctx: PackRunContext
    mason: FakeMason
    s3: ReturnType<typeof fakeSpaces>
    lines: string[]
    plan: Awaited<ReturnType<typeof planPacks>>
    posts: () => any[]
    run: (cached?: Map<string, PackRecord>) => Promise<Map<string, PackRecord>>
  }

  async function onMason(
    withs: string[],
    timeoutMinutes = 90
  ): Promise<MasonHarness> {
    const { plan } = await planOf(withs)
    const mason = fakeMason()
    mason.pollsToFinish = 2
    mason.packVersions = {
      [world.commits.coreMason]: '2.56.0',
      [world.commits.syncMason]: '0.2.9',
      [world.commits.zcashMason]: '0.2.0',
      [world.commits.zcashOldMason]: '0.1.1',
      [world.commits.accountbasedMason]: '4.109.1'
    }
    const s3 = fakeSpaces()
    const lines: string[] = []
    let clock = Date.parse('2026-12-01T10:00:00Z')
    const exec = scriptedExec()
    const ctx: PackRunContext = {
      cache: { ...world.cache(), exec: exec.exec },
      exec: exec.exec,
      env: { ...process.env },
      platform: 'linux',
      devSpace: defaultConfig({ HOME: '/nowhere' }).devSpace,
      // A pack on the builds server needs no DEV_SPACE:
      devKey: async () => {
        throw new Error('a pack on Mason read DEV_SPACE')
      },
      s3For: () => fakeSpaces(),
      fetchFn: fakeRegistry({}).fetchFn,
      say: line => lines.push(line),
      now: () => new Date(clock),
      packCache: { s3, key: KEY, bucket: 'fixture-bucket' },
      mason: masonClient({
        target: testTarget(),
        request: mason.transport
      }),
      pause: async () => {
        clock += 30000
      },
      buildTimeoutMinutes: timeoutMinutes
    }
    return {
      ctx,
      mason,
      s3,
      lines,
      plan,
      posts: () =>
        mason.requests
          .filter(item => item.method === 'POST')
          .map(item => item.body),
      run: async (cached = new Map()) => await runPacks(ctx, plan, cached)
    }
  }

  const byModule = (
    plan: Awaited<ReturnType<typeof planPacks>>,
    module: string
  ): any => plan.modules.find(m => m.module === module)

  it('packs on Mason only a commit whose Masonfile declares pack, pins and pinsIntegrity', async () => {
    assert.equal(hasPackWorkflow(PACK_MASONFILE), true)
    assert.equal(hasPackWorkflow(PACK_ONLY_MASONFILE), false)
    assert.equal(hasPackWorkflow(PINS_ONLY_MASONFILE), false)
    assert.equal(hasPackWorkflow(E2E_MASONFILE), false)
    assert.equal(hasPackWorkflow(undefined), false)
    const cache = world.cache()
    for (const [ref, path] of [
      ['paul/masonPack', 'mason'],
      ['paul/packOnly', 'local'],
      ['paul/pinsOnly', 'local'],
      ['master', 'local']
    ]) {
      const { plan } = await planOf([
        'edge-react-gui=paul/e2eStackSwitch',
        `edge-core-js=${ref}`
      ])
      const core = plan.modules[0]
      assert.equal(await packPathOf(cache, core), path, ref)
      // Remembered on the module:
      assert.equal(core.packPath, path)
    }
  })

  it("throws a failure to read a module's Masonfile other than its absence", async () => {
    const cache = world.cache()
    const { plan } = await planOf([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-core-js=paul/masonPack'
    ])
    const core = plan.modules[0]
    const inner = cache.exec
    cache.exec = async (file, args, options) =>
      args.some(arg => arg.endsWith(':Masonfile.ts'))
        ? { code: 128, stdout: '', stderr: 'fatal: unable to read tree' }
        : await inner(file, args, options)
    await assert.rejects(packPathOf(cache, core), /unable to read tree/)
    assert.equal(core.packPath, undefined)
  })

  it('requests each pack with its pins, deepest first, and records the upload output', async () => {
    const h = await onMason([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-core-js=paul/masonPack',
      'edge-sync-client=paul/masonPack'
    ])
    const core = byModule(h.plan, 'edge-core-js')
    const sync = byModule(h.plan, 'edge-sync-client')
    const out = await h.run()
    assert.deepEqual(h.posts(), [
      {
        project: 'edge-sync-client',
        branch: 'paul/masonPack',
        commit: world.commits.syncMason,
        params: { pack: true, pins: '{}', pinsIntegrity: '{}' }
      },
      {
        project: 'edge-core-js',
        branch: 'paul/masonPack',
        commit: world.commits.coreMason,
        params: {
          pack: true,
          pins: JSON.stringify({ 'edge-sync-client': sync.url }),
          // The sha512 edge-sync-client's pack recorded:
          pinsIntegrity: JSON.stringify({
            'edge-sync-client': out.get('edge-sync-client')?.sha512
          })
        }
      }
    ])
    // No request names a node:
    for (const body of h.posts()) {
      assert.deepEqual(Object.keys(body).sort(), [
        'branch',
        'commit',
        'params',
        'project'
      ])
      assert.deepEqual(Object.keys(body.params).sort(), [
        'pack',
        'pins',
        'pinsIntegrity'
      ])
    }
    const coreRecord = out.get('edge-core-js')
    assert.equal(coreRecord?.url, core.url)
    assert.equal(coreRecord?.via, 'mason')
    assert.equal(coreRecord?.run, 'run-2')
    assert.deepEqual(coreRecord?.pins, { 'edge-sync-client': sync.url })
    assert.match(String(coreRecord?.sha512), /^sha512-/)
    assert.deepEqual(await readPackRecord(h.ctx.packCache, core), coreRecord)
    assert.equal((await readPackRecord(h.ctx.packCache, sync))?.run, 'run-1')
    assert.deepEqual(
      h.lines.filter(line => line.startsWith('pack ')),
      [
        `pack edge-sync-client@${world.commits.syncMason.slice(
          0,
          8
        )}: mason run run-1 30s`,
        `pack edge-core-js@${world.commits.coreMason.slice(0, 8)}-p${pinsHash(
          core.pins
        )}: mason run run-2 30s`
      ]
    )
  })

  it("requests a commit on the project's default branch, and a cached commit not at all", async () => {
    const h = await onMason([
      'edge-react-gui=paul/e2eStackSwitch',
      `edge-core-js=${world.commits.coreMason}`
    ])
    await h.run()
    assert.equal(h.posts()[0].branch, 'master')
    assert.equal(h.posts()[0].commit, world.commits.coreMason)

    const again = await onMason([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-core-js=paul/masonPack',
      'edge-sync-client=paul/masonPack'
    ])
    const sync = byModule(again.plan, 'edge-sync-client')
    const cachedSync: PackRecord = {
      url: sync.url,
      sha512: 'sha512-x',
      version: '0.2.9',
      commit: world.commits.syncMason,
      pins: {},
      uploaded: true,
      module: 'edge-sync-client',
      via: 'mason',
      run: 'run-0',
      recordedAt: 'x'
    }
    await again.run(new Map([['edge-sync-client', cachedSync]]))
    assert.deepEqual(
      again.posts().map(body => body.project),
      ['edge-core-js']
    )
  })

  it('requests one level at once, waits for both, and only then the next', async () => {
    const h = await onMason([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-core-js=paul/masonPack',
      'edge-currency-accountbased=paul/masonPackWide',
      'zcash-native=paul/masonPack'
    ])
    assert.deepEqual(
      h.plan.levels.map(level => level.map(m => m.module)),
      [['edge-core-js', 'zcash-native'], ['edge-currency-accountbased']]
    )
    // Both level-0 runs stay running until both are requested:
    h.mason.hold = () =>
      h.mason.runs.filter(run => run.params.pack === true).length < 2
    const out = await h.run()
    // The level's two requests come in either order, but both before
    // either finishes, and the next level's only after both have:
    const { log } = h.mason
    assert.deepEqual(
      log
        .slice(0, 2)
        .map(line => line.split(' ')[2])
        .sort(),
      ['edge-core-js', 'zcash-native']
    )
    assert.deepEqual(log.slice(2, 4).sort(), [
      'finish run-1 succeeded',
      'finish run-2 succeeded'
    ])
    assert.deepEqual(log.slice(4), [
      'request run-3 edge-currency-accountbased',
      'finish run-3 succeeded'
    ])
    const zcash = byModule(h.plan, 'zcash-native')
    assert.equal(
      h.posts()[2].params.pins,
      JSON.stringify({ 'zcash-native': zcash.url })
    )
    assert.deepEqual([...out.keys()].sort(), [
      'edge-core-js',
      'edge-currency-accountbased',
      'zcash-native'
    ])
  })

  it("sends a registry version's integrity for a pin of it", async () => {
    const h = await onMason([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-currency-accountbased=paul/masonPackWide',
      'zcash-native=0.2.0'
    ])
    const zcash = byModule(h.plan, 'zcash-native')
    await h.run()
    assert.deepEqual(h.posts().length, 1)
    assert.equal(
      h.posts()[0].params.pins,
      JSON.stringify({ 'zcash-native': zcash.url })
    )
    assert.equal(
      h.posts()[0].params.pinsIntegrity,
      JSON.stringify({
        'zcash-native': registryIntegrity('zcash-native', '0.2.0')
      })
    )
  })

  it('requests no pack whose pin has no known sha512', async () => {
    const h = await onMason([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-currency-accountbased=paul/masonPackWide',
      'zcash-native=0.2.0'
    ])
    // A copy without it, so the shared registry fixture keeps its own:
    const zcash = byModule(h.plan, 'zcash-native')
    zcash.registry = {
      ...zcash.registry,
      dist: { tarball: zcash.registry.dist.tarball }
    }
    await assert.rejects(
      h.run(),
      /pins zcash-native to .*whose sha512 is not known/
    )
    assert.deepEqual(h.posts(), [])
  })

  it("records a failed pack's sibling, then ends the build before the next level", async () => {
    const h = await onMason([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-core-js=paul/masonPack',
      'edge-currency-accountbased=paul/masonPackWide',
      'zcash-native=paul/masonPack'
    ])
    h.mason.failRun = run =>
      run.project === 'zcash-native' ? 'xcodebuild exited 65' : undefined
    const runOf = (project: string): string =>
      String(h.mason.runs.find(run => run.project === project)?.id)
    await assert.rejects(h.run(), (error: Error) => {
      const id = runOf('zcash-native')
      assert.equal(error.name, 'HarnessFault')
      assert.equal(
        error.message,
        `pack failed (Mason run ${id}): xcodebuild exited 65 ${TEST_MASON_URL}/runs/${id}`
      )
      return true
    })
    const core = byModule(h.plan, 'edge-core-js')
    assert.equal(
      (await readPackRecord(h.ctx.packCache, core))?.run,
      runOf('edge-core-js')
    )
    assert.ok(
      !h.posts().some(body => body.project === 'edge-currency-accountbased')
    )
  })

  it('ends the build when the builds server refuses a pack request', async () => {
    const h = await onMason([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-core-js=paul/masonPack'
    ])
    h.mason.refuse = {
      status: 400,
      error: 'branch paul/masonPack is not allowed'
    }
    await assert.rejects(
      h.run(),
      /Mason refused the pack request \(400\): branch paul\/masonPack is not allowed/
    )
    assert.equal(h.s3.puts.length, 0)
  })

  it('ends a pack past the time limit as a harness error, leaving the run', async () => {
    const h = await onMason(
      ['edge-react-gui=paul/e2eStackSwitch', 'edge-core-js=paul/masonPack'],
      1
    )
    h.mason.hold = () => true
    await assert.rejects(
      h.run(),
      /pack did not finish in 1 minutes \(Mason run run-1\)/
    )
    assert.equal(h.mason.runs[0].status, 'running')
  })

  it('is a harness error when a run answers no upload output', async () => {
    const h = await onMason([
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-core-js=paul/masonPack'
    ])
    h.mason.packVersions = {}
    await assert.rejects(
      h.run(),
      /Mason run run-1's pack record \(the upload stage output\) is missing, expected a pack record/
    )
    assert.equal(h.s3.puts.length, 0)
  })

  it('joins the same pack in flight, with its stored defaults, and reads its record once it settles', async () => {
    const withs = [
      'edge-react-gui=paul/e2eStackSwitch',
      'edge-core-js=paul/masonPack'
    ]
    const h = await onMason(withs)
    const core = byModule(h.plan, 'edge-core-js')
    // Another pins value is another pack, never joined:
    h.mason.addRun({
      project: 'edge-core-js',
      branch: 'paul/masonPack',
      requested_commit: world.commits.coreMason,
      status: 'running',
      params: { pack: true, pins: '{"edge-sync-client":"https://x/y.tgz"}' }
    })
    const inFlight = h.mason.addRun({
      project: 'edge-core-js',
      branch: 'paul/masonPack',
      requested_commit: world.commits.coreMason,
      status: 'queued',
      // As Mason stores it, a declared param at its default filled in:
      params: { pack: true, pins: '{}', pinsIntegrity: '{}', test: false }
    })
    const out = await h.run()
    assert.deepEqual(h.posts(), [])
    assert.ok(h.lines.includes(`joining Mason run ${inFlight.id}`))
    assert.equal(out.get('edge-core-js')?.run, inFlight.id)
    assert.equal(
      (await readPackRecord(h.ctx.packCache, core))?.run,
      inFlight.id
    )

    // When the other caller has recorded it, its record is used as it is:
    const other = await onMason(withs)
    const theirs = other.mason.addRun({
      project: 'edge-core-js',
      branch: 'paul/masonPack',
      requested_commit: world.commits.coreMason,
      status: 'running',
      params: { pack: true, pins: '{}', pinsIntegrity: '{}' }
    })
    const recorded: PackRecord = {
      url: core.url,
      sha512: 'sha512-theirs',
      version: '2.56.0',
      commit: world.commits.coreMason,
      pins: {},
      uploaded: true,
      module: 'edge-core-js',
      via: 'mason',
      run: theirs.id,
      recordedAt: '2026-12-01T09:59:00.000Z'
    }
    const inner = other.mason.transport
    let written = false
    other.mason.transport = async request => {
      const answer = await inner(request)
      if (
        !written &&
        /^\/api\/v2\/runs\/run-1$/.test(request.url.pathname) &&
        JSON.parse(answer.body.toString('utf8')).status === 'succeeded'
      ) {
        written = true
        await writePackRecord(other.ctx.packCache, core, recorded)
      }
      return answer
    }
    other.ctx.mason = masonClient({
      target: testTarget(),
      request: other.mason.transport
    })
    const puts = (): number => other.s3.puts.length
    const theirOut = await other.run()
    assert.deepEqual(theirOut.get('edge-core-js'), recorded)
    assert.equal(puts(), 1)
    assert.deepEqual(other.posts(), [])
  })
})
