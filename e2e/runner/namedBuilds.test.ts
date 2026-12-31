import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import type { MasonBuild } from './compositions/build/mason'
import { Blocked } from './errors'
import { loadSpec } from './load'
import {
  buildFlags,
  chosenBuilds,
  installedOf,
  installOverProblem,
  type NamedBuild
} from './namedBuilds'
import { type LanePhone, runTest } from './run'
import { makeApk, makeIpa } from './test/fakeBuilds'
import { envelope, type FakeMason, fakeMason } from './test/fakeMason'
import { BUILD, fixtureCheckout, runDeps } from './test/fakeRun'

const IOS = 'phone-1@lab'
const ANDROID = 'phone-2@lab'
const APP = 'co.edgesecure.app'
const OLD = 'a'.repeat(40)
const NEW = 'b'.repeat(40)

/** A spec whose one scenario runs `scenario`, beside any `others`. */
const spec = (extra = '', scenario = 'async () => {}', others = ''): string => `
export default {
  id: 'accounts/login/wallets',
  fixtures: ['hello'],
  ${extra}
  surfaces: {
    'ios-app': { devices: [{ role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }] },
    'android-app': { devices: [{ role: 'phone', needs: { class: 'android-phone' }, simulator: 'never' }] }
  },
  scenarios: { hello: ${scenario}${others} }
}
`

const row = (
  id: number,
  platform: string,
  commit: string,
  extra: Partial<MasonBuild> = {}
): MasonBuild => ({
  id,
  platform,
  commit,
  variant: 'e2e',
  branch: `branch-${id}`,
  bundleId: APP,
  publishedAt: id,
  run: `run-${id}`,
  version: '4.0.0',
  buildNumber: String(id),
  ...extra
})

/** A run's bench whose Mason has an old and a new commit's build on both platforms. */
async function bench(text?: string): Promise<{
  fake: FakeMason
  deps: ReturnType<typeof runDeps>
  /** Runs the spec, on an iPhone unless it says otherwise: Android waits for a chooser. */
  run: (extra?: object) => Promise<{
    status: string
    reason?: string
    json: any
  }>
}> {
  const fake = fakeMason()
  await fake.target()
  fake.devices.addPhone({ id: IOS, platform: 'ios' })
  fake.devices.addPhone({ id: ANDROID, platform: 'android' })
  // An APK's version code is its build's id, and 41 and 42 are the run's own:
  fake.buildBytes = id =>
    id === 41 || id >= 100
      ? makeIpa({ appId: APP })
      : makeApk({ appId: APP, versionCode: id })
  const rows = [
    row(30, 'android', OLD),
    row(50, 'android', NEW),
    row(130, 'ios', OLD),
    row(150, 'ios', NEW)
  ]
  const { checkout, testFile, harness } = fixtureCheckout({ spec: text })
  const deps = runDeps(fake, {
    load: file => loadSpec(file, { checkout, harness }),
    findBuild: async (commit, platform) => {
      deps.events.push(`find ${commit.slice(0, 1)} ${platform}`)
      const found = rows.find(
        build => build.commit === commit && build.platform === platform
      )
      if (found == null)
        throw new Blocked(`no e2e build of ${commit} for ${platform}`)
      return found
    }
  })
  const run = async (extra: object = {}): Promise<any> => {
    const answer = await runTest(deps, {
      file: testFile,
      surface: 'ios-app',
      withs: [],
      excludeDevices: [],
      acceptGoldens: [],
      apps: {},
      runDir: mkdtempSync(join(tmpdir(), 'named-run-')),
      ...extra
    })
    const json = JSON.parse(
      readFileSync(join(answer.runDir, 'result.json'), 'utf8')
    )
    return { status: answer.status, reason: answer.reason, json }
  }
  return { fake, deps, run }
}

/** The apps uninstalled and installed on the phones, in order. */
const installs = (fake: FakeMason): string[] =>
  fake.devices.seen
    .filter(({ path }) => /\/apps(\/|$)/.test(path))
    .map(({ method, path }) =>
      `${method} ${path.replace(/^devices\/[^/]+\/apps\/?/, '')}`.trim()
    )

/** Refuses the nth install a phone is sent. */
function refuseInstall(fake: FakeMason, nth: number): void {
  const { answer } = fake
  let seen = 0
  fake.answer = async request =>
    request.method === 'POST' &&
    request.url.pathname.endsWith('/apps') &&
    ++seen === nth
      ? envelope({ status: 502, code: 'DEVICE_ERROR', message: 'no room' })
      : await answer(request)
}

const named = (
  name: string,
  commit: string,
  about: Partial<NamedBuild['about']> = {}
): NamedBuild => ({
  name,
  build: row(1, 'android', commit),
  file: '',
  about: { appId: APP, signer: 'mine', versionCode: 5, ...about }
})

