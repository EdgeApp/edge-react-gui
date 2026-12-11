import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'

import { defaultConfig } from '../../config'
import { Blocked, HarnessFault } from '../../errors'
import { forgetAll } from '../../redact'
import { type FakeMason, fakeMason, testTarget } from '../../test/fakeMason'
import {
  DEV_SPACE,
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
import { buildComposition, type BuildContext } from './compose'
import { masonClient } from './mason'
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
    withs: string[]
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
  } = {}
): Harness {
  forgetAll()
  // A fresh world has no build branches pushed by earlier tests:
  const world =
    options.world ?? (options.fresh === true ? moduleWorld() : shared)
  const exec = scriptedExec()
  const mason = fakeMason()
  const testing = fakeSpaces()
  const dev = fakeSpaces()
  const lines: string[] = []
  const cache: CacheContext = { ...world.cache(), exec: exec.exec }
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
    build: async withs =>
      await buildComposition(
        ctx,
        await resolveComposition(
          { cache, exec: exec.exec, fetchFn },
          parseWiths(withs)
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
      `edge-react-gui paul/e2eStackSwitch owner paul ${world.commits.gui}`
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
      `push --quiet origin HEAD:refs/heads/${answer.branch}`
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

  it('names a new branch with the run id, and faults when origin already has it', async () => {
    const h = harness({ fresh: true })
    h.ctx.runId = () => 'Zz9a'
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

  it('reuses the branch with complete builds over a newer one without', async () => {
    const h = harness({ fresh: true })
    h.ctx.runId = () => 'AAAA'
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
