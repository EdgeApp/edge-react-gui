import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import { BUILD_DOWNLOAD_MS } from '../../apps'
import { errorLine } from '../../errors'
import { downloadBuild } from '../../masonClient'
import { networkCode } from '../../masonOutage'
import { forgetAll, hide } from '../../redact'
import {
  answerOf,
  failingLookup,
  type FakeFault,
  type FakeMason,
  fakeMason,
  type FakeMasterOptions,
  pinOf,
  selfSignedPair,
  serveSpace,
  trust,
  WRONG_PIN
} from '../../test/fakeMason'
import { E2E_MASONFILE, OLD_MASONFILE } from '../../test/fakes'
import { claim } from '../cache'
import {
  activeRun,
  BUILD_PAGE,
  BUILDS_OUTAGE_MS,
  type BuildsClient,
  buildsClient,
  DEVELOP_APP,
  E2E_REFUSED_BRANCHES,
  e2eRequestOf,
  ensureRun,
  findCommitBuild,
  findE2eBuilds,
  formatDuration,
  type MasonBuild,
  packRecordOf,
  type PackRequest,
  packRunRequest,
  PRODUCTION_APP,
  requestPack,
  requestRun,
  requireE2eParam,
  runBuilds,
  startRun,
  type WaitContext,
  waitRun
} from './mason'
import { tarballName } from './tarball'

const KEY = 'test-mason-key-0001'
const COMMIT = 'c'.repeat(40)
const OTHER = 'd'.repeat(40)

afterEach(() => {
  forgetAll()
})

/** The builds client on a fake Mason, its outage waits only counted. */
async function client(
  fake: FakeMason,
  options: FakeMasterOptions & Partial<Timing> = {}
): Promise<BuildsClient> {
  const { sleep = async () => undefined, clock, say, ...master } = options
  return buildsClient({
    master: await fake.master({ key: KEY, retryDelays: [], ...master }),
    sleep,
    clock,
    say
  })
}

interface Timing {
  sleep: (ms: number) => Promise<void>
  clock: () => number
  say: (line: string) => void
}

/** Gives a fake's next calls these faults, in order. */
const breaking = (
  fake: FakeMason,
  ...faults: Array<FakeFault | undefined>
): void => {
  fake.fault = () => faults.shift()
}

async function waiting(
  fake: FakeMason,
  timeoutMinutes = 90
): Promise<WaitContext & { lines: string[]; pauses: number }> {
  let clock = 0
  const ctx = {
    client: await client(fake),
    lines: [] as string[],
    pauses: 0,
    say: (line: string) => ctx.lines.push(line),
    now: () => new Date(clock),
    pause: async () => {
      ctx.pauses++
      clock += 30000
    },
    timeoutMinutes
  }
  return ctx
}

describe('the builds server client', () => {
  const run = {
    project: 'edge-react-gui',
    branch: 'develop',
    commit: COMMIT,
    params: { e2e: true }
  }

  it('reaches the builds server over HTTPS with the pin, sending the bearer key', async () => {
    const fake = fakeMason()
    const mason = await client(fake)
    fake.addBuild({ branch: 'develop', commit: COMMIT, platform: 'ios' })
    const builds = await findE2eBuilds(mason, 'develop', COMMIT, PRODUCTION_APP)
    assert.equal(builds.ios?.commit, COMMIT)
    assert.equal(fake.requests[0].authorization, `Bearer ${KEY}`)
    assert.equal(hide(`key ${KEY}`), 'key <hidden>')
    const posted = await requestRun(mason, run, 'build', 'develop')
    assert.equal(posted, 'run-1')
    assert.deepEqual(fake.requests[1].body, run)
  })

  it('refuses a wrong pin before any request byte', async () => {
    const fake = fakeMason()
    const other = pinOf(selfSignedPair('other').cert)
    const mason = await client(fake, { target: { pin: other } })
    await assert.rejects(
      findE2eBuilds(mason, 'develop', COMMIT, PRODUCTION_APP),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.equal(
          error.message,
          `Mason's certificate at ${mason.url} does not match the pin of your work key (MASON_API_KEY)`
        )
        return true
      }
    )
    assert.deepEqual(fake.requests, [])
  })

  it('refuses a self-signed builds server without a pin, by CA verification, at once', async () => {
    const fake = fakeMason()
    const slept: number[] = []
    const mason = await client(fake, {
      target: { pin: undefined },
      sleep: async ms => {
        slept.push(ms)
      }
    })
    await assert.rejects(
      findE2eBuilds(mason, 'develop', COMMIT, PRODUCTION_APP),
      /self[- ]signed/i
    )
    assert.deepEqual(fake.requests, [])
    assert.deepEqual(slept, [])
  })

  it('blocks 401 or 403 naming the work key and the permission', async () => {
    const fake = fakeMason()
    fake.deny = 401
    const mason = await client(fake)
    await assert.rejects(
      findE2eBuilds(mason, 'develop', COMMIT, PRODUCTION_APP),
      /^Blocked: 127\.0\.0\.1 answered 401 to the build list: your work key \(MASON_API_KEY\) needs builds\.read \(denied\)$/
    )
    fake.deny = 403
    await assert.rejects(
      requestRun(mason, run, 'build', 'b'),
      /^Blocked: .* answered 403 to the build request: your work key \(MASON_API_KEY\) needs runs\.request/
    )
    await assert.rejects(
      waitRun(await waiting(fake), 'build', 'run-1', 'b'),
      /needs runs\.read/
    )
  })

  it('reports a failing or non-JSON answer as a harness error', async () => {
    for (const [fault, said] of [
      [
        answerOf(500, '<html>server error</html>'),
        'Mason answered 500 to the build list: <html>server error</html>'
      ],
      [answerOf(200, '<html>'), 'Mason answered the build list with no JSON']
    ] as const) {
      const fake = fakeMason()
      breaking(fake, fault)
      await assert.rejects(
        findE2eBuilds(await client(fake), 'develop', COMMIT, PRODUCTION_APP),
        { name: 'HarnessFault', message: said }
      )
    }
  })
})