describe('the choice of builds', () => {
  it('reads --build: a name, and a commit or run', () => {
    assert.deepEqual(buildFlags([]), {})
    assert.deepEqual(
      buildFlags(['app=ABC1234', `upgrade=${NEW}`, 'third=run']),
      { app: 'abc1234', upgrade: NEW, third: 'run' }
    )
    for (const bad of ['app', '=abc1234', 'app=', 'app=develop', 'app=abc123'])
      assert.throws(() => buildFlags([bad]), {
        name: 'Blocked',
        message: `--build takes <name>=<commit>, a commit's first 7 digits or more, or run for the run's own build, not ${bad}`
      })
    assert.throws(() => buildFlags(['app=run', 'app=abc1234']), {
      name: 'Blocked',
      message: '--build names app twice'
    })
  })

  it("puts --build over the spec's builds, and app is always there", () => {
    assert.deepEqual(chosenBuilds('a/b/c'), { app: 'run' })
    assert.deepEqual(chosenBuilds('a/b/c', {}, { app: OLD }), { app: OLD })
    assert.deepEqual(
      chosenBuilds('a/b/c', { upgrade: 'run' }, { app: OLD, upgrade: NEW }),
      { app: OLD, upgrade: NEW }
    )
    assert.throws(
      () => chosenBuilds('a/b/c', { upgrade: 'run' }, { toString: NEW }),
      {
        name: 'Blocked',
        message: 'a/b/c has no build toString; it has app, upgrade'
      }
    )
  })

  it('tells a scenario the name, commit, id, version and build number', () => {
    assert.deepEqual(installedOf({ name: 'app', build: row(7, 'ios', OLD) }), {
      name: 'app',
      commit: OLD,
      id: '7',
      version: '4.0.0',
      buildNumber: '7'
    })
  })
})

describe('whether a build installs over another', () => {
  const from = named('app', OLD)
  const start = `the android build upgrade (${'b'.repeat(
    10
  )}) cannot be installed over app (${'a'.repeat(10)})`

  it('takes the same app and signing, with the same version code or a higher one', () => {
    for (const versionCode of [5, 6])
      assert.equal(
        installOverProblem(
          from,
          named('upgrade', NEW, { versionCode }),
          'android'
        ),
        undefined
      )
  })

  it('says which is wrong: the app, the signing or the version code', () => {
    const over = (about: object): string | undefined =>
      installOverProblem(from, named('upgrade', NEW, about), 'android')
    assert.equal(
      over({ appId: 'app.edge.develop' }),
      `${start}: it is another app, app.edge.develop, not co.edgesecure.app`
    )
    assert.equal(
      over({ signer: 'other' }),
      `${start}: it is signed by another certificate, other, not mine`
    )
    assert.equal(
      over({ versionCode: 4 }),
      `${start}: its version code 4 is lower than 5, and Android refuses a downgrade`
    )
  })

  it("compares an iPhone build's team, and no version code", () => {
    assert.equal(
      installOverProblem(
        from,
        named('upgrade', NEW, { versionCode: 4 }),
        'ios'
      ),
      undefined
    )
    assert.match(
      installOverProblem(
        from,
        named('upgrade', NEW, { signer: 'T2' }),
        'ios'
      ) ?? '',
      /: it is signed by another team, T2, not mine$/
    )
  })
})

