import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import type { MasonBuild } from './compositions/build/mason'
import { Containment } from './contain'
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
import { type FakeSignals, fakeSignals } from './test/fakeSignals'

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
    findBuild: async (commit, platform, app) => {
      deps.events.push(`find ${commit.slice(0, 1)} ${platform} ${app}`)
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

/** Runs `then` before the scenario's own detach, the first after its attach, is answered. */
function onDetach(fake: FakeMason, then: () => Promise<void> | void): void {
  const { answer } = fake
  let isInScenario = false
  fake.answer = async request => {
    const path = request.url.pathname
    // The scenario taps first, to mark where its own calls start:
    if (path.endsWith('/tapOn')) isInScenario = true
    if (isInScenario && path.endsWith('/detach')) {
      isInScenario = false
      await then()
    }
    return await answer(request)
  }
}

/** Runs `then` before the scenario's own install, the second, is answered. */
function onInstallOver(fake: FakeMason, then: () => Promise<void>): void {
  const { answer } = fake
  let seen = 0
  fake.answer = async request => {
    if (
      request.method === 'POST' &&
      request.url.pathname.endsWith('/apps') &&
      ++seen === 2
    )
      await then()
    return await answer(request)
  }
}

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
    // Names every object has are names like any other here:
    for (const name of ['constructor', '__proto__']) {
      const given = buildFlags([`${name}=abc1234`])
      assert.deepEqual(Object.entries(given), [[name, 'abc1234']])
      assert.throws(() => chosenBuilds('a/b/c', {}, given), {
        name: 'Blocked',
        message: `a/b/c has no build ${name}; it has app`
      })
    }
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
      `${start}: its version code 4 is lower than 5, and Android refuses a downgrade. A version code is of the day its build was made, not of the commit's age: make the old commit's build first, or give the newer code a commit with no build yet`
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
      'find a ios app.edge.develop',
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

  it('looks for the production app with --production', async () => {
    const { deps, run } = await bench(spec())
    const { status, reason } = await run({
      builds: { app: OLD },
      production: true
    })
    assert.equal(status, 'passed', reason)
    assert.equal(deps.events[0], 'find a ios co.edgesecure.app')
  })

  it("records '-' for a build Mason recorded no run of", async () => {
    const { deps, run } = await bench(spec())
    deps.findBuild = async () => row(130, 'ios', OLD, { run: undefined })
    const { status, reason, json } = await run({ builds: { app: OLD } })
    assert.equal(status, 'passed', reason)
    assert.equal(json.build.masonRunId, '-')
  })

  it('downloads each build once, and looks for no file twice', async () => {
    const { deps, run } = await bench(spec(BUILDS))
    const { status, reason } = await run({
      builds: { app: OLD, upgrade: NEW }
    })
    assert.equal(status, 'passed', reason)
    assert.deepEqual(
      deps.events.filter(event => event.startsWith('download')),
      ['download 130', 'download 150']
    )
    assert.ok(!deps.lines.some(line => line.includes('reusing')))
  })

  it("takes a server's --with when every build is a commit's", async () => {
    const { deps, run } = await bench(spec())
    const withs = ['edge-info-server=paul/info']
    const { stackUp } = deps
    const given: unknown[] = []
    deps.compose = async named => {
      given.push(named)
      return BUILD.composition
    }
    deps.stackUp = async (checkout, named, ...rest) => {
      given.push(named)
      return await stackUp(checkout, named, ...rest)
    }
    const { status, reason } = await run({ builds: { app: OLD }, withs })
    assert.equal(status, 'passed', reason)
    assert.deepEqual(given, [withs, withs])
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

  it('stops at a commit with no build before it builds anything, the CLI too', async () => {
    const { deps, run } = await bench(spec(`${BUILDS} cli: true,`))
    const { status, reason } = await run({ builds: { app: 'f'.repeat(40) } })
    assert.equal(status, 'blocked')
    assert.equal(reason, `no e2e build of ${'f'.repeat(40)} for ios`)
    assert.deepEqual(deps.events, ['find f ios app.edge.develop'])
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
    // Before the look-up, the CLI and the composition; the GUI is one too:
    const withCli = await bench(spec('cli: true,'))
    for (const module of ['edge-core-js', 'edge-react-gui']) {
      const { status, reason } = await withCli.run({
        builds: { app: OLD },
        withs: [`${module}=paul/other`, 'edge-info-server=paul/info']
      })
      assert.equal(status, 'blocked')
      assert.equal(
        reason,
        `--with ${module} changes only the run's own build, and this run installs none`
      )
    }
    assert.deepEqual(withCli.deps.events, [])
    for (const { status } of [unknown, goldens]) assert.equal(status, 'blocked')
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

  it('attaches again on the new file, with captures still off for a spec that shows keys', async () => {
    for (const showsKeys of [true, false]) {
      const { fake, run } = await bench(
        spec(
          `${BUILDS} showsKeys: ${String(showsKeys)},`,
          `async ctx => {
            await ctx.installOver('upgrade')
            await ctx.device('phone').tapOn({ text: 'after' })
          }`
        )
      )
      let attached: any
      fake.devices.fail = ({ path }) => {
        if (path.endsWith('/tapOn')) attached = fake.devices.phones[0].attached
        return undefined
      }
      const { status, reason } = await run({ builds: CHOSEN })
      assert.equal(status, 'passed', reason)
      // The library names the file by the blob it uploaded:
      assert.match(attached.appFile, /\/edge-150\.ipa$/)
      assert.equal(attached.artifacts, showsKeys ? 'none' : undefined)
      assert.equal(attached.discardReports, showsKeys ? true : undefined)
    }
  })

  const TAP_AND_OVER = `async ctx => {
    await ctx.device('phone').tapOn({ text: 'before' })
    await ctx.installOver('upgrade')
  }`

  it('goes on when the session has ended already, or the answer of its detach was lost', async () => {
    for (const how of ['ended', 'lost']) {
      const { fake, run } = await bench(spec(BUILDS, TAP_AND_OVER))
      let detaches = 0
      onDetach(fake, () => {
        if (how === 'ended') fake.devices.phones[0].attached = undefined
        else
          fake.devices.lose = ({ path }) =>
            path.endsWith('/detach') && ++detaches === 1
      })
      const { status, reason } = await run({ builds: CHOSEN })
      assert.equal(status, 'passed', `${how}: ${String(reason)}`)
      assert.equal(installs(fake).filter(call => call === 'POST').length, 2)
      // The one whose answer was lost was sent again:
      if (how === 'lost') assert.ok(detaches >= 2)
    }
  })

  it('stops at any other failure of the detach, and installs nothing', async () => {
    const { fake, run } = await bench(spec(BUILDS, TAP_AND_OVER))
    onDetach(fake, () => {
      fake.devices.fail = ({ path }) =>
        path.endsWith('/detach')
          ? { status: 502, code: 'DEVICE_ERROR', message: 'stuck' }
          : undefined
    })
    const { status, reason } = await run({ builds: CHOSEN })
    assert.notEqual(status, 'passed')
    assert.match(reason ?? '', /stuck/)
    assert.equal(installs(fake).filter(call => call === 'POST').length, 1)
  })

  it('keeps a refused key a block, in its own words', async () => {
    const { fake, run } = await bench(
      spec(
        BUILDS,
        `async ctx => {
          await ctx.device('phone').tapOn({ text: 'before' })
          await ctx.installOver('upgrade').catch(error => {
            globalThis.edgeNamedRefusal = error
            throw error
          })
        }`
      )
    )
    onDetach(fake, () => {
      const { permissions } = fake.devices
      const { answer } = fake
      fake.answer = async request => {
        const isInstall =
          request.method === 'POST' && request.url.pathname.endsWith('/apps')
        fake.devices.permissions = isInstall
          ? ['testDevices.read']
          : permissions
        return await answer(request)
      }
    })
    const { status } = await run({ builds: CHOSEN })
    assert.equal(status, 'blocked')
    // The harness goes by what the scenario is thrown:
    const { edgeNamedRefusal: refusal } = globalThis as any
    assert.ok(refusal instanceof Blocked)
    assert.match(refusal.message, /testDevices\.lease/)
    assert.doesNotMatch(refusal.message, /installing upgrade/)
  })

  it('installs nothing once a signal came, outside a lane', async () => {
    const { fake, deps, run } = await bench(
      spec(
        BUILDS,
        `async ctx => {
          await ctx.device('phone').tapOn({ text: 'before' })
          await ctx.installOver('upgrade').catch(error => {
            globalThis.edgeNamedLate = error.message
          })
        }`
      )
    )
    const shared = globalThis as any
    shared.edgeNamedLate = undefined
    const signals = fakeSignals()
    deps.signals = signals
    let from = -1
    onDetach(fake, () => {
      from = fake.devices.seen.length
      signals.send('SIGTERM')
    })
    await run({ builds: CHOSEN })
    assert.equal(await signals.exited, 143)
    for (let i = 0; i < 200 && shared.edgeNamedLate == null; ++i)
      await new Promise(resolve => setTimeout(resolve, 10))
    assert.match(shared.edgeNamedLate, /SIGTERM/)
    assert.ok(from > 0)
    // Neither the install nor the upload that comes before it:
    assert.deepEqual(
      fake.devices.seen
        .slice(from)
        .map(({ method, path }) => `${method} ${path}`)
        .filter(call => /\/apps$|\/blobs\//.test(call)),
      []
    )
  })

  describe('that a run ended during', () => {
    /**
     * What came first, the end of the install or the release of its phone, and
     * the run's outcome, when `end` comes as the install is sent. The install
     * then takes 300 ms or, with a limit, until the release.
     */
    const orderOf = async (
      end: (signals: FakeSignals) => void,
      waitMs?: number
    ): Promise<{ order: string[]; status: string; reason?: string }> => {
      const { fake, deps, run } = await bench(
        spec(
          BUILDS,
          "async ctx => { await ctx.installOver('upgrade').catch(() => {}) }"
        )
      )
      const proc = new EventEmitter()
      ;(globalThis as any).edgeNamedProcess = proc
      deps.containment = new Containment({ proc: proc as any, say: deps.say })
      const signals = fakeSignals()
      deps.signals = signals
      deps.abandonedWaitMs = waitMs
      const order: string[] = []
      let install: Promise<void> | undefined
      let release = (): void => {}
      let heard = 0
      const released = new Promise<void>(resolve => {
        release = resolve
      })
      const { answer } = fake
      fake.answer = async request => {
        if (
          request.method === 'DELETE' &&
          /\/leases\/[^/]+$/.test(request.url.pathname)
        ) {
          order.push('released')
          heard = proc.listenerCount('unhandledRejection')
          release()
        }
        return await answer(request)
      }
      onInstallOver(fake, async () => {
        end(signals)
        // One that outlasts the limit ends only after the release:
        install =
          waitMs == null
            ? new Promise(resolve => setTimeout(resolve, 300))
            : released
        await install
        order.push('installed')
      })
      const { status, reason } = await run({ builds: CHOSEN })
      // What was ended may still fail during the cleanup, which must not end
      // the process:
      assert.equal(heard, 1)
      assert.equal(proc.listenerCount('unhandledRejection'), 0)
      await install
      await new Promise(resolve => setImmediate(resolve))
      return { order, status, reason }
    }
    const ENDS: Record<string, (signals: FakeSignals) => void> = {
      'a signal': signals => {
        signals.send('SIGTERM')
      },
      'a stray error': () => {
        ;(globalThis as any).edgeNamedProcess.emit(
          'unhandledRejection',
          new Error('stray')
        )
      }
    }

    for (const [name, end] of Object.entries(ENDS))
      it(`is over before its phone is let go, after ${name}`, async () => {
        const { order } = await orderOf(end)
        assert.deepEqual(order, ['installed', 'released'])
      })

    for (const [name, end] of Object.entries(ENDS))
      it(`is named with its phone when it outlasts the limit, after ${name}`, async () => {
        const { order, status, reason } = await orderOf(end, 20)
        assert.deepEqual(order, ['released', 'installed'])
        assert.equal(status, 'harness-error')
        assert.match(
          reason ?? '',
          new RegExp(
            `(stray|SIGTERM).*; an install still runs .* land on ${IOS}$`
          )
        )
      })
  })

  it("installs on the phone of the role it names, and keeps each role's build", async () => {
    const phoneOf = (role: string): string =>
      `{ role: '${role}', needs: { class: 'ios-phone' }, simulator: 'never' }`
    const { fake, run } = await bench(`
export default {
  id: 'accounts/login/wallets',
  ${BUILDS}
  surfaces: {
    'ios-app': { devices: [${phoneOf('sender')}, ${phoneOf('receiver')}] }
  },
  scenarios: {
    hello: async ctx => {
      await ctx.installOver('upgrade', 'receiver')
      const names = ['sender', 'receiver'].map(role => ctx.build(role).name)
      if (names.join() !== 'app,upgrade') throw new Error(names.join())
    }
  }
}
`)
    fake.devices.addPhone({ id: 'phone-3@lab', platform: 'ios' })
    const { status, reason, json } = await run({ builds: CHOSEN })
    assert.equal(status, 'passed', reason)
    const { sender, receiver } = json.runner.devices
    assert.deepEqual(
      fake.devices.seen
        .filter(
          ({ method, path }) => method === 'POST' && path.endsWith('/apps')
        )
        .map(({ path }) => path.split('/')[1]),
      [sender.id, receiver.id, receiver.id]
    )
    assert.notEqual(sender.id, receiver.id)
  })

  describe('in a scenario a stray error has ended', () => {
    const OVER_ANYWAY = `
      await ctx.installOver('upgrade').catch(error => {
        globalThis.edgeNamedLate = error.message
      })`
    const STRAY =
      "globalThis.edgeNamedProcess.emit('unhandledRejection', new Error('stray'))"
    const ENDED = 'the scenario that asked for another build has ended'
    /** Runs `scenario`, whose stray errors go to a stand-in for the process. */
    const strayed = async (
      scenario: string,
      phone?: LanePhone,
      before: (fake: FakeMason) => void = () => {}
    ): Promise<{
      installs: string[]
      /** The attaches sent after the last install. */
      attaches: number
      reason?: string
      late?: string
    }> => {
      const { fake, deps, run } = await bench(spec(BUILDS, scenario))
      const proc = new EventEmitter()
      const shared = globalThis as any
      shared.edgeNamedProcess = proc
      shared.edgeNamedLate = undefined
      deps.containment = new Containment({ proc: proc as any, say: deps.say })
      before(fake)
      const client = deps.devices(mkdtempSync(join(tmpdir(), 'named-stray-')))
      if (phone != null) deps.devices = () => client
      const { reason } = await run({
        builds: CHOSEN,
        ...(phone == null ? {} : { phone, stack: 'p07' })
      })
      // Outside a lane, the run does not wait for the scenario's own code:
      for (let i = 0; i < 100 && shared.edgeNamedLate == null; ++i)
        await new Promise(resolve => setTimeout(resolve, 10))
      await client.close()
      const calls = fake.devices.seen.map(({ path }) => path.split('/').pop())
      return {
        installs: installs(fake),
        attaches: calls
          .slice(calls.lastIndexOf('apps'))
          .filter(call => call === 'attach').length,
        reason,
        late: shared.edgeNamedLate
      }
    }
    const strayNow = async (): Promise<void> => {
      ;(globalThis as any).edgeNamedProcess.emit(
        'unhandledRejection',
        new Error('stray')
      )
      await new Promise(resolve => setImmediate(resolve))
    }
    const FIRST = [
      'DELETE co.edgesecure.app',
      'DELETE app.edge.develop',
      'POST'
    ]

    for (const where of ['in a lane', 'outside a lane'])
      it(`installs nothing ${where}, whether it ended before the detach or during it`, async () => {
        const phoneOf = (): LanePhone | undefined =>
          where === 'in a lane' ? { label: 'edge-e2e lane' } : undefined
        const before = phoneOf()
        const early = await strayed(
          `async ctx => {
            setImmediate(() => ${STRAY})
            await new Promise(resolve => setTimeout(resolve, 60))
            ${OVER_ANYWAY}
          }`,
          before
        )
        const during = phoneOf()
        const late = await strayed(
          `async ctx => {
            await ctx.device('phone').tapOn({ text: 'before' })
            ${OVER_ANYWAY}
          }`,
          during,
          fake => {
            onDetach(fake, strayNow)
          }
        )
        for (const answer of [early, late]) {
          assert.match(answer.reason ?? '', /stray/)
          assert.equal(answer.late, ENDED)
          assert.deepEqual(answer.installs, FIRST)
        }
        // A lane's phone still has the build it had:
        for (const phone of [before, during])
          if (phone != null) assert.equal(phone.build, 130)
      })

    for (const where of ['in a lane', 'outside a lane'])
      it(`attaches nothing ${where} when it ended during the install`, async () => {
        const phone: LanePhone | undefined =
          where === 'in a lane' ? { label: 'edge-e2e lane' } : undefined
        const answer = await strayed(
          `async ctx => { ${OVER_ANYWAY} }`,
          phone,
          fake => {
            onInstallOver(fake, strayNow)
          }
        )
        assert.match(answer.reason ?? '', /stray/)
        assert.equal(answer.late, ENDED)
        assert.deepEqual(answer.installs, [...FIRST, 'POST'])
        assert.equal(answer.attaches, 0)
        // It did install, and a lane's phone is known to have it:
        if (phone != null) assert.equal(phone.build, 150)
      })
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
    ): Promise<{
      /** How `hello` ended, and the apps it uninstalled and installed. */
      hello: { status: string; apps: string[]; build?: number }
      apps: string[]
      phone: LanePhone
    }> => {
      const { fake, deps, run } = await bench(
        spec(BUILDS, OVER, ', next: async () => {}')
      )
      before(fake)
      const client = deps.devices(mkdtempSync(join(tmpdir(), 'named-lane-')))
      deps.devices = () => client
      const phone: LanePhone = { label: 'edge-e2e lane' }
      const args = { builds, phone, stack: 'p07' }
      const first = await run({ ...args, scenario: 'hello' })
      const hello = {
        status: first.status,
        apps: installs(fake),
        build: phone.build
      }
      fake.devices.lose = undefined
      const { status, reason } = await run({ ...args, scenario: 'next' })
      assert.equal(status, 'passed', reason)
      await client.close()
      return { hello, apps: installs(fake).slice(hello.apps.length), phone }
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

    it("clears the app with the scenario's own build, not the one left on the phone", async () => {
      const files: string[] = []
      const { phone } = await twice(CHOSEN, fake => {
        fake.devices.fail = ({ path }) => {
          if (path.endsWith('/clearState'))
            files.push(
              String(fake.devices.phones[0].attached?.appFile).replace(
                /^.*\//,
                ''
              )
            )
          return undefined
        }
      })
      // On an iPhone, clearState installs its session's file again:
      assert.deepEqual(files, ['edge-130.ipa', 'edge-130.ipa'])
      assert.equal(phone.build, 130)
    })

    it('installs nothing after the same build', async () => {
      const { hello, apps, phone } = await twice({
        app: OLD,
        upgrade: OLD,
        third: OLD
      })
      // It did install over the first one:
      assert.equal(hello.status, 'passed')
      assert.deepEqual(hello.apps, [...FRESH, 'POST'])
      assert.deepEqual(apps, [])
      assert.equal(phone.build, 130)
    })

    it('installs again after an install that failed, or ran and lost its answer', async () => {
      const same = { app: OLD, upgrade: OLD, third: OLD }
      const failed = await twice(same, fake => {
        refuseInstall(fake, 2)
      })
      // The library asks for a lost answer again, so each of those is lost too:
      let seen = 0
      const lost = await twice(same, fake => {
        fake.devices.lose = ({ method, path }) =>
          method === 'POST' && path.endsWith('/apps') && ++seen >= 2
      })
      for (const { hello, apps, phone } of [failed, lost]) {
        assert.notEqual(hello.status, 'passed')
        assert.equal(hello.build, undefined)
        assert.deepEqual(apps, FRESH)
        assert.equal(phone.build, 130)
      }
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