describe('builds', () => {
  it('filters by commit and keeps the newest per platform', async () => {
    const fake = fakeMason()
    fake.addBuild({
      branch: 'b',
      commit: COMMIT,
      platform: 'ios',
      publishedAt: 1
    })
    const newest = fake.addBuild({
      branch: 'b',
      commit: COMMIT,
      platform: 'ios',
      publishedAt: 5
    })
    fake.addBuild({
      branch: 'b',
      commit: OTHER,
      platform: 'android',
      publishedAt: 9
    })
    fake.addBuild({
      branch: 'b',
      commit: COMMIT,
      platform: 'web',
      publishedAt: 9
    })
    fake.addBuild({
      branch: 'b',
      commit: COMMIT,
      platform: 'android',
      variant: 'maestro'
    })
    const found = await findE2eBuilds(
      await client(fake),
      'b',
      COMMIT,
      PRODUCTION_APP
    )
    assert.equal(found.ios?.id, newest.id)
    assert.equal(found.android, undefined)
    assert.match(
      fake.requests[0].path,
      /project=edge-react-gui&branch=b&variant=e2e&limit=50$/
    )
  })

  it("finds a commit's newest build of the app and platform, on any branch, from its first digits too", async () => {
    const fake = fakeMason()
    const row = { commit: COMMIT, platform: 'ios', bundleId: DEVELOP_APP }
    fake.addBuild({ ...row, branch: 'b', publishedAt: 1 })
    const newest = fake.addBuild({ ...row, branch: 'd', publishedAt: 5 })
    fake.addBuild({ ...row, branch: 'b', commit: OTHER, publishedAt: 9 })
    fake.addBuild({ ...row, branch: 'b', platform: 'android', publishedAt: 9 })
    const mason = await client(fake)
    for (const commit of [COMMIT, 'ccccccc']) {
      const found = await findCommitBuild(mason, commit, 'ios', DEVELOP_APP)
      assert.equal(found.id, newest.id)
      assert.equal(found.branch, 'd')
    }
    // Of the platform asked for, and listed once:
    assert.equal(fake.requests.length, 2)
    for (const { path } of fake.requests)
      assert.match(
        path,
        /project=edge-react-gui&platform=ios&variant=e2e&limit=500$/
      )
  })

  it('blocks on a commit with no build to install, naming it, the platform and what Mason has', async () => {
    const fake = fakeMason()
    const mason = await client(fake)
    const refusal = async (
      commit: string,
      platform: 'ios' | 'android',
      app = DEVELOP_APP
    ): Promise<string> => {
      let message = ''
      await assert.rejects(
        findCommitBuild(mason, commit, platform, app),
        (error: Error) => {
          assert.equal(error.name, 'Blocked')
          message = error.message
          return true
        }
      )
      return message
    }
    const advice =
      'Mason keeps a build two weeks. To make one, check out a branch that is on origin and whose HEAD is that commit, and run npm run -s e2e -- build'
    assert.equal(
      await refusal(COMMIT, 'ios'),
      `no e2e build of ${COMMIT} for ios: Mason has none of that commit. ${advice}`
    )
    // `build` makes the develop app unless it is told otherwise:
    assert.equal(
      await refusal(COMMIT, 'ios', PRODUCTION_APP),
      `no e2e build of ${COMMIT} for ios: Mason has none of that commit. ${advice} --production`
    )
    const row = { branch: 'b', commit: COMMIT, platform: 'ios' }
    fake.addBuild({ ...row, bundleId: DEVELOP_APP })
    assert.equal(
      await refusal(COMMIT, 'android'),
      `no e2e build of ${COMMIT} for android: Mason has one for ios. ${advice}`
    )
    fake.addBuild({ ...row, platform: 'android', bundleId: PRODUCTION_APP })
    fake.addBuild({ ...row, platform: 'android', bundleId: undefined })
    assert.match(
      await refusal(COMMIT, 'android'),
      /^no e2e build of c{40} for android of the app app\.edge\.develop: Mason has one of .*co\.edgesecure\.app.* \(add or drop --production\)$/
    )
    // Digits of several commits are refused only when the app and platform
    // asked for have several:
    const near = `${COMMIT.slice(0, 39)}d`
    fake.addBuild({ ...row, commit: near, platform: 'android' })
    fake.addBuild({ ...row, commit: near, bundleId: PRODUCTION_APP })
    const only = await findCommitBuild(mason, 'ccccccc', 'ios', DEVELOP_APP)
    assert.equal(only.commit, COMMIT)
    fake.addBuild({ ...row, commit: near, bundleId: DEVELOP_APP })
    const several = await refusal('ccccccc', 'ios')
    assert.match(
      several,
      /^ccccccc is the start of several commits with an e2e build for ios: /
    )
    assert.ok(several.includes(near) && several.includes(COMMIT), several)
  })

  it('still blocks on the commit when the look at the other platform fails', async () => {
    const reasonOf = async (fault: FakeFault, count = 0): Promise<string> => {
      const fake = fakeMason()
      for (let i = 0; i < count; ++i)
        fake.addBuild({ branch: 'b', commit: OTHER, platform: 'ios' })
      const mason = await client(fake)
      breaking(fake, undefined, ...Array(100).fill(fault))
      let reason = ''
      await assert.rejects(
        findCommitBuild(mason, COMMIT, 'ios', DEVELOP_APP),
        (error: Error) => {
          assert.equal(error.name, 'Blocked')
          reason = error.message
          return true
        }
      )
      return reason
    }
    const missing = `no e2e build of ${COMMIT} for ios`
    // Refused, gone for good, and an answer of no use:
    for (const fault of [403, 500, 502, 'drop'] as const)
      assert.ok(
        (await reasonOf(fault)).startsWith(
          `${missing}. Mason keeps a build two weeks. `
        )
      )
    assert.ok(
      (await reasonOf(500, BUILD_PAGE)).startsWith(
        `${missing}: only the newest 500 e2e builds were looked at. Mason keeps `
      )
    )
    // What is no failure of the read goes through:
    const mason = await client(fakeMason())
    let reads = 0
    const broken: BuildsClient = {
      ...mason,
      read: async (...args) => {
        if (++reads === 2) throw new TypeError('a bug')
        return await mason.read(...args)
      }
    }
    await assert.rejects(findCommitBuild(broken, COMMIT, 'ios', DEVELOP_APP), {
      name: 'TypeError',
      message: 'a bug'
    })
  })

  it('says that only the newest builds were looked at once a page is full', async () => {
    const reasonOf = async (
      builds: Array<Partial<MasonBuild> & { platform: string }>,
      full: 'ios' | 'android'
    ): Promise<string> => {
      const fake = fakeMason()
      const row = { branch: 'b', commit: OTHER, bundleId: DEVELOP_APP }
      for (const build of builds)
        fake.addBuild({ ...row, commit: COMMIT, publishedAt: 9, ...build })
      while (
        fake.builds.filter(build => build.platform === full).length < BUILD_PAGE
      )
        fake.addBuild({ ...row, platform: full, publishedAt: 5 })
      let reason = ''
      await assert.rejects(
        findCommitBuild(await client(fake), COMMIT, 'ios', DEVELOP_APP),
        (error: Error) => {
          reason = error.message
          return true
        }
      )
      return reason
    }
    const looked = 'only the newest 500 e2e builds were looked at'
    const missing = `no e2e build of ${COMMIT} for ios`
    const other = { platform: 'ios', bundleId: PRODUCTION_APP }
    assert.equal(
      await reasonOf([other], 'ios'),
      `${missing} of the app ${DEVELOP_APP}: Mason has one of ${PRODUCTION_APP} (add or drop --production); ${looked}`
    )
    const android = await reasonOf([{ platform: 'android' }], 'ios')
    assert.ok(
      android.startsWith(`${missing}: Mason has one for android; ${looked}. `),
      android
    )
    // The other platform's page is full, so Mason may have one there:
    for (const full of ['ios', 'android'] as const) {
      const none = await reasonOf([], full)
      assert.ok(
        none.startsWith(`${missing}: none was found; ${looked}. `),
        none
      )
    }
  })

  it('keeps only builds of the app asked for, never one with no recorded app', async () => {
    const fake = fakeMason()
    for (const bundleId of [undefined, '', PRODUCTION_APP])
      for (const platform of ['ios', 'android'])
        fake.addBuild({ branch: 'b', commit: COMMIT, platform, bundleId })
    // No develop build, and the unrecorded ones are not taken for one:
    assert.deepEqual(
      await findE2eBuilds(await client(fake), 'b', COMMIT, DEVELOP_APP),
      {}
    )
    const develop = fake.addBuild({
      branch: 'b',
      commit: COMMIT,
      platform: 'ios',
      bundleId: DEVELOP_APP
    })
    const found = await findE2eBuilds(
      await client(fake),
      'b',
      COMMIT,
      DEVELOP_APP
    )
    assert.equal(found.ios?.id, develop.id)
    assert.equal(found.android, undefined)
    const production = await findE2eBuilds(
      await client(fake),
      'b',
      COMMIT,
      PRODUCTION_APP
    )
    assert.equal(production.ios?.bundleId, PRODUCTION_APP)
    assert.equal(production.android?.bundleId, PRODUCTION_APP)
  })

  it("reads a run's builds, and a missing platform is a harness error", async () => {
    const fake = fakeMason()
    fake.addBuild({
      branch: 'b',
      commit: COMMIT,
      platform: 'ios',
      run: 'run-9'
    })
    fake.addBuild({
      branch: 'b',
      commit: COMMIT,
      platform: 'android',
      run: 'run-9'
    })
    fake.addBuild({
      branch: 'b',
      commit: COMMIT,
      platform: 'ios',
      run: 'run-8'
    })
    const builds = await runBuilds(await client(fake), 'run-9')
    assert.equal(builds.android.run, 'run-9')
    await assert.rejects(
      runBuilds(await client(fake), 'run-8'),
      /harness|Mason run run-8 published no android e2e build/
    )
  })
})