describe('a run on chosen builds', () => {
  const BUILDS = "builds: { app: 'run', upgrade: 'run' },"

  it("installs a commit's build on any spec, and makes no build of its own", async () => {
    const { fake, deps, run } = await bench(spec())
    const { status, reason, json } = await run({ builds: { app: OLD } })
    assert.equal(status, 'passed', reason)
    assert.deepEqual(deps.events.slice(0, 4), [
      'find a ios',
      'compose',
      'stack up',
      'restore hello'
    ])
    assert.ok(deps.events.includes('download 130'))
    assert.deepEqual(installs(fake), [
      'DELETE co.edgesecure.app',
      'DELETE app.edge.develop',
      'POST'
    ])
    assert.deepEqual(json.composition, { 'edge-react-gui': OLD })
    assert.deepEqual(json.build, {
      masonRunId: 'run-130',
      buildId: '130',
      branch: 'branch-130'
    })
    assert.deepEqual(json.runner.builds, {
      app: { commit: OLD, id: '130', version: '4.0.0', buildNumber: '130' }
    })
    // The goldens stay the checkout's branch's:
    assert.equal(json.goldens.stage, 'paul_e2eHarness')
  })

  it("keeps what the run's own build is made of beside it, not beside a commit's", async () => {
    const { deps, run } = await bench(spec(BUILDS))
    deps.build = async () => ({
      ...BUILD,
      composition: {
        ...BUILD.composition,
        modules: [
          {
            module: 'edge-core-js',
            ref: 'paul/core',
            identifier: 'paul_core',
            owner: 'paul',
            commit: 'd'.repeat(40)
          } as any
        ]
      }
    })
    const { status, reason, json } = await run({
      builds: { app: OLD },
      withs: ['edge-core-js=paul/core']
    })
    assert.equal(status, 'passed', reason)
    assert.deepEqual(json.composition, { 'edge-react-gui': OLD })
    assert.equal(json.runner.builds.app.composition, undefined)
    assert.deepEqual(json.runner.builds.upgrade.composition, {
      'edge-react-gui': 'c'.repeat(40),
      'edge-core-js': 'd'.repeat(40)
    })
  })

  it('checks every build against the first before a stack or a lease', async () => {
    const { fake, deps, run } = await bench(spec(BUILDS))
    const { status, reason, json } = await run({
      surface: 'android-app',
      builds: { app: NEW, upgrade: OLD }
    })
    assert.equal(status, 'blocked')
    assert.match(
      reason ?? '',
      /^the android build upgrade \(a{10}\) cannot be installed over app \(b{10}\): its version code 30 is lower than 50/
    )
    assert.equal(json.runner.setupFailed.phase, 'build')
    assert.deepEqual(Object.keys(json.runner.builds), ['app', 'upgrade'])
    assert.ok(!deps.events.includes('stack up'))
    assert.ok(
      !fake.devices.seen.some(
        ({ method, path }) => method === 'POST' && path === 'leases'
      )
    )
  })

  it('takes an iPhone build that is older, and stops one of another team', async () => {
    const { fake, run } = await bench(spec(BUILDS))
    const args = { builds: { app: NEW, upgrade: OLD } }
    const { status, reason } = await run(args)
    assert.equal(status, 'passed', reason)
    fake.buildBytes = id => makeIpa({ appId: APP, team: `T${id}` })
    // Another bench, since a downloaded build is kept:
    const other = await bench(spec(BUILDS))
    other.fake.buildBytes = fake.buildBytes
    const stopped = await other.run(args)
    assert.equal(stopped.status, 'blocked')
    assert.match(
      stopped.reason ?? '',
      /signed by another team, T130, not T150$/
    )
  })

  it('stops at a commit with no build before it builds anything', async () => {
    const { deps, run } = await bench(spec(BUILDS))
    const { status, reason } = await run({ builds: { app: 'f'.repeat(40) } })
    assert.equal(status, 'blocked')
    assert.equal(reason, `no e2e build of ${'f'.repeat(40)} for ios`)
    assert.deepEqual(deps.events, ['find f ios'])
  })

  it('refuses a name the spec does not have, a module nothing is built with, and accepting goldens', async () => {
    const { deps, run } = await bench(spec())
    const unknown = await run({ builds: { upgrade: OLD } })
    assert.equal(
      unknown.reason,
      'accounts/login/wallets has no build upgrade; it has app'
    )
    const goldens = await run({
      builds: { app: OLD },
      acceptGoldens: ['wallets']
    })
    assert.match(
      goldens.reason ?? '',
      /--accept-goldens is refused with another commit's build/
    )
    assert.deepEqual(deps.events, [])
    // A spec's own commit is another commit's build too:
    const pinned = await bench(spec(`builds: { app: '${OLD}' },`))
    const byDefault = await pinned.run({ acceptGoldens: ['wallets'] })
    assert.equal(byDefault.reason, goldens.reason)
    assert.deepEqual(pinned.deps.events, [])
    deps.compose = async () => ({
      ...BUILD.composition,
      modules: [{ module: 'edge-core-js' } as any]
    })
    const module = await run({ builds: { app: OLD } })
    assert.equal(
      module.reason,
      "--with edge-core-js changes only the run's own build, and this run installs none"
    )
    for (const { status } of [unknown, goldens, module])
      assert.equal(status, 'blocked')
  })
})

