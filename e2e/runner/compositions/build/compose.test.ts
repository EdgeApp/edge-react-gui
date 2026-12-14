import assert from 'node:assert/strict'
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { before, describe, it } from 'node:test'

import { defaultConfig } from '../../config'
import { Blocked, HarnessFault } from '../../errors'
import { forgetAll } from '../../redact'
import { fakeClock } from '../../test/fakeClock'
import { type FakeMason, fakeMason, testTarget } from '../../test/fakeMason'
import {
  DEV_SPACE,
  DEVELOP_MASONFILE,
  E2E_MASONFILE,
  fakeRegistry,
  fakeSpaces,
  FIXTURE_GIT_ENV,
  type ModuleWorld,
  moduleWorld,
  notInMason,
  scriptedExec,
  TESTING_SPACE
} from '../../test/fakes'
import type { CacheContext } from '../cache'
import { parseWiths, resolveComposition } from '../compositions'
import { LOCK_FILE, type LockHolder, readHolder } from '../dirLock'
import { buildComposition, type BuildContext, ownRefClaimKey } from './compose'
import { masonClient, type MasonHttpRequest } from './mason'
import { packCacheKey, planPacks } from './packs'

const config = defaultConfig({ HOME: '/nowhere' })

let shared: ModuleWorld
before(() => {
  shared = moduleWorld()
})
const world = {
  get commits() {
    return shared.commits
  },
  get registry() {
    return shared.registry
  },
  pushGui: (branch: string, files: Record<string, string>) =>
    shared.pushGui(branch, files)
}

interface Harness {
  world: ModuleWorld
  ctx: BuildContext
  mason: FakeMason
  exec: ReturnType<typeof scriptedExec>
  testing: ReturnType<typeof fakeSpaces>
  dev: ReturnType<typeof fakeSpaces>
  lines: string[]
  build: (
    withs: string[],
    options?: { production?: boolean }
  ) => Promise<Awaited<ReturnType<typeof buildComposition>>>
  posts: () => any[]
  pushes: () => string[]
}

function harness(
  options: {
    platform?: NodeJS.Platform
    devKey?: boolean
    fresh?: boolean
    /** Another harness's world, to see the branches it pushed. */
    world?: ReturnType<typeof moduleWorld>
    /** Another run on the same machine: its world, module cache, Mason and Spaces. */
    machine?: Harness
  } = {}
): Harness {
  forgetAll()
  const other = options.machine
  // A fresh world has no build branches pushed by earlier tests:
  const world =
    other?.world ??
    options.world ??
    (options.fresh === true ? moduleWorld() : shared)
  const exec = scriptedExec()
  const mason = other?.mason ?? fakeMason()
  const testing = other?.testing ?? fakeSpaces()
  const dev = other?.dev ?? fakeSpaces()
  const lines: string[] = []
  const cache: CacheContext = {
    ...world.cache(other?.ctx.cache.dir),
    exec: exec.exec
  }
  let clock = Date.parse('2026-12-01T10:00:00Z')
  const fetchFn = fakeRegistry(world.registry, name =>
    dev.objects.get(`${DEV_SPACE.bucket}/${name}`)
  ).fetchFn
  const ctx: BuildContext = {
    cache,
    exec: exec.exec,
    env: { ...FIXTURE_GIT_ENV, ANDROID_HOME: '/android' },
    platform: options.platform ?? 'darwin',
    devSpace: config.devSpace,
    devKey: async () => {
      if (options.devKey === false) throw notInMason('devSpace', 'DEV_SPACE')
      return DEV_SPACE
    },
    s3For: space => (space === DEV_SPACE ? dev : testing),
    fetchFn,
    say: line => lines.push(line),
    now: () => new Date(clock),
    pause: async () => {
      clock += 30000
    },
    mason: masonClient({ target: testTarget(), request: mason.transport }),
    testingKey: async () => TESTING_SPACE,
    buildTimeoutMinutes: 90
  }
  return {
    world,
    ctx,
    mason,
    exec,
    testing,
    dev,
    lines,
    build: async (withs, options) =>
      await buildComposition(
        ctx,
        await resolveComposition(
          { cache, exec: exec.exec, fetchFn },
          parseWiths(withs),
          undefined,
          options
        )
      ),
    posts: () =>
      mason.requests
        .filter(item => item.method === 'POST')
        .map(item => item.body),
    pushes: () =>
      exec.calls
        .filter(
          call =>
            call.file === 'git' &&
            call.args[0] === 'push' &&
            !call.args.includes('--dry-run')
        )
        .map(call => call.args.join(' '))
  }
}

const GUI_BRANCH = 'edge-react-gui=paul/e2eStackSwitch'

/**
 * Plants another live run's claim on the composition `withs` resolve to (as
 * a run resolves it), answering the claim's lock file.
 */
async function holdClaim(
  h: Harness,
  withs: string[],
  holder: LockHolder
): Promise<string> {
  const composition = await resolveComposition(
    { cache: h.ctx.cache, exec: h.exec.exec, fetchFn: h.ctx.fetchFn },
    parseWiths(withs)
  )
  const dir = join(h.ctx.cache.dir, 'claims', ownRefClaimKey(composition))
  mkdirSync(dir, { recursive: true })
  const lock = join(dir, LOCK_FILE)
  writeFileSync(lock, JSON.stringify(holder))
  return lock
}

/** The line a run says when it waits on another run's composition claim. */
const WAITING = /: waiting for run .* to finish its build request$/

/** Whether a run has waited on another run's composition claim. */
const waited = (h: Harness): boolean => h.lines.some(line => WAITING.test(line))

/**
 * How long a test waits for a run to reach a step it waits for: past it the
 * test fails, naming the step, rather than hanging.
 */
const STEP_WITHIN_MS = 20_000

/**
 * Resolves once `done` answers true, looking every 5 ms; throws, naming
 * `what`, once `withinMs` has passed without it.
 */