describe('build requests', () => {
  it("checks the GUI commit's Masonfile for the e2e param", () => {
    requireE2eParam(E2E_MASONFILE, 'paul/e2eStackSwitch')
    for (const text of [OLD_MASONFILE, undefined]) {
      assert.throws(() => {
        requireE2eParam(text, 'develop')
      }, /develop has no e2e build variant: its Masonfile declares no e2e param$/)
    }
  })

  it("reads this checkout's Masonfile as building the develop app, or production when asked", () => {
    // The runner decides the app from the Masonfile's text; this repo's own
    // Masonfile must read as the develop app's, not a pre-develop one:
    const text = readFileSync(
      join(__dirname, '..', '..', '..', '..', 'Masonfile.ts'),
      'utf8'
    )
    requireE2eParam(text, 'here')
    assert.deepEqual(e2eRequestOf(text, false, 'here'), {
      app: DEVELOP_APP,
      params: { e2e: true, production: false }
    })
    assert.deepEqual(e2eRequestOf(text, true, 'here'), {
      app: PRODUCTION_APP,
      params: { e2e: true, production: true }
    })
  })

  it("refuses the e2e variant on the branches this checkout's Masonfile refuses", async () => {
    // The runner's list must be the Masonfile's, which only a worker runs.
    // Masonfile.ts is outside this project (tsconfig.masonfile.json checks
    // it), so it is loaded by path, untyped:
    const masonfile: {
      E2E_REFUSED_BRANCHES: string[]
      refuseE2eOn: (branch: string) => void
    } = await import(join(__dirname, '..', '..', '..', '..', 'Masonfile.ts'))
    assert.deepEqual(E2E_REFUSED_BRANCHES, masonfile.E2E_REFUSED_BRANCHES)
    for (const branch of E2E_REFUSED_BRANCHES)
      assert.throws(() => {
        masonfile.refuseE2eOn(branch)
      }, new RegExp(`^Error: The e2e variant is refused on ${branch}: `))
  })

  it('blocks an unknown e2e param, and other refusals are harness errors', async () => {
    const fake = fakeMason()
    const run = {
      project: 'edge-react-gui',
      branch: 'develop',
      commit: COMMIT,
      params: { e2e: true }
    }
    fake.unknownE2e = true
    await assert.rejects(
      requestRun(await client(fake), run, 'build', 'develop'),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.match(error.message, /develop has no e2e build variant/)
        return true
      }
    )
    await assert.rejects(
      requestRun(await client(fake), run, 'pack', 'develop'),
      /Mason refused the pack request \(400\): Unknown parameter e2e/
    )
    fake.unknownE2e = false
    fake.refuse = {
      status: 400,
      error: 'No branch rule of edge-react-gui allows e2e-build_x'
    }
    await assert.rejects(
      requestRun(await client(fake), run, 'build', 'develop'),
      (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.match(error.message, /No branch rule/)
        return true
      }
    )
    // An answer with no id, or that is not JSON, is no reason to ask again:
    for (const [text, said] of [
      ['{}', /no run id/],
      ['', /with no JSON/]
    ] as const) {
      const odd = fakeMason()
      odd.fault = request =>
        request.method === 'POST' ? answerOf(202, text) : undefined
      await assert.rejects(
        startRun(await waiting(odd), run, 'build', 'develop'),
        { name: 'HarnessFault', message: said }
      )
      assert.equal(
        odd.requests.filter(item => item.method === 'POST').length,
        1
      )
    }
  })
})