describe('installing a build over another', () => {
  const BUILDS = "builds: { app: 'run', upgrade: 'run', third: 'run' },"
  const CHOSEN = { app: OLD, upgrade: NEW, third: OLD }

  it('puts it on without an uninstall, and the device the scenario holds drives it', async () => {
    const { fake, deps, run } = await bench(
      spec(
        BUILDS,
        `async ctx => {
          const device = ctx.device('phone')
          const before = ctx.build()
          const upgrade = await ctx.installOver('upgrade')
          await device.tapOn({ text: 'after' })
          if (before.name !== 'app' || ctx.build().id !== upgrade.id) return 'failed'
          if (upgrade.commit !== '${NEW}' || upgrade.buildNumber !== '150') return 'failed'
        }`
      )
    )
    const { status, reason } = await run({ builds: CHOSEN })
    assert.equal(status, 'passed', reason)
    const sent = fake.devices.seen
      .filter(row => row.method !== 'GET' && !row.path.includes('/blobs/'))
      .map(row => `${row.method} ${row.path.replace(`devices/${IOS}/`, '')}`)
    // From the scenario's own attach:
    assert.deepEqual(
      sent.slice(sent.lastIndexOf('POST commands/launchApp') + 1),
      [
        'POST attach',
        'POST detach',
        'POST apps',
        'POST attach',
        'POST commands/tapOn',
        'DELETE leases/lease-1@lab'
      ]
    )
    const lines = deps.lines.filter(line => line.includes(' over '))
    assert.deepEqual(lines, [
      `${IOS}: installing upgrade (${'b'.repeat(10)}) over app (${'a'.repeat(
        10
      )})`
    ])
  })

  it('checks each build against the one the phone has by then', async () => {
    const { run } = await bench(
      spec(
        BUILDS,
        "async ctx => { await ctx.installOver('upgrade'); await ctx.installOver('third') }"
      )
    )
    const { status, reason } = await run({
      surface: 'android-app',
      builds: CHOSEN
    })
    // The harness makes it blocked by its name; the fixture's does not:
    assert.notEqual(status, 'passed')
    assert.match(
      reason ?? '',
      /third \(a{10}\) cannot be installed over upgrade \(b{10}\): its version code 30 is lower than 50/
    )
  })

  it('is refused for a build the run does not have', async () => {
    const { run } = await bench(
      spec('', "async ctx => { await ctx.installOver('app') }")
    )
    const { reason } = await run()
    assert.equal(reason, 'this run has no build app to install over another')
  })

  it('names both builds when the phone refuses it', async () => {
    const { fake, run } = await bench(
      spec(BUILDS, "async ctx => { await ctx.installOver('upgrade') }")
    )
    refuseInstall(fake, 2)
    const { status, reason } = await run({ builds: CHOSEN })
    assert.notEqual(status, 'passed')
    assert.match(
      reason ?? '',
      /^installing upgrade \(b{10}\) over app \(a{10}\) on phone-1@lab failed: .*no room/
    )
  })

  describe("on a lane's phone", () => {
    const OVER = "async ctx => { await ctx.installOver('upgrade') }"
    /** Runs `hello`, which installs over, then `next`, on one phone. */
    const twice = async (
      builds: Record<string, string>,
      before: (fake: FakeMason) => void = () => {}
    ): Promise<{ apps: string[]; phone: LanePhone }> => {
      const { fake, deps, run } = await bench(
        spec(BUILDS, OVER, ', next: async () => {}')
      )
      before(fake)
      const client = deps.devices(mkdtempSync(join(tmpdir(), 'named-lane-')))
      deps.devices = () => client
      const phone: LanePhone = { label: 'edge-e2e lane' }
      const args = { builds, phone, stack: 'p07' }
      await run({ ...args, scenario: 'hello' })
      const until = installs(fake).length
      const { status, reason } = await run({ ...args, scenario: 'next' })
      assert.equal(status, 'passed', reason)
      await client.close()
      return { apps: installs(fake).slice(until), phone }
    }
    const FRESH = [
      'DELETE co.edgesecure.app',
      'DELETE app.edge.develop',
      'POST'
    ]

    it("installs the next scenario's own build after another one", async () => {
      const { apps, phone } = await twice(CHOSEN)
      assert.deepEqual(apps, FRESH)
      assert.equal(phone.build, 130)
    })

    it('installs nothing after the same build', async () => {
      const { apps, phone } = await twice({
        app: OLD,
        upgrade: OLD,
        third: OLD
      })
      assert.deepEqual(apps, [])
      assert.equal(phone.build, 130)
    })

    it('installs again after an install that failed, whatever the phone took', async () => {
      const same = { app: OLD, upgrade: OLD, third: OLD }
      const { apps } = await twice(same, fake => {
        refuseInstall(fake, 2)
      })
      assert.deepEqual(apps, FRESH)
    })

    it("installs again after a scenario's own first install failed", async () => {
      const { fake, deps, run } = await bench(spec(BUILDS))
      const client = deps.devices(mkdtempSync(join(tmpdir(), 'named-lane-')))
      deps.devices = () => client
      const phone: LanePhone = { label: 'edge-e2e lane' }
      const old = { builds: { app: OLD, upgrade: OLD, third: OLD } }
      const args = { phone, stack: 'p07' }
      await run({ ...args, ...old })
      assert.equal(phone.build, 130)
      refuseInstall(fake, 1)
      const newer = { app: NEW, upgrade: NEW, third: NEW }
      await run({ ...args, builds: newer })
      assert.equal(phone.build, undefined)
      const until = installs(fake).length
      const { status, reason } = await run({ ...args, ...old })
      await client.close()
      assert.equal(status, 'passed', reason)
      assert.deepEqual(installs(fake).slice(until), FRESH)
    })
  })
})
