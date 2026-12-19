import assert from 'node:assert/strict'
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:https'
import { createServer as createTcpServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import { errorLine } from '../../errors'
import { networkCode } from '../../masonOutage'
import { forgetAll, hide } from '../../redact'
import {
  type FakeMason,
  fakeMason,
  selfSignedPair,
  serveSpace,
  TEST_MASON_URL,
  testTarget
} from '../../test/fakeMason'
import { E2E_MASONFILE, OLD_MASONFILE } from '../../test/fakes'
import { claim } from '../cache'
import {
  activeRun,
  BUILDS_OUTAGE_MS,
  DEVELOP_APP,
  downloadTo,
  E2E_REFUSED_BRANCHES,
  e2eRequestOf,
  ensureRun,
  findE2eBuilds,
  formatDuration,
  httpsTransport,
  MASON_IDLE_MS,
  type MasonClient,
  masonClient,
  type MasonHttpRequest,
  packRecordOf,
  type PackRequest,
  packRunRequest,
  PIN_MISMATCH,
  PRODUCTION_APP,
  requestPack,
  requestRun,
  requireE2eParam,
  runBuilds,
  spkiPin,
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

function client(fake: FakeMason): MasonClient {
  return masonClient({
    target: testTarget({ key: KEY }),
    request: fake.transport
  })
}

function waiting(
  fake: FakeMason,
  timeoutMinutes = 90
): WaitContext & { lines: string[]; pauses: number } {
  let clock = 0
  const ctx = {
    client: client(fake),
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
  let close: (() => Promise<void>) | undefined
  afterEach(async () => {
    await close?.()
    close = undefined
  })

  it('reaches the builds server over HTTPS with the pin, sending the bearer key', async () => {
    const fake = fakeMason()
    const served = await fake.serve()
    close = served.close
    const mason = masonClient({
      target: testTarget({ origin: served.url, pin: served.pin, key: KEY })
    })
    fake.addBuild({ branch: 'develop', commit: COMMIT, platform: 'ios' })
    const builds = await findE2eBuilds(mason, 'develop', COMMIT, PRODUCTION_APP)
    assert.equal(builds.ios?.commit, COMMIT)
    assert.equal(fake.requests[0].authorization, `Bearer ${KEY}`)
    assert.equal(hide(`key ${KEY}`), 'key <hidden>')
    const posted = await requestRun(
      mason,
      {
        project: 'edge-react-gui',
        branch: 'develop',
        commit: COMMIT,
        params: { e2e: true }
      },
      'build',
      'develop'
    )
    assert.equal(posted, 'run-1')
    assert.deepEqual(fake.requests[1].body, {
      project: 'edge-react-gui',
      branch: 'develop',
      commit: COMMIT,
      params: { e2e: true }
    })
  })

  it('refuses a wrong pin before any request byte', async () => {
    const fake = fakeMason()
    const served = await fake.serve()
    close = served.close
    const other = spkiPin(Buffer.from(selfSignedPair('other').cert))
    const mason = masonClient({
      target: testTarget({ origin: served.url, pin: other, key: KEY })
    })
    await assert.rejects(
      findE2eBuilds(mason, 'develop', COMMIT, PRODUCTION_APP),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.equal(
          error.message,
          `Mason's certificate at ${served.url} does not match the pin of your work key (MASON_API_KEY)`
        )
        return true
      }
    )
    assert.deepEqual(fake.requests, [])
  })

  it('refuses a self-signed the builds server without a pin, by CA verification', async () => {
    const fake = fakeMason()
    const served = await fake.serve()
    close = served.close
    const mason = masonClient({
      target: testTarget({ origin: served.url, key: KEY })
    })
    await assert.rejects(
      findE2eBuilds(mason, 'develop', COMMIT, PRODUCTION_APP),
      /self[- ]signed/i
    )
    assert.deepEqual(fake.requests, [])
  })

  it('blocks 401 or 403 naming the work key and the permission', async () => {
    const fake = fakeMason()
    fake.deny = 401
    await assert.rejects(
      findE2eBuilds(client(fake), 'develop', COMMIT, PRODUCTION_APP),
      /Mason answered 401 to GET \/api\/v2\/builds: your work key \(MASON_API_KEY\) needs builds\.read/
    )
    fake.deny = 403
    await assert.rejects(
      requestRun(
        client(fake),
        { project: 'p', branch: 'b', commit: COMMIT, params: {} },
        'build',
        'b'
      ),
      /answered 403 to POST \/api\/v2\/runs: your work key \(MASON_API_KEY\) needs runs\.request/
    )
    await assert.rejects(
      waitRun(waiting(fake), 'build', 'run-1', 'b'),
      /needs runs\.read/
    )
  })

  it('reports a failing or non-JSON answer as a harness error', async () => {
    const mason = masonClient({
      target: testTarget({ key: KEY }),
      request: async () => ({
        status: 500,
        headers: {},
        body: Buffer.from('<html>server error</html>')
      })
    })
    await assert.rejects(
      findE2eBuilds(mason, 'develop', COMMIT, PRODUCTION_APP),
      (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.match(
          error.message,
          /Mason answered 500 to GET .*<html>server error<\/html>/
        )
        return true
      }
    )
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
    const found = await findE2eBuilds(client(fake), 'b', COMMIT, PRODUCTION_APP)
    assert.equal(found.ios?.id, newest.id)
    assert.equal(found.android, undefined)
    assert.match(
      fake.requests[0].path,
      /project=edge-react-gui&branch=b&variant=e2e&limit=50$/
    )
  })

  it('keeps only builds of the app asked for, never one with no recorded app', async () => {
    const fake = fakeMason()
    for (const bundleId of [undefined, '', PRODUCTION_APP])
      for (const platform of ['ios', 'android'])
        fake.addBuild({ branch: 'b', commit: COMMIT, platform, bundleId })
    // No develop build, and the unrecorded ones are not taken for one:
    assert.deepEqual(
      await findE2eBuilds(client(fake), 'b', COMMIT, DEVELOP_APP),
      {}
    )
    const develop = fake.addBuild({
      branch: 'b',
      commit: COMMIT,
      platform: 'ios',
      bundleId: DEVELOP_APP
    })
    const found = await findE2eBuilds(client(fake), 'b', COMMIT, DEVELOP_APP)
    assert.equal(found.ios?.id, develop.id)
    assert.equal(found.android, undefined)
    const production = await findE2eBuilds(
      client(fake),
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
    const builds = await runBuilds(client(fake), 'run-9')
    assert.equal(builds.android.run, 'run-9')
    await assert.rejects(
      runBuilds(client(fake), 'run-8'),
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
      requestRun(client(fake), run, 'build', 'develop'),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.match(error.message, /develop has no e2e build variant/)
        return true
      }
    )
    await assert.rejects(
      requestRun(client(fake), run, 'pack', 'develop'),
      /Mason refused the pack request \(400\): Unknown parameter e2e/
    )
    fake.unknownE2e = false
    fake.refuse = {
      status: 400,
      error: 'No branch rule of edge-react-gui allows e2e-build_x'
    }
    await assert.rejects(
      requestRun(client(fake), run, 'build', 'develop'),
      (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.match(error.message, /No branch rule/)
        return true
      }
    )
    const noId = masonClient({
      target: testTarget({ key: KEY }),
      request: async () => ({
        status: 202,
        headers: {},
        body: Buffer.alloc(0)
      })
    })
    await assert.rejects(requestRun(noId, run, 'build', 'develop'), /no run id/)
  })
})

describe('the wait', () => {
  it('finishes on succeeded or unstable, printing the duration', async () => {
    for (const status of ['succeeded', 'unstable']) {
      const fake = fakeMason()
      fake.pollsToFinish = 3
      fake.finishStatus = status
      const ctx = waiting(fake)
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
      const ctx = waiting(fake)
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
          } ${TEST_MASON_URL}/runs/${id}`
        )
        return true
      })
    }
  })

  it('blocks a build run that failed on the e2e param', async () => {
    const fake = fakeMason()
    fake.finishStatus = 'failed'
    fake.finishReason = 'setup failed: Unknown parameter e2e'
    const ctx = waiting(fake)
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
    const ctx = waiting(fake, 2)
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
    const ctx = waiting(fake)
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
    const ctx = waiting(fake)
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
    const ctx = waiting(fake)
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
    const answer = await requestPack(waiting(fake), pack)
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

describe('the transport and the build download', () => {
  it('answers a binary body byte for byte, with its headers', async () => {
    const fake = fakeMason()
    const served = await fake.serve()
    try {
      fake.addBuild({ branch: 'develop', commit: COMMIT, platform: 'ios' })
      const id = fake.builds[0].id
      const answer = await httpsTransport({
        method: 'GET',
        url: new URL(`${served.url}/api/v2/builds/${id}/download`),
        headers: { authorization: `Bearer ${KEY}` },
        pin: served.pin
      })
      assert.equal(answer.status, 200)
      assert.equal(answer.headers['content-type'], 'application/octet-stream')
      assert.ok(Buffer.isBuffer(answer.body))
      assert.ok(answer.body.equals(fake.buildBytes(id)))
      // A binary body goes up as it is:
      const bytes = Buffer.from([0, 255, 1, 254, 10, 13])
      const echoed = await httpsTransport({
        method: 'POST',
        url: new URL(`${served.url}/api/v2/runs`),
        headers: {
          authorization: `Bearer ${KEY}`,
          'content-type': 'application/json'
        },
        body: Buffer.from(
          JSON.stringify({
            project: 'p',
            branch: 'b',
            commit: COMMIT,
            params: { raw: bytes.toString('base64') }
          })
        ),
        pin: served.pin
      })
      assert.equal(echoed.status, 202)
      assert.equal(
        fake.requests.slice(-1)[0].body.params.raw,
        bytes.toString('base64')
      )
    } finally {
      await served.close()
    }
  })

  it('downloads a build: the key to the builds server only, the one redirect verified by CA, streamed to the file', async () => {
    const fake = fakeMason()
    const served = await fake.serve()
    const space = await serveSpace(path =>
      path.startsWith('/builds/') &&
      path.includes('X-Amz-Signature=fake-signature-0001')
        ? fake.buildBytes(Number(/builds\/(\d+)/.exec(path)?.[1]))
        : undefined
    )
    try {
      fake.downloadRedirect = space.url
      const build = fake.addBuild({
        branch: 'develop',
        commit: COMMIT,
        platform: 'ios'
      })
      const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-download-'))
      const path = join(dir, 'edge.ipa')
      const answer = await downloadTo({
        url: new URL(`${served.url}/api/v2/builds/${build.id}/download`),
        key: KEY,
        pin: served.pin,
        path,
        ca: space.ca
      })
      assert.ok(readFileSync(path).equals(fake.buildBytes(build.id)))
      assert.equal(answer.bytes, fake.buildBytes(build.id).length)
      assert.equal(existsSync(`${path}.part`), false)
      assert.equal(fake.requests.slice(-1)[0].authorization, `Bearer ${KEY}`)
      assert.equal(space.requests.length, 1)
      assert.equal(space.requests[0].authorization, undefined)
      // The system CAs do not know the Space's certificate: refused, URL unsaid.
      await assert.rejects(
        downloadTo({
          url: new URL(`${served.url}/api/v2/builds/${build.id}/download`),
          key: KEY,
          pin: served.pin,
          path: join(dir, 'other.ipa')
        }),
        (error: Error) => {
          assert.equal(error.name, 'HarnessFault')
          assert.match(
            error.message,
            /the signed storage of the download of \/api\/v2\/builds\/\d+\/download failed/
          )
          assert.equal(error.message.includes('fake-signature-0001'), false)
          assert.equal(error.message.includes(space.url), false)
          return true
        }
      )
      assert.equal(existsSync(join(dir, 'other.ipa')), false)
      // The Space refusing the signature is said without the URL:
      fake.downloadRedirect = `${space.url}/elsewhere`
      await assert.rejects(
        downloadTo({
          url: new URL(`${served.url}/api/v2/builds/${build.id}/download`),
          key: KEY,
          pin: served.pin,
          path: join(dir, 'third.ipa'),
          ca: space.ca
        }),
        (error: Error) => {
          assert.match(
            error.message,
            /the signed storage answered 403 to the download/
          )
          assert.equal(error.message.includes('fake-signature-0001'), false)
          return true
        }
      )
    } finally {
      await served.close()
      await space.close()
    }
  })

  it('downloads a build the builds server serves itself, and says each refusal', async () => {
    const fake = fakeMason()
    const served = await fake.serve()
    try {
      const build = fake.addBuild({
        branch: 'develop',
        commit: COMMIT,
        platform: 'android'
      })
      const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-download-'))
      const url = new URL(`${served.url}/api/v2/builds/${build.id}/download`)
      await downloadTo({
        url,
        key: KEY,
        pin: served.pin,
        path: join(dir, 'a.apk')
      })
      assert.ok(
        readFileSync(join(dir, 'a.apk')).equals(fake.buildBytes(build.id))
      )
      await assert.rejects(
        downloadTo({
          url: new URL(`${served.url}/api/v2/builds/999/download`),
          key: KEY,
          pin: served.pin,
          path: join(dir, 'b.apk')
        }),
        /the builds server answered 404 to the download of \/api\/v2\/builds\/999\/download: No build has that id/
      )
      fake.deny = 403
      await assert.rejects(
        downloadTo({
          url,
          key: KEY,
          pin: served.pin,
          path: join(dir, 'c.apk'),
          keyName: 'your work key (MASON_API_KEY)'
        }),
        (error: Error) => {
          assert.equal(error.name, 'Blocked')
          assert.match(
            error.message,
            /Mason answered 403 to the download of .*: your work key \(MASON_API_KEY\) needs builds\.read/
          )
          return true
        }
      )
      fake.deny = undefined
      await assert.rejects(
        downloadTo({
          url,
          key: KEY,
          pin: 'sha256//AAAA',
          path: join(dir, 'd.apk')
        }),
        new RegExp(PIN_MISMATCH.replace(/\./g, '\\.'))
      )
    } finally {
      await served.close()
    }
  })

  it(
    'writes the part file it is given, and breaks off a download that stalls anywhere, an error answer included',
    { timeout: 10_000 },
    async () => {
      // The idle time of the cases whose body stalls. It bounds the
      // handshake and the headers too, so it is one a loaded machine's
      // handshake fits in (only the body can use it up), and under the 3 s
      // after which the error answer's server lets go:
      const BODY_IDLE_MS = 1000
      const { key, cert } = selfSignedPair('mason.example.test')
      const server = createServer({ key, cert }, (req, res) => {
        // No headers, ever:
        if (req.url === '/silent') return
        if (req.url === '/hop') {
          res.writeHead(302, {
            location: `https://127.0.0.1:${
              (server.address() as any).port
            }/silent`
          })
          res.end()
          return
        }
        if (req.url === '/refusal') {
          // An error answer whose body stalls (let go after 3 s, so a read
          // with no bound fails the test rather than hanging it):
          res.writeHead(500, { 'content-type': 'application/json' })
          res.write('{"error":"half')
          setTimeout(() => res.socket?.destroy(), 3000).unref()
          return
        }
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        if (req.url === '/whole') res.end('whole build')
        // Else one chunk, then nothing:
        else res.write('half a build')
      })
      // A host that takes the connection and never starts the handshake:
      const muted: Array<{ destroy: () => void }> = []
      const mute = createTcpServer(socket => muted.push(socket))
      await new Promise<void>(resolve => mute.listen(0, '127.0.0.1', resolve))
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const base = `https://127.0.0.1:${(server.address() as any).port}`
      const pin = spkiPin(Buffer.from(cert))
      const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-download-'))
      try {
        const path = join(dir, 'whole.ipa')
        const part = join(dir, 'whole.ipa.run-1.part')
        await downloadTo({
          url: new URL(`${base}/whole`),
          key: KEY,
          pin,
          path,
          part
        })
        assert.deepEqual(readdirSync(dir), ['whole.ipa'])
        assert.equal(readFileSync(path, 'utf8'), 'whole build')
        // A body that stalls after its headers, a 200's and an error's:
        await assert.rejects(
          downloadTo({
            url: new URL(`${base}/stall`),
            key: KEY,
            pin,
            path: join(dir, 'stalled.ipa'),
            part: join(dir, 'stalled.ipa.run-1.part'),
            idleMs: BODY_IDLE_MS
          }),
          /the download of \/stall broke off: nothing arrived for 1 s/
        )
        const refused = Date.now()
        await assert.rejects(
          downloadTo({
            url: new URL(`${base}/refusal`),
            key: KEY,
            pin,
            path: join(dir, 'refused.ipa'),
            idleMs: BODY_IDLE_MS
          }),
          (error: Error) => {
            assert.equal(
              error.message,
              'the builds server answered 500 to the download of /refusal: its body broke off (no answer for 1 s)'
            )
            return true
          }
        )
        assert.ok(Date.now() - refused < 3000)
        // Before the body: the handshake, the builds server's headers and
        // the signed storage's:
        const stalls = [
          `https://127.0.0.1:${(mute.address() as any).port}/handshake`,
          `${base}/silent`,
          `${base}/hop`
        ]
        for (const url of stalls) {
          const started = Date.now()
          await assert.rejects(
            downloadTo({
              url: new URL(url),
              key: KEY,
              pin,
              path: join(dir, 'never.ipa'),
              ca: cert,
              idleMs: 100
            }),
            /no answer for 0\.1 s/,
            url
          )
          assert.ok(Date.now() - started < 3000, url)
        }
        assert.deepEqual(readdirSync(dir), ['whole.ipa'])
      } finally {
        for (const socket of muted) socket.destroy()
        await new Promise<void>(resolve =>
          mute.close(() => {
            resolve()
          })
        )
        server.closeAllConnections()
        await new Promise<void>(resolve =>
          server.close(() => {
            resolve()
          })
        )
      }
    }
  )

  it(
    'breaks off a body still arriving past its timeoutMs',
    { timeout: 10_000 },
    async () => {
      const { key, cert } = selfSignedPair('mason.example.test')
      // A body that never stalls: a byte every 20 ms, for 3 s at most.
      const server = createServer({ key, cert }, (req, res) => {
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        const drip = setInterval(() => res.write('.'), 20)
        setTimeout(() => {
          clearInterval(drip)
          res.end()
        }, 3000).unref()
        res.on('close', () => {
          clearInterval(drip)
        })
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const base = `https://127.0.0.1:${(server.address() as any).port}`
      const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-download-'))
      try {
        const started = Date.now()
        await assert.rejects(
          downloadTo({
            url: new URL(`${base}/trickle`),
            key: KEY,
            pin: spkiPin(Buffer.from(cert)),
            path: join(dir, 'trickled.ipa'),
            idleMs: 1000,
            timeoutMs: 300
          }),
          /^HarnessFault: the download of \/trickle broke off: it was still arriving after 0\.3 s$/
        )
        assert.ok(Date.now() - started < 3000)
        assert.deepEqual(readdirSync(dir), [])
      } finally {
        server.closeAllConnections()
        await new Promise<void>(resolve =>
          server.close(() => {
            resolve()
          })
        )
      }
    }
  )

  it('refuses a redirect with no location, and a second redirect', async () => {
    const { key, cert } = selfSignedPair('mason.example.test')
    let hop = 0
    const server = createServer({ key, cert }, (req, res) => {
      if (req.url === '/none') {
        res.writeHead(302)
        res.end()
        return
      }
      hop++
      res.writeHead(302, {
        location: `https://127.0.0.1:${(server.address() as any).port}/again`
      })
      res.end()
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const base = `https://127.0.0.1:${(server.address() as any).port}`
    const pin = spkiPin(Buffer.from(cert))
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-download-'))
    try {
      await assert.rejects(
        downloadTo({
          url: new URL(`${base}/none`),
          key: KEY,
          pin,
          path: join(dir, 'x')
        }),
        /redirected the download of \/none to no location/
      )
      await assert.rejects(
        downloadTo({
          url: new URL(`${base}/first`),
          key: KEY,
          pin,
          path: join(dir, 'y'),
          ca: cert
        }),
        /answered 302 to the download of \/first \(a second redirect is not followed\)/
      )
      assert.equal(hop, 2)
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve =>
        server.close(() => {
          resolve()
        })
      )
    }
  })
})

describe('a file body on a failed request', () => {
  it('destroys the read stream when the request errors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-body-'))
    const file = join(dir, 'app.ipa')
    writeFileSync(file, Buffer.alloc(1 << 20, 1))
    const body = createReadStream(file)
    // A port nothing listens on: the request fails before it sends a byte.
    const closed = createServer()
    await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve))
    const port = (closed.address() as any).port
    await new Promise<void>(resolve =>
      closed.close(() => {
        resolve()
      })
    )
    await assert.rejects(
      httpsTransport({
        method: 'PUT',
        url: new URL(`https://127.0.0.1:${port}/blob`),
        headers: {},
        body
      }),
      /ECONNREFUSED/
    )
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(body.destroyed, true)
  })
})