describe('the wait', () => {
  it('finishes on succeeded or unstable, printing the duration', async () => {
    for (const status of ['succeeded', 'unstable']) {
      const fake = fakeMason()
      fake.pollsToFinish = 3
      fake.finishStatus = status
      const ctx = await waiting(fake)
      const id = await requestRun(
        ctx.client,
        { project: 'p', branch: 'b', commit: COMMIT, params: {} },
        'build',
        'b'
      )
      const run = await waitRun(ctx, 'build', id, 'b')
      assert.equal(run.status, status)
      assert.equal(ctx.pauses, 2)
      assert.deepEqual(ctx.lines, [`Mason run ${id} ${status} in 1m05s`])
    }
  })

  it('ends each failure status as a harness error with the run URL', async () => {
    for (const status of ['failed', 'cancelled', 'timed_out', 'interrupted']) {
      const fake = fakeMason()
      fake.finishStatus = status
      fake.finishReason = status === 'failed' ? 'stage ios failed' : undefined
      const ctx = await waiting(fake)
      const id = await requestRun(
        ctx.client,
        { project: 'p', branch: 'b', commit: COMMIT, params: {} },
        'pack',
        'b'
      )
      await assert.rejects(waitRun(ctx, 'pack', id, 'b'), (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.equal(
          error.message,
          `pack failed (Mason run ${id}): ${
            status === 'failed' ? 'stage ios failed' : status
          } ${ctx.client.url}/runs/${id}`
        )
        return true
      })
    }
  })

  it('blocks a build run that failed on the e2e param', async () => {
    const fake = fakeMason()
    fake.finishStatus = 'failed'
    fake.finishReason = 'setup failed: Unknown parameter e2e'
    const ctx = await waiting(fake)
    const id = await requestRun(
      ctx.client,
      { project: 'p', branch: 'develop', commit: COMMIT, params: {} },
      'build',
      'develop'
    )
    await assert.rejects(
      waitRun(ctx, 'build', id, 'develop'),
      /develop has no e2e build variant/
    )
  })

  it('times out, leaving the run', async () => {
    const fake = fakeMason()
    fake.pollsToFinish = 1000
    const ctx = await waiting(fake, 2)
    const id = await requestRun(
      ctx.client,
      { project: 'p', branch: 'b', commit: COMMIT, params: {} },
      'build',
      'b'
    )
    await assert.rejects(
      waitRun(ctx, 'build', id, 'b'),
      new RegExp(`build did not finish in 2 minutes \\(Mason run ${id}\\)`)
    )
    assert.equal(ctx.pauses, 4)
    assert.equal(fake.runs[0].status, 'running')
  })

  it('formats durations', () => {
    assert.equal(formatDuration(12_400), '12s')
    assert.equal(formatDuration(65_000), '1m05s')
    assert.equal(formatDuration(-5), '0s')
  })
})