async function until(
  done: () => boolean,
  what: string,
  withinMs: number = STEP_WITHIN_MS
): Promise<void> {
  const ends = Date.now() + withinMs
  while (!done()) {
    if (Date.now() >= ends)
      throw new Error(`waited ${withinMs} ms for ${what}, in vain`)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

/** Resolves once run `h` waits on another run's composition claim (until). */
async function untilWaiting(
  h: Harness,
  options: { withinMs?: number } = {}
): Promise<void> {
  await until(
    () => waited(h),
    'a run to wait on the composition claim',
    options.withinMs
  )
}

/**
 * Two runs on one machine, each with its own `<run4>`, and a composition
 * with a module `--with` for them to build.
 */
function twoRuns(): { a: Harness; b: Harness; withs: string[] } {
  const a = harness({ fresh: true })
  const b = harness({ machine: a })
  a.ctx.run4 = () => 'AAAA'
  b.ctx.run4 = () => 'BBBB'
  return { a, b, withs: [GUI_BRANCH, 'edge-core-js=jon/fixLogin'] }
}

/**
 * Runs `build` for two runs at once, holding each run's build request until
 * the other run has reached its own request, waits on the composition's
 * claim, or has finished: without a claim, both look for a run in flight
 * before either requests one, and both request. A request held for
 * STEP_WITHIN_MS fails. With `heldMs`, waiting on the claim releases
 * nothing: a request is held until the other run requests or finishes, or
 * for `heldMs`, so a claim let go before its holder's request lets the
 * other run request too.
 */
async function racing<T>(
  a: Harness,
  b: Harness,
  build: (h: Harness) => Promise<T>,
  options: { heldMs?: number } = {}
): Promise<T[]> {
  const { heldMs } = options
  const ready = new Set<Harness>()
  let wake: Array<() => void> = []
  const mark = (h: Harness): void => {
    ready.add(h)
    for (const resolve of wake) resolve()
    wake = []
  }
  const readied = async (h: Harness): Promise<void> => {
    const ends = Date.now() + (heldMs ?? STEP_WITHIN_MS)
    while (!ready.has(h) && Date.now() < ends)
      await new Promise<void>(resolve => {
        wake.push(resolve)
        setTimeout(resolve, ends - Date.now()).unref()
      })
    if (heldMs == null && !ready.has(h))
      throw new Error(
        `held a build request ${STEP_WITHIN_MS} ms for the other run, which neither requested, waited on the claim nor finished`
      )
  }
  for (const [me, other] of [
    [a, b],
    [b, a]
  ]) {
    me.ctx.mason = masonClient({
      target: testTarget(),
      request: async (request: MasonHttpRequest) => {
        if (request.method === 'POST') {
          mark(me)
          await readied(other)
        }
        return await me.mason.transport(request)
      }
    })
    const say = me.ctx.say
    me.ctx.say = line => {
      say(line)
      if (heldMs == null && WAITING.test(line)) mark(me)
    }
  }
  return await Promise.all(
    [a, b].map(async h => {
      try {
        return await build(h)
      } finally {
        mark(h)
      }
    })
  )
}

describe("the GUI ref's own build", () => {
  it('reuses complete builds with no request', async () => {
    const h = harness()
    const ios = h.mason.addBuild({
      branch: 'paul/e2eStackSwitch',
      commit: world.commits.gui,
      platform: 'ios',
      run: 'run-e2'
    })
    const android = h.mason.addBuild({
      branch: 'paul/e2eStackSwitch',
      commit: world.commits.gui,
      platform: 'android',
      run: 'run-e2'
    })
    const answer = await h.build([GUI_BRANCH, 'edge-info-server=jon/x'])
    assert.equal(answer.reused, true)
    assert.equal(answer.branch, 'paul/e2eStackSwitch')
    assert.equal(answer.run, 'run-e2')
    assert.deepEqual(
      [answer.builds.ios.id, answer.builds.android.id],
      [ios.id, android.id]
    )
    assert.deepEqual(h.posts(), [])
    assert.deepEqual(h.lines, [
      `edge-react-gui paul/e2eStackSwitch owner paul ${world.commits.gui}`,
      // Its Masonfile has no production param: its e2e builds are production's.
      'e2e app co.edgesecure.app'
    ])
  })

  it('requests a missing one on the GUI branch and commit, and waits', async () => {
    const h = harness()
    const answer = await h.build([GUI_BRANCH])
    assert.equal(answer.reused, false)
    assert.deepEqual(h.posts(), [
      {
        project: 'edge-react-gui',
        branch: 'paul/e2eStackSwitch',
        commit: world.commits.gui,
        params: { e2e: true }
      }
    ])
    assert.equal(answer.builds.android.run, answer.run)
    assert.deepEqual(h.pushes(), [])
  })

  it('makes one build request for two runs of one GUI commit started at once on one machine', async () => {
    const a = harness({ fresh: true })
    const b = harness({ machine: a })
    const [first, second] = await Promise.all([
      a.build([GUI_BRANCH]),
      b.build([GUI_BRANCH])
    ])
    assert.equal(first.run, second.run)
    assert.equal(a.posts().length, 1)
    assert.deepEqual(
      [first.builds.ios.id, first.builds.android.id],
      [second.builds.ios.id, second.builds.android.id]
    )
    // One requested the build; the other, after its claim, reused or joined
    // that run and requested none:
    assert.deepEqual(
      [first.reused, second.reused].filter(reused => !reused).length,
      1
    )
    assert.equal(
      [...a.lines, ...b.lines].filter(line =>
        line.startsWith('requested Mason run')
      ).length,
      1
    )
  })

  it('makes one build request when the second run looks before the first run’s request lands', async () => {
    const a = harness({ fresh: true })
    const b = harness({ machine: a })
    const [first, second] = await racing(
      a,
      b,
      async h => await h.build([GUI_BRANCH])
    )
    assert.equal(a.posts().length, 1)
    assert.equal(first.run, second.run)
    // The run that came second waited on the composition's claim, and said so:
    assert.ok(
      [...a.lines, ...b.lines].some(
        line =>
          WAITING.test(line) &&
          /^composition paul\/e2eStackSwitch@[0-9a-f]{8}: /.test(line)
      )
    )
  })

  it('keeps waiting past 10 minutes on a live claim, then reuses what its holder built', async () => {
    const h = harness({ fresh: true })
    const gui = h.world.commits.gui
    const lock = await holdClaim(h, [GUI_BRANCH], {
      runId: 'other',
      pid: 4242,
      at: '2026-12-01T09:59:00Z'
    })
    const clock = fakeClock('2026-12-01T10:00:00Z')
    let finished = false
    h.ctx.cache.lock = {
      // The holder's process lives throughout:
      alive: () => true,
      now: clock.now,
      pause: async ms => {
        await clock.pause(ms)
        // The holder's build finishes after 25 minutes:
        if (!finished && clock.elapsed() > 25 * 60 * 1000) {
          finished = true
          for (const platform of ['ios', 'android'] as const)
            h.mason.addBuild({
              branch: 'paul/e2eStackSwitch',
              commit: gui,
              platform,
              run: 'run-other'
            })
          unlinkSync(lock)
        }
      }
    }
    const answer = await h.build([GUI_BRANCH])
    assert.equal(finished, true)
    assert.equal(answer.reused, true)
    assert.equal(answer.run, 'run-other')
    assert.deepEqual(h.posts(), [])
    assert.equal(existsSync(lock), false)
  })

  it('blocks once a live claim outlasts buildTimeoutMinutes, naming its run', async () => {
    const h = harness({ fresh: true })
    await holdClaim(h, [GUI_BRANCH], {
      runId: 'other',
      pid: 4242,
      at: '2026-12-01T09:59:00Z'
    })
    const clock = fakeClock()
    h.ctx.cache.lock = {
      alive: () => true,
      now: clock.now,
      pause: clock.pause
    }
    await assert.rejects(h.build([GUI_BRANCH]), (error: Error) => {
      assert.ok(error instanceof Blocked)
      assert.match(
        error.message,
        /locked by run other \(pid 4242.*waited 90 minutes for its build request/
      )
      return true
    })
    assert.ok(clock.elapsed() >= 90 * 60 * 1000)
    assert.deepEqual(h.posts(), [])
  })

  it('joins a run in flight with defaulted params, as after a timeout', async () => {
    const h = harness()
    const inFlight = h.mason.addRun({
      branch: 'paul/e2eStackSwitch',
      requested_commit: world.commits.gui,
      status: 'running',
      params: { e2e: true, maestro: false }
    })
    const answer = await h.build([GUI_BRANCH])
    assert.equal(answer.run, inFlight.id)
    assert.ok(h.lines.includes(`joining Mason run ${inFlight.id}`))
    assert.deepEqual(h.posts(), [])
  })

  it('blocks a GUI ref without the e2e param before any request', async () => {
    const h = harness()
    await assert.rejects(
      h.build(['edge-react-gui=develop']),
      (error: Error) => {
        assert.ok(error instanceof Blocked)
        assert.equal(
          error.message,
          'develop has no e2e build variant: its Masonfile declares no e2e param'
        )
        return true
      }
    )
    assert.deepEqual(h.posts(), [])
  })

  it('passes on a failure to read the Masonfile, other than its absence', async () => {
    const broken = harness()
    broken.exec.gitAnswers.push({
      match: ':Masonfile.ts',
      result: { code: 128, stdout: '', stderr: 'fatal: unable to read tree' }
    })
    await assert.rejects(broken.build([GUI_BRANCH]), (error: Error) => {
      assert.equal(error.name, 'Error')
      assert.match(error.message, /^git show failed .*unable to read tree/)
      return true
    })
    const absent = harness()
    absent.exec.gitAnswers.push({
      match: ':Masonfile.ts',
      result: {
        code: 128,
        stdout: '',
        stderr: "fatal: path 'Masonfile.ts' does not exist in 'abc'"
      }
    })
    await assert.rejects(
      absent.build([GUI_BRANCH]),
      /paul\/e2eStackSwitch has no e2e build variant/
    )
  })

  it("builds the GUI ref when every named dependency is the app's own, with no push", async () => {
    const h = harness()
    const answer = await h.build([GUI_BRANCH, 'edge-login-ui-rn=3.0.0'])
    assert.equal(answer.branch, 'paul/e2eStackSwitch')
    assert.ok(
      h.lines.includes(
        "edge-login-ui-rn@3.0.0 is the app's own 3.0.0; nothing to pack"
      )
    )
    assert.deepEqual(h.pushes(), [])
  })
})

describe('a build branch', () => {
  it('packs, records, pushes and builds a missing one, then reuses it', async () => {
    const h = harness()
    let recordedBeforePush = false
    const inner = h.exec.exec
    h.ctx.exec = async (file, args, options) => {
      if (file === 'git' && args[0] === 'push' && !args.includes('--dry-run'))
        recordedBeforePush = [...h.testing.objects.keys()].some(name =>
          name.startsWith('fixture-bucket/packs/edge-core-js/')
        )
      return await inner(file, args, options)
    }
    const answer = await h.build([GUI_BRANCH, 'edge-core-js=jon/fixLogin'])
    assert.equal(answer.reused, false)
    assert.match(
      answer.branch,
      /^e2e-build_jon_fixLogin_[0-9a-f]{8}_[1-9A-HJ-NP-Za-km-z]{4}$/
    )
    assert.ok(answer.hash?.startsWith(answer.branch.slice(-13, -5)) === true)
    assert.ok(recordedBeforePush)
    assert.deepEqual(h.pushes(), [
      `push --quiet --progress origin HEAD:refs/heads/${answer.branch}`
    ])
    assert.deepEqual(h.posts(), [
      {
        project: 'edge-react-gui',
        branch: answer.branch,
        commit: answer.commit,
        params: { e2e: true }
      }
    ])
    assert.ok(
      h.lines.some(line =>
        line.startsWith(
          `pack edge-core-js@${world.commits.coreFix.slice(0, 8)}: local `
        )
      )
    )
    assert.ok(h.lines.includes(`composition ${String(answer.hash)}`))
    assert.equal(h.dev.puts.length, 1)

    const again = harness()
    again.mason.builds.push(...h.mason.builds)
    const reused = await again.build([GUI_BRANCH, 'edge-core-js=jon/fixLogin'])
    assert.equal(reused.reused, true)
    assert.equal(reused.branch, answer.branch)
    assert.equal(reused.commit, answer.commit)
    assert.deepEqual(again.posts(), [])
    assert.deepEqual(again.pushes(), [])
    assert.ok(!again.lines.some(line => line.startsWith('pack ')))
  })

  it('builds an existing branch without builds, with no pack or push', async () => {
    const h = harness()
    const first = await h.build([GUI_BRANCH, 'edge-core-js=2.57.0'])
    const again = harness()
    const answer = await again.build([GUI_BRANCH, 'edge-core-js=2.57.0'])
    assert.equal(answer.branch, first.branch)
    assert.equal(answer.reused, false)
    assert.deepEqual(again.pushes(), [])
    assert.equal(again.posts().length, 1)
    assert.equal(again.dev.puts.length + again.testing.puts.length, 0)
  })

  it('reuses a cached pack: a native needs no Mac, a local pack no devSpace', async () => {
    const h = harness({ platform: 'linux', devKey: false })
    const fetchFn = fakeRegistry(world.registry).fetchFn
    const composition = await resolveComposition(
      { cache: h.ctx.cache, exec: h.ctx.exec, fetchFn },
      parseWiths([GUI_BRANCH, 'zcash-native=paul/nodePlugins'])
    )
    const plan = await planPacks(
      { cache: h.ctx.cache, fetchFn, publicBase: config.devSpace.publicBase },
      composition
    )
    const zcash = plan.modules[0]
    h.testing.objects.set(
      `fixture-bucket/${packCacheKey(zcash)}`,
      Buffer.from(
        JSON.stringify({
          url: zcash.url,
          sha512: 'sha512-x',
          version: '0.1.1',
          commit: zcash.commit,
          pins: {},
          uploaded: true,
          module: 'zcash-native',
          via: 'local',
          recordedAt: 'x'
        })
      )
    )
    const answer = await h.build([GUI_BRANCH, 'zcash-native=paul/nodePlugins'])
    assert.equal(answer.reused, false)
    assert.ok(
      h.lines.includes(
        `pack zcash-native@${world.commits.zcashOld.slice(0, 8)}: cache 0s`
      )
    )
    assert.ok(
      !h.exec.calls.some(
        call => call.command?.startsWith('command -v') === true
      )
    )
    assert.equal(h.dev.puts.length, 0)
  })

  it('blocks a native without the workflow off a Mac before any pack, push or request', async () => {
    const h = harness({ platform: 'linux', fresh: true })
    await assert.rejects(
      h.build([GUI_BRANCH, 'zcash-native=paul/nodePlugins']),
      /zcash-native@paul\/nodePlugins has no Mason pack workflow; rebase onto paul\/masonPack or run on a Mac/
    )
    assert.deepEqual(h.posts(), [])
    assert.deepEqual(h.pushes(), [])
    assert.ok(
      !h.exec.calls.some(call => call.file === 'sh' || call.file === 'npm')
    )
  })

  it('packs a native with the workflow on Mason off a Mac, with no devSpace', async () => {
    const h = harness({ platform: 'linux', devKey: false, fresh: true })
    h.mason.packVersions[h.world.commits.zcashOldMason] = '0.1.1'
    const answer = await h.build([GUI_BRANCH, 'zcash-native=paul/masonPackOld'])
    assert.equal(answer.reused, false)
    const [packPost, buildPost] = h.posts()
    assert.deepEqual(packPost, {
      project: 'zcash-native',
      branch: 'paul/masonPackOld',
      commit: h.world.commits.zcashOldMason,
      params: { pack: true, pins: '{}', pinsIntegrity: '{}' }
    })
    assert.equal(buildPost.params.e2e, true)
    assert.ok(
      h.lines.some(line =>
        line.startsWith(
          `pack zcash-native@${h.world.commits.zcashOldMason.slice(
            0,
            8
          )}: mason run ${String(h.mason.runs[0].id)} `
        )
      )
    )
    const record = JSON.parse(
      String(
        h.testing.objects.get(
          `fixture-bucket/packs/zcash-native/${h.world.commits.zcashOldMason}.json`
        )
      )
    )
    assert.equal(record.via, 'mason')
    assert.equal(record.run, h.mason.runs[0].id)
    assert.ok(
      !h.exec.calls.some(
        call =>
          call.file === 'sh' || call.command?.startsWith('command -v') === true
      )
    )
    assert.equal(h.dev.puts.length, 0)
  })

  it('blocks a missing DEV_SPACE and a missing TESTING_SPACE before any work', async () => {
    const noDev = harness({ devKey: false, fresh: true })
    await assert.rejects(
      noDev.build([GUI_BRANCH, 'edge-core-js=jon/fixLogin']),
      /secret devSpace is not among Mason's fixture-project secrets \(DEV_SPACE\)/
    )
    assert.deepEqual(noDev.posts(), [])
    const noKey = harness({ fresh: true })
    noKey.ctx.testingKey = async () => {
      throw notInMason('testingSpace', 'TESTING_SPACE')
    }
    await assert.rejects(
      noKey.build([GUI_BRANCH, 'edge-core-js=jon/fixLogin']),
      /\(TESTING_SPACE\)/
    )
    assert.deepEqual(
      noKey.exec.calls.filter(call => call.file !== 'git'),
      []
    )
  })

  it('blocks a machine that cannot push before any pack or request', async () => {
    const h = harness({ fresh: true })
    h.exec.gitAnswers.push({
      match: 'push --dry-run',
      result: {
        code: 128,
        stdout: '',
        stderr: 'fatal: could not read Username'
      }
    })
    await assert.rejects(
      h.build([GUI_BRANCH, 'edge-core-js=jon/fixLogin']),
      /cannot push to EdgeApp\/edge-react-gui: fatal: could not read Username/
    )
    assert.deepEqual(h.posts(), [])
    assert.ok(!h.exec.calls.some(call => call.file === 'sh'))
    assert.equal(h.dev.puts.length, 0)
  })

  it('blocks the e2e param before any pack', async () => {
    const h = harness()
    await assert.rejects(
      h.build(['edge-react-gui=develop', 'edge-core-js=jon/fixLogin']),
      /develop has no e2e build variant/
    )
    assert.ok(!h.exec.calls.some(call => call.file === 'sh'))
  })

  it('fails a run that waited on a composition with the error its claimer hit, packing once', async () => {
    const { a, b, withs } = twoRuns()
    // The claimer's install fails only once the other run waits on its
    // claim (a run that comes after the failure does the work itself):
    for (const [me, other] of [
      [a, b],
      [b, a]
    ]) {
      me.exec.fail = { match: 'npm ci', code: 1, output: 'ERR! broken' }
      const inner = me.exec.exec
      me.ctx.exec = async (file, args, options) => {
        if (file === 'sh' && args[1].includes('npm ci'))
          await untilWaiting(other)
        return await inner(file, args, options)
      }
    }
    const results = await Promise.allSettled([a.build(withs), b.build(withs)])
    const errors = results.map(result =>
      result.status === 'rejected' ? (result.reason as Error) : undefined
    )
    assert.ok(errors.every(error => error?.name === 'HarnessFault'))
    const messages = errors.map(error => error!.message).sort()
    assert.match(
      messages[0],
      /^composition [0-9a-f]{8}: run .* failed it at .* while this run waited: pack edge-core-js@jon\/fixLogin failed at install/
    )
    assert.match(
      messages[1],
      /^pack edge-core-js@jon\/fixLogin failed at install/
    )
    // One pack attempt between them, and no request:
    const installs = [...a.exec.calls, ...b.exec.calls].filter(
      call => call.command?.startsWith('npm ci') === true
    )
    assert.equal(installs.length, 1)
    assert.deepEqual(a.posts(), [])
  })

  it('names a new branch with the run id, and faults when origin already has it', async () => {
    const h = harness({ fresh: true })
    h.ctx.run4 = () => 'Zz9a'
    const inner = h.exec.exec
    h.ctx.exec = async (file, args, options) => {
      if (file === 'git' && args[0] === 'push' && !args.includes('--dry-run')) {
        const branch = args[args.length - 1].replace('HEAD:refs/heads/', '')
        h.world.pushGui(branch, { 'theirs.txt': 'theirs\n' })
      }
      return await inner(file, args, options)
    }
    await assert.rejects(
      h.build([GUI_BRANCH, 'edge-core-js=2.57.0', 'edge-login-ui-rn=3.1.0']),
      (e: Error) =>
        e instanceof HarnessFault &&
        /^origin refused e2e-build_paul_e2eStackSwitch_[0-9a-f]{8}_Zz9a: it already exists$/.test(
          e.message
        )
    )
    assert.deepEqual(h.posts(), [])
  })

  it('packs and builds a composition once for two runs of it started at once on one machine', async () => {
    const { a, b, withs } = twoRuns()
    const [first, second] = await Promise.all([a.build(withs), b.build(withs)])
    // One branch, one pack, one push, one build request, both runs on it:
    assert.equal(first.hash, second.hash)
    assert.equal(first.branch, second.branch)
    assert.equal(first.run, second.run)
    assert.equal(a.dev.puts.length, 1)
    assert.equal([...a.pushes(), ...b.pushes()].length, 1)
    assert.equal(a.posts().length, 1)
    const claimer = a.pushes().length === 1 ? a : b
    const waiter = claimer === a ? b : a
    // The claimer built it; the run that waited joined its run:
    assert.equal((claimer === a ? first : second).reused, false)
    assert.ok(!waiter.lines.some(line => line.startsWith('pack ')))
    // The claimer packed and committed in worktrees of its own run, removed
    // once done:
    const run4 = claimer === a ? 'AAAA' : 'BBBB'
    const added = claimer.exec.calls
      .filter(call => call.args[0] === 'worktree' && call.args[1] === 'add')
      .map(call => String(call.args[call.args.length - 2]))
    assert.equal(added.length, 2)
    assert.match(added[0], new RegExp(`/edge-core-js/[^/]+_${run4}$`))
    assert.match(
      added[1],
      new RegExp(`/build-${first.hash!.slice(0, 8)}_${run4}$`)
    )
    for (const dir of added)
      assert.ok(
        claimer.exec.calls.some(
          call =>
            call.args[0] === 'worktree' &&
            call.args[1] === 'remove' &&
            call.args.includes(dir)
        ),
        dir
      )
  })

  it('makes one build request for two runs of a composition that both find no build branch', async () => {
    const { a, b, withs } = twoRuns()
    // Neither run makes its branch (its first step, `npm install`, holds no
    // lock) until the other waits on the claim, so both look for a build
    // branch before either exists (a run that never waits fails the test):
    for (const [me, other] of [
      [a, b],
      [b, a]
    ]) {
      const inner = me.exec.exec
      const held: typeof inner = async (file, args, options) => {
        if (file === 'npm' && args.includes('--package-lock-only'))
          await untilWaiting(other)
        return await inner(file, args, options)
      }
      me.ctx.exec = held
      me.ctx.cache.exec = held
    }
    // Each run's request is held until the other requests or finishes, or
    // for 2 s: a waiter that could take the claim before the holder's
    // request would find its branch with no run, and request one too.
    const [one, two] = await racing(a, b, async h => await h.build(withs), {
      heldMs: 2000
    })
    assert.equal(a.posts().length, 1)
    assert.equal(one.branch, two.branch)
    assert.equal(one.run, two.run)
    assert.equal([...a.pushes(), ...b.pushes()].length, 1)
    // The run that came second waited on the composition's claim, and said so:
    assert.ok(
      [...a.lines, ...b.lines].some(
        line => WAITING.test(line) && /^composition [0-9a-f]{8}: /.test(line)
      )
    )
  })

  it("lets a run that waited do the build when the holder's own setup failed", async () => {
    const { a, b, withs } = twoRuns()
    // Run A holds the claim, and cannot push from this shell: its push
    // check fails once run B waits on the claim.
    const inner = a.exec.exec
    a.ctx.exec = async (file, args, options) => {
      if (file === 'git' && args.includes('--dry-run')) {
        await untilWaiting(b)
        return {
          code: 128,
          stdout: '',
          stderr: 'fatal: could not read Username'
        }
      }
      return await inner(file, args, options)
    }
    const first = a.build(withs)
    await until(
      () => a.lines.some(line => line.startsWith('build branch e2e-build')),
      'run A to name its build branch'
    )
    const second = b.build(withs)
    await assert.rejects(first, (error: Error) => {
      assert.equal(error.name, 'Blocked')
      assert.match(error.message, /cannot push to EdgeApp\/edge-react-gui/)
      return true
    })
    // Run B ran its own checks, which pass, and built:
    const built = await second
    assert.equal(built.reused, false)
    assert.match(built.branch, /_BBBB$/)
    assert.equal(a.posts().length, 1)
    assert.equal(b.pushes().length, 1)
  })

  it('waits past buildTimeoutMinutes for a holder whose two levels of packs are within their limits, then joins its run', async () => {
    const { a, b } = twoRuns()
    // edge-sync-client is pinned into edge-core-js, so they pack in two
    // levels, one after the other:
    const withs = [
      GUI_BRANCH,
      'edge-core-js=master',
      'edge-sync-client=paul/sync'
    ]
    const clock = fakeClock('2026-12-01T10:00:00Z')
    a.ctx.cache.lock = { now: clock.now }
    b.ctx.cache.lock = {
      now: clock.now,
      pause: async () => {
        await new Promise(resolve => setTimeout(resolve, 20))
      }
    }
    // Each of run A's local packs runs 60 minutes, once run B waits on the
    // composition's claim: two levels, past B's own 90.
    const noted: LockHolder[] = []
    const inner = a.exec.exec
    a.ctx.exec = async (file, args, options) => {
      if (file === 'sh' && args[1].includes('npm pack')) {
        await untilWaiting(b)
        const line = a.lines.find(line => /^composition [0-9a-f]+$/.test(line))
        const key = String(line).slice('composition '.length)
        const holder = readHolder(
          join(a.ctx.cache.dir, 'claims', key, LOCK_FILE)
        )
        if (holder != null) noted.push(holder)
        await clock.pause(60 * 60 * 1000)
      }
      return await inner(file, args, options)
    }
    const first = a.build(withs)
    await until(
      () => a.lines.some(line => line.startsWith('build branch e2e-build')),
      'run A to name its build branch'
    )
    const [built, joined] = await Promise.all([first, b.build(withs)])
    assert.ok(clock.elapsed() >= 120 * 60 * 1000)
    assert.equal(built.reused, false)
    assert.equal(joined.branch, built.branch)
    assert.equal(joined.run, built.run)
    // One push and one build request, both run A's:
    assert.equal(a.posts().length, 1)
    assert.equal(a.pushes().length, 1)
    assert.deepEqual(b.pushes(), [])
    // Its claim named when its packs and push must end: two levels of
    // buildTimeoutMinutes (longer than a local pack's hour), then an hour
    // for the push.
    assert.equal(noted.length, 2)
    for (const holder of noted)
      assert.equal(
        Date.parse(String(holder.until)) - Date.parse(holder.at),
        (2 * 90 + 60) * 60 * 1000
      )
  })

  it('reuses the branch with complete builds over a newer one without', async () => {
    const h = harness({ fresh: true })
    h.ctx.run4 = () => 'AAAA'
    const first = await h.build([GUI_BRANCH, 'edge-core-js=2.57.0'])
    assert.ok(first.branch.endsWith('_AAAA'))
    const prefix = first.branch.slice(0, -5)
    h.world.pushGui(`${prefix}_BBBB`, { 'newer.txt': 'newer\n' })
    const again = harness({ world: h.world })
    again.mason.builds.push(...h.mason.builds)
    const answer = await again.build([GUI_BRANCH, 'edge-core-js=2.57.0'])
    assert.equal(answer.reused, true)
    assert.equal(answer.branch, first.branch)
    assert.deepEqual(again.posts(), [])
  })

  it('names the branch alike in any flag order', async () => {
    const a = harness()
    const b = harness()
    const one = await a.build([
      GUI_BRANCH,
      'edge-core-js=2.57.0',
      'edge-login-ui-rn=3.1.0',
      'edge-sync-server=x'
    ])
    const two = await b.build([
      'edge-login-ui-rn=3.1.0',
      'edge-core-js=2.57.0',
      GUI_BRANCH
    ])
    assert.equal(one.branch, two.branch)
    assert.equal(one.hash, two.hash)
  })
})

describe('the develop app, or production with --production', () => {
  let commit: string
  const BRANCH = 'paul/devApp'
  before(() => {
    commit = world.pushGui(BRANCH, { 'Masonfile.ts': DEVELOP_MASONFILE })
  })
  const add = (
    h: Harness,
    bundleId: string | undefined,
    run: string
  ): Array<{ id: number }> =>
    ['ios', 'android'].map(platform =>
      h.mason.addBuild({ branch: BRANCH, commit, platform, run, bundleId })
    )

  it('requests the develop app, never reusing a production build', async () => {
    const h = harness()
    add(h, 'co.edgesecure.app', 'run-prod')
    const answer = await h.build([`edge-react-gui=${BRANCH}`])
    assert.equal(answer.reused, false)
    assert.deepEqual(h.posts(), [
      {
        project: 'edge-react-gui',
        branch: BRANCH,
        commit,
        params: { e2e: true, production: false }
      }
    ])
    assert.ok(h.lines.includes('e2e app app.edge.develop'))
  })

  it('reuses a develop build for a develop run', async () => {
    const h = harness()
    const [ios, android] = add(h, 'app.edge.develop', 'run-dev')
    const answer = await h.build([`edge-react-gui=${BRANCH}`])
    assert.equal(answer.reused, true)
    assert.deepEqual(
      [answer.builds.ios.id, answer.builds.android.id],
      [ios.id, android.id]
    )
    assert.deepEqual(h.posts(), [])
  })

  it('builds the develop app, then reuses that build, on the GUI ref and on a build branch', async () => {
    for (const withs of [
      [`edge-react-gui=${BRANCH}`],
      [`edge-react-gui=${BRANCH}`, 'edge-core-js=2.57.0']
    ]) {
      const h = harness({ fresh: true })
      h.world.pushGui(BRANCH, { 'Masonfile.ts': DEVELOP_MASONFILE })
      const built = await h.build(withs)
      assert.equal(built.reused, false)
      assert.deepEqual(
        h.posts().map(post => post.params),
        [{ e2e: true, production: false }]
      )
      // Mason publishes what the Masonfile builds for that request:
      assert.deepEqual(
        h.mason.builds.map(build => build.bundleId),
        ['app.edge.develop', 'app.edge.develop']
      )

      const again = harness({ world: h.world })
      again.mason.builds.push(...h.mason.builds)
      const reused = await again.build(withs)
      assert.equal(reused.reused, true)
      assert.equal(reused.branch, built.branch)
      assert.equal(reused.commit, built.commit)
      assert.deepEqual(again.pushes(), [])
      // Found at once, before the claim, by its app: it asked Mason only
      // for builds, and requested none:
      assert.deepEqual(
        [
          ...new Set(
            again.mason.requests.map(
              ({ method, path }) => `${method} ${path.split('?')[0]}`
            )
          )
        ],
        ['GET /api/v2/builds']
      )
    }
  })

  it('requests the production app with --production, never reusing a develop build', async () => {
    const h = harness()
    add(h, 'app.edge.develop', 'run-dev')
    const answer = await h.build([`edge-react-gui=${BRANCH}`], {
      production: true
    })
    assert.equal(answer.reused, false)
    assert.deepEqual(h.posts(), [
      {
        project: 'edge-react-gui',
        branch: BRANCH,
        commit,
        params: { e2e: true, production: true }
      }
    ])
    assert.ok(h.lines.includes('e2e app co.edgesecure.app'))
  })

  it('reuses a production build for a production run', async () => {
    const h = harness()
    add(h, 'app.edge.develop', 'run-dev')
    const [ios] = add(h, 'co.edgesecure.app', 'run-prod')
    const answer = await h.build([`edge-react-gui=${BRANCH}`], {
      production: true
    })
    assert.equal(answer.reused, true)
    assert.equal(answer.builds.ios.id, ios.id)
    assert.equal(answer.run, 'run-prod')
    assert.deepEqual(h.posts(), [])
  })

  it('never reuses a build whose app Mason did not record, for either app', async () => {
    for (const production of [false, true]) {
      const h = harness()
      add(h, undefined, 'run-unrecorded')
      const answer = await h.build([`edge-react-gui=${BRANCH}`], {
        production
      })
      assert.equal(answer.reused, false)
      assert.deepEqual(h.posts(), [
        {
          project: 'edge-react-gui',
          branch: BRANCH,
          commit,
          params: { e2e: true, production }
        }
      ])
    }
  })

  it('blocks a store branch or coinhub, as its Masonfile refuses it, before any Mason request', async () => {
    const h = harness({ fresh: true })
    for (const branch of ['master', 'beta', 'staging', 'coinhub']) {
      h.world.pushGui(branch, { 'Masonfile.ts': DEVELOP_MASONFILE })
      for (const production of [false, true]) {
        await assert.rejects(
          h.build([`edge-react-gui=${branch}`], { production }),
          (error: Error) => {
            assert.ok(error instanceof Blocked)
            assert.match(
              error.message,
              new RegExp(
                `^${branch} refuses the e2e variant: .*; run e2e from another branch$`
              )
            )
            return true
          }
        )
      }
    }
    assert.deepEqual(h.mason.requests, [])
    // A Masonfile from before the refusal (no production param) refuses no
    // branch:
    h.world.pushGui('beta', {
      'Masonfile.ts': E2E_MASONFILE,
      'beta.txt': 'before the refusal\n'
    })
    await h.build(['edge-react-gui=beta'])
    assert.equal(h.posts().length, 1)
  })

  it('never blocks a build branch made from a store branch, which Mason builds', async () => {
    const h = harness({ fresh: true })
    for (const branch of ['master', 'beta', 'staging']) {
      h.world.pushGui(branch, { 'Masonfile.ts': DEVELOP_MASONFILE })
      const answer = await h.build([
        `edge-react-gui=${branch}`,
        'edge-core-js=2.57.0'
      ])
      assert.match(answer.branch, /^e2e-build_/)
      assert.deepEqual(h.posts().at(-1), {
        project: 'edge-react-gui',
        branch: answer.branch,
        commit: answer.commit,
        params: { e2e: true, production: false }
      })
    }
    assert.equal(h.posts().length, 3)
  })

  it('blocks a build branch made from coinhub, whose project it keeps, before any pack or push', async () => {
    const h = harness({ fresh: true })
    h.world.pushGui('coinhub', { 'Masonfile.ts': DEVELOP_MASONFILE })
    for (const production of [false, true]) {
      await assert.rejects(
        h.build(['edge-react-gui=coinhub', 'edge-core-js=jon/fixLogin'], {
          production
        }),
        (error: Error) => {
          assert.ok(error instanceof Blocked)
          assert.equal(
            error.message,
            'coinhub refuses the e2e variant: its Masonfile builds e2e on no store branch, nor coinhub (refuseE2eOn); run e2e from another branch'
          )
          return true
        }
      )
    }
    assert.deepEqual(h.pushes(), [])
    assert.deepEqual(
      h.exec.calls.filter(call => call.command?.startsWith('npm') === true),
      []
    )
    assert.deepEqual(h.mason.requests, [])
  })

  it('blocks --production on a Masonfile without the production param', async () => {
    const h = harness()
    await assert.rejects(
      h.build([GUI_BRANCH], { production: true }),
      (e: Error) =>
        e instanceof Blocked &&
        e.message.startsWith(
          'paul/e2eStackSwitch has no production e2e build: its Masonfile declares no production param'
        )
    )
    assert.deepEqual(h.posts(), [])
  })

  it('keys a build branch on --production, and requests that app on it', async () => {
    const develop = harness({ fresh: true })
    develop.world.pushGui(BRANCH, { 'Masonfile.ts': DEVELOP_MASONFILE })
    develop.ctx.run4 = () => 'DDDD'
    const dev = await develop.build([
      `edge-react-gui=${BRANCH}`,
      'edge-core-js=2.57.0'
    ])
    assert.deepEqual(develop.posts().at(-1)?.params, {
      e2e: true,
      production: false
    })

    const production = harness({ world: develop.world })
    production.ctx.run4 = () => 'PPPP'
    const prod = await production.build(
      [`edge-react-gui=${BRANCH}`, 'edge-core-js=2.57.0'],
      { production: true }
    )
    // Its own hash, so its own branch: the develop branch is not reused.
    assert.notEqual(prod.hash, dev.hash)
    assert.ok(prod.branch.endsWith('_PPPP'))
    assert.equal(prod.reused, false)
    assert.deepEqual(production.posts().at(-1)?.params, {
      e2e: true,
      production: true
    })
  })
})

describe('a build branch with no complete builds', () => {
  it('fetches origin once for a run that finds the branch, not again under the claim', async () => {
    const h = harness({ fresh: true })
    h.ctx.run4 = () => 'AAAA'
    const withs = [GUI_BRANCH, 'edge-core-js=2.57.0']
    const first = await h.build(withs)
    // A fresh Mason: the branch has no builds, and no run in flight:
    const again = harness({ world: h.world })
    const fetches = (): number =>
      again.exec.calls.filter(
        call => call.file === 'git' && call.args.includes('fetch')
      ).length
    const composition = await resolveComposition(
      {
        cache: again.ctx.cache,
        exec: again.exec.exec,
        fetchFn: again.ctx.fetchFn
      },
      parseWiths(withs)
    )
    const resolved = fetches()
    const answer = await buildComposition(again.ctx, composition)
    assert.equal(answer.branch, first.branch)
    assert.equal(again.posts().length, 1)
    assert.equal(fetches() - resolved, 1)
  })

  it('makes one build request for two runs of it started at once on one machine', async () => {
    const h = harness({ fresh: true })
    h.ctx.run4 = () => 'AAAA'
    const withs = [GUI_BRANCH, 'edge-core-js=2.57.0']
    const first = await h.build(withs)
    // A fresh Mason: the branch has no builds, and no run in flight:
    const a = harness({ world: h.world })
    const b = harness({ machine: a })
    const [one, two] = await racing(a, b, async h => await h.build(withs))
    assert.equal(a.posts().length, 1)
    assert.equal(one.branch, first.branch)
    assert.equal(two.branch, first.branch)
    assert.equal(one.run, two.run)
    assert.deepEqual([...a.pushes(), ...b.pushes()], [])
  })
})

/**
 * Finishes `run` (publishing its builds) as `h` first lists the runs in
 * flight: after `h` looked for complete builds, and before it would
 * request a build.
 */
function finishOnFirstLook(
  h: Harness,
  run: ReturnType<FakeMason['addRun']>
): void {
  const transport = h.mason.transport
  h.ctx.mason = masonClient({
    target: testTarget(),
    request: async (request: MasonHttpRequest) => {
      if (
        request.method === 'GET' &&
        request.url.pathname === '/api/v2/runs' &&
        ['queued', 'running'].includes(run.status)
      )
        // The fake finishes a run on its first poll:
        await transport({
          method: 'GET',
          url: new URL(`/api/v2/runs/${run.id}`, request.url),
          headers: {}
        })
      return await transport(request)
    }
  })
}

describe('a build whose run finishes as a run looks for it', () => {
  it("reuses the GUI ref's own build, with no request", async () => {
    const h = harness({ fresh: true })
    const inFlight = h.mason.addRun({
      branch: 'paul/e2eStackSwitch',
      requested_commit: h.world.commits.gui,
      status: 'running',
      params: { e2e: true }
    })
    finishOnFirstLook(h, inFlight)
    const answer = await h.build([GUI_BRANCH])
    assert.equal(inFlight.status, 'succeeded')
    assert.equal(answer.reused, true)
    assert.equal(answer.run, inFlight.id)
    assert.deepEqual(h.posts(), [])
  })

  it("reuses a build branch's build, with no request", async () => {
    const h = harness({ fresh: true })
    h.ctx.run4 = () => 'AAAA'
    const withs = [GUI_BRANCH, 'edge-core-js=2.57.0']
    const first = await h.build(withs)
    // A fresh Mason: the branch has no builds, and its run is in flight:
    const again = harness({ world: h.world })
    const inFlight = again.mason.addRun({
      branch: first.branch,
      requested_commit: first.commit,
      status: 'running',
      params: h.posts()[0].params
    })
    finishOnFirstLook(again, inFlight)
    const answer = await again.build(withs)
    assert.equal(inFlight.status, 'succeeded')
    assert.equal(answer.branch, first.branch)
    assert.equal(answer.reused, true)
    assert.equal(answer.run, inFlight.id)
    assert.deepEqual(again.posts(), [])
  })
})

/**
 * Three runs of one composition on one machine. The holder's pack install
 * (holding no clone lock, so a run fetching is not held up behind it) and
 * its build request wait until both other runs wait on its claim, so neither
 * finds its branch before it waits; once the request is made, the next Mason
 * call or git command that `blip` picks fails, once.
 */
function threeRuns(blip: {
  mason?: (request: MasonHttpRequest) => boolean
  git?: (args: string[]) => boolean
}): { runs: Harness[]; blipped: () => boolean } {
  const a = harness({ fresh: true })
  const runs = [a, harness({ machine: a }), harness({ machine: a })]
  let requested = false
  let blipped = false
  const blips = (picked: boolean): boolean => {
    if (!requested || blipped || !picked) return false
    blipped = true
    return true
  }
  const othersWait = async (h: Harness): Promise<void> => {
    for (const other of runs) if (other !== h) await untilWaiting(other)
  }
  for (const h of runs) {
    const transport = h.mason.transport
    h.ctx.mason = masonClient({
      target: testTarget(),
      request: async (request: MasonHttpRequest) => {
        if (request.method === 'POST') {
          await othersWait(h)
          const answer = await transport(request)
          requested = true
          return answer
        }
        if (blips(blip.mason?.(request) === true))
          return {
            status: 500,
            headers: {},
            body: Buffer.from('{"error":"connection reset"}')
          }
        return await transport(request)
      }
    })
    const inner = h.exec.exec
    h.ctx.exec = async (file, args, options) => {
      if (file === 'sh' && args[1].includes('npm ci')) await othersWait(h)
      return await inner(file, args, options)
    }
    h.ctx.cache.exec = async (file, args, options) =>
      file === 'git' && blips(blip.git?.(args) === true)
        ? {
            code: 128,
            stdout: '',
            stderr: 'fatal: the remote end hung up unexpectedly\n'
          }
        : await inner(file, args, options)
  }
  return { runs, blipped: () => blipped }
}

/** Splits settled builds into their errors and the runs they answered. */
function settled(
  results: Array<PromiseSettledResult<{ run: string; branch: string }>>
): { failed: unknown[]; built: Array<{ run: string; branch: string }> } {
  const failed: unknown[] = []
  const built: Array<{ run: string; branch: string }> = []
  for (const result of results)
    if (result.status === 'rejected') failed.push(result.reason)
    else built.push(result.value)
  return { failed, built }
}

describe("a claim's waiter whose look fails", () => {
  it("fails that run alone: the run after it still joins the holder's run", async () => {
    const { runs, blipped } = threeRuns({
      mason: request =>
        request.method === 'GET' && request.url.pathname === '/api/v2/runs'
    })
    const { failed, built } = settled(
      await Promise.allSettled(runs.map(async h => await h.build([GUI_BRANCH])))
    )
    assert.equal(blipped(), true)
    assert.equal(runs[0].posts().length, 1)
    // The run whose look failed fails with its own error, and alone:
    assert.equal(failed.length, 1, String(failed))
    assert.match(
      String(failed[0]),
      /^HarnessFault: Mason answered 500 to GET \/api\/v2\/runs\?.*: connection reset$/
    )
    assert.equal(built.length, 2)
    assert.equal(built[0].run, built[1].run)
  })

  it("fails that run alone on a build branch: the run after it finds the holder's branch", async () => {
    const { runs, blipped } = threeRuns({ git: args => args[0] === 'fetch' })
    const withs = [GUI_BRANCH, 'edge-core-js=jon/fixLogin']
    const { failed, built } = settled(
      await Promise.allSettled(runs.map(async h => await h.build(withs)))
    )
    assert.equal(blipped(), true)
    assert.equal(runs[0].posts().length, 1)
    assert.equal(runs.flatMap(h => h.pushes()).length, 1)
    assert.equal(failed.length, 1, String(failed))
    assert.match(String(failed[0]), /git fetch failed .*hung up unexpectedly/)
    assert.equal(built.length, 2)
    assert.equal(built[0].branch, built[1].branch)
    assert.equal(built[0].run, built[1].run)
  })

  /**
   * Builds a composition with a module `--with` in two runs: run A takes
   * the claim, and the look that `failOnce` makes fail (once, when run B
   * waits on the claim) fails run A alone. Run B then takes the claim and
   * packs, pushes and builds itself.
   */
  async function holderLookFails(
    failOnce: (a: Harness, fail: () => Promise<boolean>) => void,
    error: RegExp
  ): Promise<void> {
    const { a, b, withs } = twoRuns()
    let failed = false
    failOnce(a, async () => {
      if (failed) return false
      failed = true
      await untilWaiting(b)
      return true
    })
    const first = a.build(withs)
    await until(
      () => a.lines.some(line => line.startsWith('build branch e2e-build')),
      'run A to take the claim'
    )
    const [one, two] = await Promise.allSettled([first, b.build(withs)])
    assert.equal(failed, true)
    // Run A fails with its own look's error, and alone:
    if (one.status !== 'rejected') assert.fail('run A built')
    assert.match(String(one.reason), error)
    if (two.status === 'rejected') throw two.reason
    assert.match(two.value.branch, /_BBBB$/)
    assert.deepEqual(a.pushes(), [])
    assert.equal(b.pushes().length, 1)
    assert.equal(a.posts().length, 1)
  }

  it('fails a holder alone when its read of the pack cache fails, and the run that waited packs and builds', async () => {
    await holderLookFails((a, fail) => {
      const s3For = a.ctx.s3For
      a.ctx.s3For = space => {
        const client = s3For(space)
        if (space !== TESTING_SPACE) return client
        return {
          ...client,
          getObject: async (...args) => {
            if (await fail())
              throw new HarnessFault(
                `Spaces GET ${args[2]} failed: socket hang up`
              )
            return await client.getObject(...args)
          }
        }
      }
    }, /^HarnessFault: Spaces GET packs\/edge-core-js\/.* failed: socket hang up$/)
  })

  it('fails a holder alone when its look at how a module packs fails, and the run that waited packs and builds', async () => {
    await holderLookFails((a, fail) => {
      const exec = a.ctx.cache.exec
      a.ctx.cache.exec = async (file, args, options) =>
        file === 'git' &&
        args[0] === 'show' &&
        args[1].endsWith(':Masonfile.ts') &&
        options?.cwd?.endsWith('edge-core-js.git') === true &&
        (await fail())
          ? { code: 128, stdout: '', stderr: 'fatal: unable to read tree\n' }
          : await exec(file, args, options)
    }, /^Error: git show failed \(exit 128\): fatal: unable to read tree$/)
  })
})