describe('riding out the builds server being away', () => {
  const timing = (): {
    sleep: (ms: number) => Promise<void>
    clock: () => number
    slept: number[]
    lines: string[]
    say: (line: string) => void
  } => {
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
  const failing = (code: string): Error =>
    Object.assign(new Error(`getaddrinfo ${code} mason.example.test`), {
      code
    })

  for (const how of [
    'ENOTFOUND',
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'fetch failed',
    '502',
    '503',
    '504'
  ]) {
    it(`retries a poll through ${how}, backing off, and says when the builds server is back`, async () => {
      const fake = fakeMason()
      const time = timing()
      let left = 3
      const mason = masonClient({
        target: testTarget({ key: KEY }),
        ...time,
        request: async request => {
          if (left-- > 0) {
            if (/^\d+$/.test(how))
              return {
                status: Number(how),
                headers: {},
                body: Buffer.from('gateway')
              }
            if (how === 'fetch failed')
              throw Object.assign(new TypeError('fetch failed'), {
                cause: { code: 'UND_ERR_SOCKET' }
              })
            throw failing(how)
          }
          return await fake.transport(request)
        }
      })
      fake.addRun({
        id: 'run-7',
        branch: 'b',
        requested_commit: COMMIT,
        status: 'running'
      } as any)
      const ctx = { ...waiting(fake), client: mason }
      await waitRun(ctx, 'build', 'run-7', 'b')
      assert.deepEqual(time.slept, [2000, 4000, 8000])
      assert.equal(time.lines.length, 2)
      assert.match(
        time.lines[0],
        /^the builds server is away \(.+\) during GET \/api\/v2\/runs\/run-7; retrying for up to 5 min$/
      )
      assert.match(
        time.lines[1],
        /^the builds server is back after 14s \(GET \/api\/v2\/runs\/run-7\)$/
      )
    })
  }

  it('fails a wait that stays away five minutes as a harness error naming the outage and the run', async () => {
    const time = timing()
    const mason = masonClient({
      target: testTarget({ key: KEY }),
      ...time,
      request: async () => {
        throw failing('ENOTFOUND')
      }
    })
    const ctx = { ...waiting(fakeMason()), client: mason }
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
      /^BuildsOutage|the builds server was unreachable for 5m \(ENOTFOUND\) during GET \/api\/v2\/builds/
    )
    // Any other error is thrown at once:
    const broken = masonClient({
      target: testTarget({ key: KEY }),
      ...timing(),
      request: async () => {
        throw new Error('certificate expired')
      }
    })
    await assert.rejects(
      findE2eBuilds(broken, 'b', COMMIT, PRODUCTION_APP),
      /certificate expired/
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
    const seen: string[] = []
    const mason = masonClient({
      target: testTarget({ key: KEY }),
      ...timing(),
      request: async request => {
        seen.push(String(request.url.searchParams.get('status')))
        return await fake.transport(request)
      }
    })
    const run = {
      project: 'edge-react-gui',
      branch: 'b',
      commit: COMMIT,
      params: { e2e: true }
    }
    assert.equal(await activeRun(mason, run), undefined)
    assert.deepEqual(seen, ['queued', 'running'])
    // Finished between the lost answer and the look: joined, not requested again.
    const done = fake.addRun({
      branch: 'b',
      requested_commit: COMMIT,
      status: 'succeeded',
      params: { e2e: true }
    })
    assert.equal(await activeRun(mason, run), undefined)
    assert.equal(await activeRun(mason, run, { finished: true }), done.id)
    let posts = 0
    const lost = masonClient({
      target: testTarget({ key: KEY }),
      ...timing(),
      request: async request => {
        if (request.method === 'POST') {
          posts++
          throw Object.assign(new Error('read ECONNRESET'), {
            code: 'ECONNRESET'
          })
        }
        return await fake.transport(request)
      }
    })
    // No run in flight; the finished one is the request the builds server already took:
    const answer = await startRun(
      { ...waiting(fake), client: lost },
      run,
      'build',
      'b'
    )
    assert.deepEqual(answer, { id: done.id, joined: true })
    assert.equal(posts, 1)
  })

  it('never sends a run request twice: after a network failure it looks for the run first', async () => {
    const fake = fakeMason()
    const time = timing()
    let posts = 0
    const mason = masonClient({
      target: testTarget({ key: KEY }),
      ...time,
      request: async request => {
        if (request.method === 'POST') {
          posts++
          // Taken by the builds server, but the answer is lost:
          await fake.transport(request)
          throw failing('ECONNRESET')
        }
        return await fake.transport(request)
      }
    })
    const ctx = { ...waiting(fake), client: mason }
    const run = {
      project: 'edge-react-gui',
      branch: 'b',
      commit: COMMIT,
      params: { e2e: true }
    }
    const answer = await startRun(ctx, run, 'build', 'b')
    assert.deepEqual(answer, { id: 'run-1', joined: true })
    assert.equal(posts, 1)
    assert.ok(
      ctx.lines.some(line =>
        line.includes(
          'the build request failed on the network (ECONNRESET); looking for it on the builds server before asking again'
        )
      )
    )
    // Not taken: asked once more.
    const lost = fakeMason()
    let tries = 0
    const again = masonClient({
      target: testTarget({ key: KEY }),
      ...timing(),
      request: async request => {
        if (request.method === 'POST' && tries++ === 0)
          throw failing('ECONNREFUSED')
        return await lost.transport(request)
      }
    })
    assert.deepEqual(
      await startRun({ ...waiting(lost), client: again }, run, 'build', 'b'),
      { id: 'run-1', joined: false }
    )
    assert.equal(lost.runs.length, 1)
    // A refusal is not a network failure: thrown as it is.
    lost.refuse = { status: 400, error: 'bad params' }
    await assert.rejects(
      startRun(
        { ...waiting(lost), client: again },
        { ...run, branch: 'c' },
        'build',
        'c'
      ),
      /refused the build request \(400\)/
    )
  })
})

describe('a builds server that never answers', () => {
  const listening = async (server: Server): Promise<number> => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    return (server.address() as any).port
  }
  const closing = async (server: Server): Promise<void> => {
    await new Promise<void>(resolve =>
      server.close(() => {
        resolve()
      })
    )
  }

  it(
    'fails a call past its idle time, from the connect to the headers',
    { timeout: 10_000 },
    async () => {
      const { key, cert } = selfSignedPair('mason.example.test')
      const pin = spkiPin(Buffer.from(cert))
      const sockets: Array<{ destroy: () => void }> = []
      // Takes the request and never answers it:
      const silent = createServer({ key, cert }, () => {})
      silent.on('connection', socket => sockets.push(socket))
      // Takes the connection and never starts the handshake:
      const mute = createTcpServer(socket => sockets.push(socket))
      try {
        const silentPort = await listening(silent)
        const mutePort = await listening(mute)
        for (const port of [silentPort, mutePort]) {
          const started = Date.now()
          await assert.rejects(
            httpsTransport({
              method: 'GET',
              url: new URL(`https://127.0.0.1:${port}/api/v2/runs`),
              headers: {},
              pin,
              idleMs: 100
            }),
            (error: NodeJS.ErrnoException) => {
              assert.equal(error.code, 'ETIMEDOUT')
              assert.equal(error.message, 'no answer for 0.1 s')
              return true
            }
          )
          assert.ok(Date.now() - started < 3000)
        }
      } finally {
        for (const socket of sockets) socket.destroy()
        await closing(silent)
        await closing(mute)
      }
    }
  )

  it(
    'fails a call whose body stalls after its headers, past its idle time',
    { timeout: 10_000 },
    async () => {
      const { key, cert } = selfSignedPair('mason.example.test')
      const pin = spkiPin(Buffer.from(cert))
      // The headers and the start of the body, then nothing:
      const stalling = createServer({ key, cert }, (req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.write('{"rows": [')
      })
      // A call with no bound on its body would wait for good; the server
      // lets go after 3 s, so such a call fails this test instead:
      const cutoff = setTimeout(() => {
        stalling.closeAllConnections()
      }, 3000)
      try {
        const port = await listening(stalling)
        const started = Date.now()
        await assert.rejects(
          httpsTransport({
            method: 'GET',
            url: new URL(`https://127.0.0.1:${port}/api/v2/runs`),
            headers: {},
            pin,
            idleMs: 100
          }),
          (error: NodeJS.ErrnoException) => {
            assert.equal(error.code, 'ETIMEDOUT')
            assert.equal(error.message, 'no answer for 0.1 s')
            return true
          }
        )
        assert.ok(Date.now() - started < 3000)
      } finally {
        clearTimeout(cutoff)
        stalling.closeAllConnections()
        await closing(stalling)
      }
    }
  )

  it('gives every builds server call an idle time', async () => {
    const seen: MasonHttpRequest[] = []
    const client = masonClient({
      target: testTarget(),
      request: async request => {
        seen.push(request)
        return { status: 200, headers: {}, body: Buffer.from('{}') }
      }
    })
    await client.call('GET', '/api/v2/runs', 'runs.read')
    await client.call('POST', '/api/v2/runs', 'runs.write', {})
    assert.deepEqual(
      seen.map(request => request.idleMs),
      [MASON_IDLE_MS, MASON_IDLE_MS]
    )
  })

  it("takes a refused key for this run's own failure, which a claim does not pass on", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-claim-'))
    const refusing = masonClient({
      target: testTarget(),
      request: async () => ({ status: 401, headers: {}, body: Buffer.from('') })
    })
    await assert.rejects(
      claim(
        {
          dir,
          exec: async () => ({ code: 0, stdout: '', stderr: '' }),
          say: () => {}
        },
        'composition',
        { label: 'composition', step: 'its build request', waitMs: 1000 },
        async () => await refusing.call('GET', '/api/v2/runs', 'runs.read')
      ),
      /Mason answered 401 to GET \/api\/v2\/runs: .* needs runs\.read/
    )
    assert.equal(
      existsSync(join(dir, 'claims', 'composition', 'failed.json')),
      false
    )
  })
})