describe('joining a run in flight', () => {
  const request = {
    project: 'edge-react-gui',
    branch: 'b',
    commit: COMMIT,
    params: { e2e: true }
  }

  it('joins a running run with defaulted params, or a queued one with bare params', async () => {
    const fake = fakeMason()
    const running = fake.addRun({
      branch: 'b',
      requested_commit: COMMIT,
      status: 'running',
      params: { e2e: true, maestro: false }
    })
    const ctx = await waiting(fake)
    assert.equal(await ensureRun(ctx, request, 'build', 'b'), running.id)
    assert.deepEqual(ctx.lines, [`joining Mason run ${running.id}`])
    running.status = 'succeeded'
    const queued = fake.addRun({
      branch: 'b',
      requested_commit: COMMIT,
      status: 'queued',
      params: { e2e: true }
    })
    assert.equal(await activeRun(ctx.client, request), queued.id)
    queued.status = 'succeeded'
    const byCommitSha = fake.addRun({
      branch: 'b',
      requested_commit: undefined as unknown as string,
      status: 'running'
    })
    ;(byCommitSha as any).commit_sha = COMMIT
    assert.equal(await activeRun(ctx.client, request), byCommitSha.id)
    assert.ok(fake.requests.every(item => item.method === 'GET'))
  })

  it('ignores a run with another commit or e2e false, and requests a new one', async () => {
    const fake = fakeMason()
    fake.addRun({ branch: 'b', requested_commit: OTHER, status: 'running' })
    fake.addRun({
      branch: 'b',
      requested_commit: COMMIT,
      status: 'running',
      params: { e2e: false }
    })
    fake.addRun({
      branch: 'other',
      requested_commit: COMMIT,
      status: 'running'
    })
    const ctx = await waiting(fake)
    const id = await ensureRun(ctx, request, 'build', 'b')
    assert.equal(id, 'run-4')
    assert.deepEqual(ctx.lines, [
      'requested Mason run run-4 (build edge-react-gui b)'
    ])
    const post = fake.requests.find(item => item.method === 'POST')
    assert.deepEqual(post?.body, request)
    assert.ok(!('node' in (post?.body ?? {})))
  })
})

describe('pack requests', () => {
  const pins = {
    'zcash-native': 'https://balls.edge.app/zcash-native-0.2.0-aaaaaaaa.tgz',
    'edge-sync-client':
      'https://balls.edge.app/edge-sync-client-0.2.9-bbbbbbbb.tgz'
  }
  const sorted = {
    'edge-sync-client': pins['edge-sync-client'],
    'zcash-native': pins['zcash-native']
  }
  const pinsIntegrity = {
    'zcash-native': 'sha512-zcash',
    'edge-sync-client': 'sha512-sync'
  }
  const pack: PackRequest = {
    project: 'edge-currency-accountbased',
    branch: 'paul/masonPack',
    commit: COMMIT,
    pins,
    pinsIntegrity,
    url: `https://balls.edge.app/${tarballName(
      'edge-currency-accountbased',
      '4.109.1',
      COMMIT,
      pins
    )}`,
    ref: 'paul/masonPack'
  }
  const good = {
    url: pack.url,
    sha512: 'sha512-abc',
    version: '4.109.1',
    commit: COMMIT,
    pins: sorted,
    uploaded: false
  }
  const runWith = (output: unknown): any => ({
    status: 'succeeded',
    stages: [
      { name: 'build', status: 'succeeded', output: { url: 'not this' } },
      { name: 'upload', status: 'succeeded', output }
    ]
  })

  it('requests pack true with the sorted pins and their sha512s as JSON, naming no node', async () => {
    assert.deepEqual(packRunRequest(pack), {
      project: 'edge-currency-accountbased',
      branch: 'paul/masonPack',
      commit: COMMIT,
      params: {
        pack: true,
        pins: JSON.stringify(sorted),
        pinsIntegrity: JSON.stringify({
          'edge-sync-client': 'sha512-sync',
          'zcash-native': 'sha512-zcash'
        })
      }
    })
    const fake = fakeMason()
    fake.pollsToFinish = 2
    fake.packOutput = () => good
    const ctx = await waiting(fake)
    const answer = await requestPack(ctx, pack)
    assert.equal(answer.run, 'run-1')
    assert.equal(answer.joined, false)
    assert.deepEqual(answer.record, good)
    const post = fake.requests.find(item => item.method === 'POST')
    assert.deepEqual(post?.body, packRunRequest(pack))
    assert.deepEqual(ctx.lines, [
      'requested Mason run run-1 (pack edge-currency-accountbased paul/masonPack)',
      'Mason run run-1 succeeded in 1m05s'
    ])
  })

  it('joins the same pack in flight', async () => {
    const fake = fakeMason()
    fake.packOutput = () => good
    const inFlight = fake.addRun({
      project: 'edge-currency-accountbased',
      branch: 'paul/masonPack',
      requested_commit: COMMIT,
      status: 'running',
      params: packRunRequest(pack).params
    })
    const answer = await requestPack(await waiting(fake), pack)
    assert.equal(answer.run, inFlight.id)
    assert.equal(answer.joined, true)
    assert.ok(fake.requests.every(item => item.method === 'GET'))
  })

  it("reads the upload stage's output, compares pins by content, and keeps uploaded", () => {
    assert.deepEqual(packRecordOf(runWith(good), 'r', pack), good)
    assert.deepEqual(
      packRecordOf(runWith({ ...good, pins, uploaded: true }), 'r', pack),
      { ...good, uploaded: true }
    )
  })

  it('is a harness error naming the field when the record is not the requested pack', () => {
    const cases: Array<[unknown, RegExp]> = [
      [
        undefined,
        /pack record \(the upload stage output\) is missing, expected a pack record/
      ],
      ['text', /pack record \(the upload stage output\) is "text"/],
      [
        { ...good, url: 'https://elsewhere/x.tgz' },
        /pack record url is "https:\/\/elsewhere\/x\.tgz", expected https:\/\/balls\.edge\.app\/edge-currency-accountbased-4\.109\.1-/
      ],
      [
        { ...good, commit: OTHER },
        new RegExp(`pack record commit is "${OTHER}", expected ${COMMIT}`)
      ],
      [
        { ...good, pins: {} },
        /pack record pins is \{\}, expected \{"edge-sync-client"/
      ],
      [{ ...good, pins: 'x' }, /pack record pins is "x"/],
      [
        { ...good, sha512: 'abc' },
        /pack record sha512 is "abc", expected sha512-/
      ],
      [{ ...good, sha512: undefined }, /pack record sha512 is missing/],
      [{ ...good, version: 4 }, /pack record version is 4, expected a version/]
    ]
    for (const [output, pattern] of cases) {
      assert.throws(
        () => packRecordOf(runWith(output), 'run-9', pack),
        (error: Error) => {
          assert.equal(error.name, 'HarnessFault')
          assert.match(error.message, /^Mason run run-9's pack record /)
          assert.match(error.message, pattern)
          return true
        }
      )
    }
    assert.throws(
      () => packRecordOf({ status: 'succeeded' }, 'run-9', pack),
      /the upload stage output\) is missing/
    )
  })
})

describe('the build download', () => {
  const limits = { timeoutMs: BUILD_DOWNLOAD_MS }
  const scratch = (): string =>
    mkdtempSync(join(tmpdir(), 'edge-e2e-download-'))
  /** Rejects as a harness error by name, saying `message` and no signed URL. */
  const fault = async (
    download: Promise<unknown>,
    message: RegExp
  ): Promise<void> => {
    await assert.rejects(download, (error: Error) => {
      assert.equal(error.name, 'HarnessFault')
      assert.match(error.message, message)
      assert.ok(!error.message.includes('fake-signature-0001'))
      assert.equal(errorLine(error), `harness-error: ${error.message}`)
      return true
    })
  }

  it('downloads a build: the key to the builds server only, the one redirect verified by CA, streamed to the file', async () => {
    const fake = fakeMason()
    const space = await serveSpace(path =>
      path.startsWith('/builds/') &&
      path.includes('X-Amz-Signature=fake-signature-0001')
        ? fake.buildBytes(Number(/builds\/(\d+)/.exec(path)?.[1]))
        : undefined
    )
    const distrust = trust(space.cert)
    try {
      fake.downloadRedirect = space.url
      const build = fake.addBuild({
        branch: 'develop',
        commit: COMMIT,
        platform: 'ios'
      })
      const dir = scratch()
      const master = await fake.master({ key: KEY })
      const path = join(dir, 'edge.ipa')
      const got = await downloadBuild(master, build.id, path, limits)
      assert.ok(readFileSync(path).equals(fake.buildBytes(build.id)))
      assert.equal(got.bytes, fake.buildBytes(build.id).length)
      assert.deepEqual(readdirSync(dir), ['edge.ipa'])
      assert.equal(fake.requests.slice(-1)[0].authorization, `Bearer ${KEY}`)
      assert.equal(space.requests.length, 1)
      assert.equal(space.requests[0].authorization, undefined)
      // The Space refusing the signature is said without the URL:
      fake.downloadRedirect = `${space.url}/elsewhere`
      await fault(
        downloadBuild(master, build.id, join(dir, 'third.ipa'), limits),
        /^the download of build \d+ failed: .*storage answered HTTP 403$/
      )
      // A redirect to nowhere is refused:
      breaking(fake, answerOf(302, ''))
      await fault(
        downloadBuild(master, build.id, join(dir, 'fourth.ipa'), limits),
        /redirect has no usable Location/
      )
      // And a second one is not followed:
      const { key, cert } = selfSignedPair('hop.example.test')
      const hop = createServer({ key, cert }, (req, res) => {
        res.writeHead(302, { location: `${space.url}/again` })
        res.end()
      })
      await new Promise<void>(resolve => hop.listen(0, '127.0.0.1', resolve))
      const forget = trust(cert)
      fake.downloadRedirect = `https://127.0.0.1:${
        (hop.address() as AddressInfo).port
      }`
      await fault(
        downloadBuild(master, build.id, join(dir, 'fifth.ipa'), limits),
        /storage redirects again \(HTTP 302\)$/
      )
      forget()
      hop.close()
      assert.equal(space.requests.length, 2)
      // The system's CAs alone do not know the Space's certificate:
      distrust()
      fake.downloadRedirect = space.url
      await fault(
        downloadBuild(master, build.id, join(dir, 'other.ipa'), limits),
        /^the download of build \d+ failed: .*self[- ]signed/
      )
      assert.deepEqual(readdirSync(dir), ['edge.ipa'])
    } finally {
      distrust()
      await space.close()
    }
  })

  it('downloads a build the builds server serves itself, and says each refusal', async () => {
    const fake = fakeMason()
    const build = fake.addBuild({
      branch: 'develop',
      commit: COMMIT,
      platform: 'android'
    })
    const dir = scratch()
    const master = await fake.master({ key: KEY })
    await downloadBuild(master, build.id, join(dir, 'a.apk'), limits)
    assert.ok(
      readFileSync(join(dir, 'a.apk')).equals(fake.buildBytes(build.id))
    )
    await fault(
      downloadBuild(master, 999, join(dir, 'b.apk'), limits),
      /^the builds server answered 404 to the download of build 999: No build has that id$/
    )
    breaking(fake, 500)
    await fault(
      downloadBuild(master, build.id, join(dir, 'b.apk'), limits),
      /^the download of build \d+ failed: gateway 500$/
    )
    fake.deny = 403
    await assert.rejects(
      downloadBuild(master, build.id, join(dir, 'c.apk'), limits),
      {
        name: 'Blocked',
        message:
          /answered 403 to the download of build \d+: your work key \(MASON_API_KEY\) needs builds\.read/
      }
    )
    fake.deny = undefined
    const wrong = await fake.master({
      target: { pin: WRONG_PIN }
    })
    await assert.rejects(
      downloadBuild(wrong, build.id, join(dir, 'd.apk'), limits),
      { name: 'Blocked', message: /does not match the pin/ }
    )
    assert.deepEqual(readdirSync(dir), ['a.apk'])
  })

  it(
    'breaks off a download that stalls, in its headers or its body, or that runs past its limit',
    { timeout: 10_000 },
    async () => {
      const fake = fakeMason()
      const build = fake.addBuild({
        branch: 'develop',
        commit: COMMIT,
        platform: 'ios'
      })
      const dir = scratch()
      const master = await fake.master({ key: KEY })
      breaking(fake, 'silent')
      await fault(
        downloadBuild(master, build.id, join(dir, 'a.ipa'), {
          ...limits,
          stallMs: 100
        }),
        /^the download of build \d+ failed: the download received nothing for 100ms$/
      )
      // A body that stops, and one that drips for good:
      const { key, cert } = selfSignedPair('mason.example.test')
      const server = createServer({ key, cert }, (req, res) => {
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        res.write('half a build')
        if (req.url?.includes('/2/') !== true) return
        const drip = setInterval(() => res.write('.'), 20)
        res.on('close', () => {
          clearInterval(drip)
        })
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const { port } = server.address() as AddressInfo
      const slow = await fake.master({
        target: { origin: `https://127.0.0.1:${port}`, pin: pinOf(cert) }
      })
      try {
        await fault(
          downloadBuild(slow, 1, join(dir, 'b.ipa'), {
            ...limits,
            stallMs: 300
          }),
          /received nothing for 300ms$/
        )
        await fault(
          downloadBuild(slow, 2, join(dir, 'c.ipa'), {
            timeoutMs: 400,
            stallMs: 300
          }),
          /^the download of build 2 broke off: it was not whole after 0\.4 s$/
        )
      } finally {
        slow.close()
        server.closeAllConnections()
        server.close()
      }
      assert.deepEqual(readdirSync(dir), [])
    }
  )
})

describe('riding out the builds server being away', () => {
  const run = {
    project: 'edge-react-gui',
    branch: 'b',
    commit: COMMIT,
    params: { e2e: true }
  }
  const timing = (): Timing & { slept: number[]; lines: string[] } => {
    let now = 0
    const slept: number[] = []
    const lines: string[] = []
    return {
      sleep: async ms => {
        slept.push(ms)
        now += ms
      },
      clock: () => now,
      slept,
      lines,
      say: line => lines.push(line)
    }
  }
  const posts = (fake: FakeMason): number =>
    fake.requests.filter(item => item.method === 'POST').length

  const lookups = ['ENOTFOUND', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT']
  for (const how of [...lookups, 'drop', 'silent', 502, 503, 504] as const) {
    it(`retries a poll through ${how}, backing off, and says when the builds server is back`, async () => {
      const fake = fakeMason()
      const time = timing()
      let left = 3
      const broken = (): boolean => left-- > 0
      const byLookup = lookups.includes(how as string)
      if (!byLookup)
        fake.fault = () => (broken() ? (how as FakeFault) : undefined)
      const mason = await client(fake, {
        ...time,
        limitMs: how === 'silent' ? 1000 : undefined,
        ...(byLookup ? { lookup: failingLookup(how as string, broken) } : {})
      })
      fake.addRun({
        id: 'run-7',
        branch: 'b',
        requested_commit: COMMIT,
        status: 'running'
      })
      const ctx = { ...(await waiting(fake)), client: mason }
      await waitRun(ctx, 'build', 'run-7', 'b')
      assert.deepEqual(time.slept, [2000, 4000, 8000])
      assert.equal(time.lines.length, 2)
      assert.match(
        time.lines[0],
        /^the builds server is away \(.+\) during the look at Mason run run-7; retrying for up to 5 min$/
      )
      if (how === 'silent') assert.match(time.lines[0], /\(ETIMEDOUT\)/)
      assert.equal(
        time.lines[1],
        'the builds server is back after 14s (the look at Mason run run-7)'
      )
    })
  }

  it("counts the library's own tries as one of the ride's", async () => {
    const fake = fakeMason()
    const time = timing()
    breaking(fake, 502, 502, 502, 502, 503)
    const mason = await client(fake, { ...time, retryDelays: [1, 1, 1] })
    assert.equal(await activeRun(mason, run), undefined)
    // Four tries at the gateway, the 503 the library leaves, then each list:
    assert.equal(fake.requests.length, 4 + 1 + 2)
    assert.deepEqual(time.slept, [2000, 4000])
  })

  it('says the builds server is back when it comes back with a refusal', async () => {
    const fake = fakeMason()
    const time = timing()
    breaking(fake, 502, 500)
    await assert.rejects(
      activeRun(await client(fake, time), run),
      /^HarnessFault: Mason answered 500 to the run list: gateway 500$/
    )
    assert.match(time.lines[1], /^the builds server is back after 2s/)
  })

  it('never rides a call its caller ended', { timeout: 10_000 }, async () => {
    const fake = fakeMason()
    const time = timing()
    breaking(fake, 'silent')
    const ended = new AbortController()
    const mason = await client(fake, { ...time, signal: ended.signal })
    const looking = assert.rejects(activeRun(mason, run), {
      code: 'INTERRUPTED'
    })
    setTimeout(() => {
      ended.abort()
    }, 50)
    await looking
    assert.deepEqual(time.slept, [])
  })

  it('fails a wait that stays away five minutes as a harness error naming the outage and the run', async () => {
    const time = timing()
    const fake = fakeMason()
    const mason = await client(fake, {
      ...time,
      lookup: failingLookup('ENOTFOUND', () => true)
    })
    const ctx = { ...(await waiting(fake)), client: mason }
    await assert.rejects(
      waitRun(ctx, 'build', 'run-7', 'b'),
      (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.equal(
          error.message,
          'the builds server was unreachable for 5m (ENOTFOUND) while waiting on Mason run run-7'
        )
        assert.equal(
          errorLine(error),
          'harness-error: the builds server was unreachable for 5m (ENOTFOUND) while waiting on Mason run run-7'
        )
        return true
      }
    )
    assert.equal(
      time.slept.reduce((a, b) => a + b, 0),
      BUILDS_OUTAGE_MS
    )
    assert.deepEqual(
      time.slept.slice(0, 6),
      [2000, 4000, 8000, 16000, 30000, 30000]
    )
    // A lookup outside a wait names the read:
    await assert.rejects(
      findE2eBuilds(mason, 'b', COMMIT, PRODUCTION_APP),
      /the builds server was unreachable for 5m \(ENOTFOUND\) during the build list/
    )
    assert.equal(networkCode(new Error('socket hang up')), 'ECONNRESET')
    assert.equal(
      networkCode({ cause: { cause: { code: 'EAI_AGAIN' } } }),
      'EAI_AGAIN'
    )
    assert.equal(networkCode(undefined), undefined)
  })

  it('looks for queued runs before running ones, and after a lost request joins one already finished', async () => {
    const fake = fakeMason()
    const mason = await client(fake, timing())
    assert.equal(await activeRun(mason, run), undefined)
    assert.deepEqual(
      fake.requests.map(item => /status=(\w+)/.exec(item.path)?.[1]),
      ['queued', 'running']
    )
    // Finished between the lost answer and the look: joined, not requested again.
    const done = fake.addRun({
      branch: 'b',
      requested_commit: COMMIT,
      status: 'succeeded',
      params: { e2e: true }
    })
    assert.equal(await activeRun(mason, run), undefined)
    assert.equal(await activeRun(mason, run, { finished: true }), done.id)
    // No run in flight; the finished one is the request the builds server already took:
    fake.fault = request => (request.method === 'POST' ? 'drop' : undefined)
    const answer = await startRun(await waiting(fake), run, 'build', 'b')
    assert.deepEqual(answer, { id: done.id, joined: true })
    assert.equal(posts(fake), 1)
  })

  for (const how of ['lose', 'silent'] as const)
    it(`never sends a run request twice: after its answer was ${
      how === 'lose' ? 'lost' : 'past the time limit'
    } it looks for the run first`, async () => {
      const fake = fakeMason()
      const ctx = await waiting(fake)
      // The library's own retries are there, and leave a sent request alone:
      ctx.client = await client(fake, {
        retryDelays: [1, 1, 1],
        ...(how === 'silent' ? { limitMs: 1000 } : {})
      })
      fake.fault = request => {
        if (request.method !== 'POST') return undefined
        // Taken by the builds server either way:
        if (how === 'silent')
          fake.addRun({
            branch: 'b',
            requested_commit: COMMIT,
            status: 'queued',
            params: run.params
          })
        return how
      }
      const answer = await startRun(ctx, run, 'build', 'b')
      assert.deepEqual(answer, { id: 'run-1', joined: true })
      assert.equal(posts(fake), 1)
      assert.equal(fake.runs.length, 1)
      assert.ok(
        ctx.lines.some(line =>
          /^the build request failed on the network \((ECONNRESET|ETIMEDOUT)\); looking for it on the builds server before asking again$/.test(
            line
          )
        ),
        ctx.lines.join('\n')
      )
    })

  it('asks once more when the look finds no run, under the same request id', async () => {
    const fake = fakeMason()
    let left = 1
    const ids: Array<string | undefined> = []
    fake.fault = request => {
      if (request.method !== 'POST') return undefined
      ids.push(request.headers['x-maestro-request-id'])
      return left-- > 0 ? 'drop' : undefined
    }
    const ctx = await waiting(fake)
    assert.deepEqual(await startRun(ctx, run, 'build', 'b'), {
      id: 'run-1',
      joined: false
    })
    assert.equal(fake.runs.length, 1)
    assert.equal(ids.length, 2)
    assert.ok(ids[0] != null)
    assert.equal(ids[0], ids[1])
  })

  it('cannot tell a run Mason took and has not listed yet, so the same build is then asked for twice', async () => {
    // Mason lists a requested run only once its fetch of the repository ends,
    // and does not know a repeated request id. This is the window startRun's
    // comment names: the two runs are of one commit and its params.
    const fake = fakeMason()
    let late: (() => void) | undefined
    fake.fault = request => {
      if (request.method !== 'POST' || late != null) return undefined
      late = () =>
        fake.addRun({
          branch: 'b',
          requested_commit: COMMIT,
          status: 'queued',
          params: run.params
        })
      return 'drop'
    }
    const ctx = await waiting(fake)
    const first = await startRun(ctx, run, 'build', 'b')
    assert.equal(first.joined, false)
    late?.()
    assert.equal(fake.runs.length, 2)
    assert.deepEqual(
      fake.runs.map(({ requested_commit: commit, params }) => ({
        commit,
        params
      })),
      [
        { commit: COMMIT, params: run.params },
        { commit: COMMIT, params: run.params }
      ]
    )
    // Once listed it is joined, and no third is asked for:
    const second = await startRun(ctx, run, 'build', 'b')
    assert.equal(second.joined, true)
    assert.equal(posts(fake), 2)
  })

  it('asks for no second run after an answer, whatever it says', async () => {
    for (const status of [400, 500, 502, 503, 504]) {
      const fake = fakeMason()
      // A refusal whose words are those of a lost connection, too:
      breaking(
        fake,
        undefined,
        undefined,
        answerOf(status, '{"error":"fetch failed: no response within 5ms"}')
      )
      await assert.rejects(
        startRun(await waiting(fake), run, 'build', 'b'),
        new RegExp(
          `^HarnessFault: Mason refused the build request \\(${status}\\)`
        )
      )
      assert.equal(posts(fake), 1)
    }
  })
})

describe("a claim's refused key", () => {
  it("takes a refused key for this run's own failure, which a claim does not pass on", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-claim-'))
    const fake = fakeMason()
    fake.deny = 401
    const refusing = await client(fake)
    await assert.rejects(
      claim(
        {
          dir,
          exec: async () => ({ code: 0, stdout: '', stderr: '' }),
          say: () => {}
        },
        'composition',
        { label: 'composition', step: 'its build request', waitMs: 1000 },
        async () =>
          await refusing.read(
            'the run list',
            'runs.read',
            async master => await master.runs.list()
          )
      ),
      /answered 401 to the run list: .* needs runs\.read/
    )
    assert.equal(
      existsSync(join(dir, 'claims', 'composition', 'failed.json')),
      false
    )
  })
})
