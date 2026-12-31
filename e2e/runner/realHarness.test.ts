// The run against this checkout's harness (e2e/core/harness.ts) and specs:
// the hello world and the tour, on the fake devices target, with a local fake
// control server, and the larger iPhone's test's needs.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import type { EdgeE2eContext } from '../core/context'
import { readLanes } from '../core/lanes'
import { objectKey } from './goldens'
import { readNeeds } from './harness'
import { planLane } from './lanes'
import { CHECKOUT, HARNESS, loadSpec } from './load'
import { runTest } from './run'
import { controlServer } from './test/fakeBench'
import {
  checkNoKeys,
  drive,
  type FundedBench,
  fundedBench,
  giveFunds
} from './test/fakeFundedPeer'
import { fakeMason, PNG } from './test/fakeMason'
import { fixtureCheckout, runDeps, STACK, STACK_KEYS } from './test/fakeRun'
import { secretFiles } from './test/fakeSecretWorld'

const HELLO = join(
  CHECKOUT,
  'e2e',
  'tests',
  'accounts',
  'login',
  'wallets.e2e.ts'
)
const TOUR = join(
  CHECKOUT,
  'e2e',
  'tests',
  'platform',
  'devices',
  'tour.e2e.ts'
)
const LARGE = join(
  CHECKOUT,
  'e2e',
  'tests',
  'platform',
  'devices',
  'largePhone.e2e.ts'
)
const IOS = 'phone-1@lab'

describe('the real harness', () => {
  const control = controlServer(STACK.name, STACK.control.token)
  let url = ''
  before(async () => {
    await new Promise<void>(resolve => control.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${(control.address() as AddressInfo).port}`
  })
  after(async () => {
    control.closeAllConnections()
    await new Promise(resolve => control.close(resolve))
  })

  const bench = async (): Promise<{
    fake: ReturnType<typeof fakeMason>
    deps: ReturnType<typeof runDeps>
  }> => {
    const fake = fakeMason()
    await fake.target()
    fake.devices.addPhone({ id: IOS, platform: 'ios' })
    fake.devices.addPhone({ id: 'phone-2@lab', platform: 'android' })
    const deps = runDeps(fake, {
      load: file => loadSpec(file),
      readStack: async () => ({
        ...STACK,
        control: { ...STACK.control, url },
        apiKeys: STACK_KEYS
      })
    })
    return { fake, deps }
  }
  const options = (file: string, extra: object = {}): any => ({
    file,
    withs: [],
    excludeDevices: [],
    acceptGoldens: [],
    apps: {},
    stack: 'p07',
    surface: 'ios-app',
    runDir: mkdtempSync(join(tmpdir(), 'edge-e2e-real-')),
    ...extra
  })

  it('loads the specs and reads their needs through the harness', () => {
    for (const file of [HELLO, TOUR]) {
      const loaded = loadSpec(file)
      const needs = readNeeds(loaded.harness, loaded.spec)
      assert.deepEqual(
        needs.surfaces.map(surface => [
          surface.surface,
          surface.roles.map(role => role.class),
          surface.apps
        ]),
        [
          ['ios-app', ['ios-phone'], ['edge-ios']],
          ['android-app', ['android-phone'], ['edge-android']]
        ]
      )
      assert.deepEqual(needs.fixtures, ['hello'])
    }
    // The larger iPhone's test needs only the Plus, on the iOS surface:
    const large = loadSpec(LARGE)
    const needs = readNeeds(large.harness, large.spec)
    assert.deepEqual(
      needs.surfaces.map(surface => [
        surface.surface,
        surface.roles.map(role => role.class),
        surface.apps
      ]),
      [['ios-app', ['ios-phone-plus'], ['edge-ios']]]
    )
    assert.deepEqual(needs.fixtures, ['hello'])
  })

  it("plans each of this checkout's lanes that has scenarios, on a surface at least", () => {
    const lanes = readLanes(join(CHECKOUT, 'e2e')).lanes.filter(
      ({ scenarios }) => scenarios.length > 0
    )
    assert.ok(lanes.length > 0)
    for (const { name: lane } of lanes) {
      const refusals: string[] = []
      for (const surface of ['ios-app', 'android-app'])
        try {
          planLane(loadSpec, { lane, surface, checkout: CHECKOUT })
        } catch (error) {
          refusals.push((error as Error).message)
        }
      assert.ok(refusals.length < 2, refusals.join('\n'))
    }
  })

  it('gives a scenario its funds, and refuses them beside what they never meet', async () => {
    const run = async (
      body: (ctx: EdgeE2eContext) => Promise<void>,
      extra: object = {}
    ): Promise<{ answer: any; funds: FundedBench; lines: string[] }> => {
      const { deps } = await bench()
      const funds = fundedBench()
      giveFunds(deps, funds)
      const loaded = loadSpec(HELLO)
      deps.load = () => ({
        ...loaded,
        spec: {
          ...loaded.spec,
          ...{ cli: true, funds: true, showsKeys: true, ...extra },
          scenarios: { hello: body }
        }
      })
      const answer = await drive(
        funds,
        runTest(deps, options(HELLO, { scenario: 'hello' }))
      )
      return { answer, funds, lines: deps.lines }
    }

    const good = await run(async ctx => {
      await ctx.freshAccount()
      const { walletId = '' } = await ctx.fund('litecoin', '100000')
      const key = await ctx.oneRunKey('litecoin')
      await ctx.fund('litecoin', '20000', key)
      await ctx.lease('bitcoin')
      await ctx.release()
      await assert.rejects(ctx.cli(['logout']), /ctx.cli: logout ends/)
      assert.notEqual(walletId, '')
    })
    assert.equal(good.answer.status, 'passed', good.lines.join('\n'))
    assert.equal(good.funds.asked.funds.length, 2)
    assert.equal(good.funds.asked.released.length, 1)
    checkNoKeys(good.funds)

    for (const [body, extra, status, why] of [
      [
        async (ctx: EdgeE2eContext) => {
          await ctx.freshAccount()
          await ctx.fund('litecoin', '1')
        },
        { funds: undefined },
        'harness-error',
        /ctx.fund needs the spec's funds: true/
      ],
      [
        async (ctx: EdgeE2eContext) => {
          await ctx.fund('litecoin', '1')
        },
        {},
        'harness-error',
        /account of the scenario's own/
      ],
      [
        async (ctx: EdgeE2eContext) => {
          await ctx.freshAccount()
          await ctx.fund('tron', '1')
        },
        {},
        'blocked',
        /the fund pool holds no tron/
      ],
      [
        async (ctx: EdgeE2eContext) => {
          await ctx.freshAccount()
          await ctx.fund('litecoin', '1')
          await ctx.standingKeys('wallet:bitcoin')
        },
        {},
        'harness-error',
        /ctx.standingKeys is refused in a scenario that took funds/
      ]
    ] as const) {
      const { answer } = await run(body, extra)
      assert.equal(answer.status, status, answer.reason)
      assert.match(answer.reason ?? '', why)
    }
  })

  it('passes the hello world, with its checkpoint layers in result.json', async () => {
    const { fake, deps } = await bench()
    const answer = await runTest(deps, options(HELLO))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.equal(answer.exitCode, 0)
    const json = JSON.parse(
      readFileSync(join(answer.runDir, 'result.json'), 'utf8')
    )
    assert.deepEqual(
      json.checkpoints.map((row: any) => [row.id, row.status, row.layers]),
      [['wallets-listed', 'passed', { invariants: 'passed', expect: 'passed' }]]
    )
    assert.equal(json.runner.devices.phone.id, IOS)
    assert.ok(existsSync(join(answer.runDir, 'wallets-listed-phone.png')))
    // Two attaches, the setup's and the harness's, alike; one lease, which
    // only the runner takes and ends:
    const sent = (method: string, path: RegExp): number =>
      fake.devices.seen.filter(
        row => row.method === method && path.test(row.path)
      ).length
    assert.equal(sent('POST', /\/attach$/), 2)
    assert.equal(sent('POST', /^leases$/), 1)
    assert.equal(sent('DELETE', /^leases\//), 1)
    assert.equal(sent('POST', /\/renew$/), 0)
    assert.equal(fake.devices.leases.size, 0)
  })

  it('signs in to a secret world from memory, and records the account it used', async () => {
    const { fake, deps } = await bench()
    const files = secretFiles('secret-real')
    deps.load = () => ({
      checkout: fixtureCheckout().checkout,
      harness: HARNESS,
      spec: {
        ...loadSpec(HELLO).spec,
        world: 'secret',
        fixtures: ['secret-real'],
        cli: true
      }
    })
    deps.secretWorld = async () => files
    const answer = await runTest(deps, options(HELLO))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.deepEqual(answer.accountRoles, ['user'])
    const [{ username, password }] = files.accounts.accounts
    const typed = fake.devices.commands
      .filter(row => row.name === 'inputText')
      .map(row => row.body?.text)
    assert.deepEqual(typed, [username, password])
  })

  it('runs the tour to unbaselined: its golden new, the AI checks and both videos', async () => {
    const { fake, deps } = await bench()
    const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-real-'))
    // The bucket is empty, so a checkout that pins the golden is blocked;
    // the comparison itself is the next test's.
    const answer = await runTest(deps, options(TOUR, { runDir }))
    // The checkout's CLI is built before the app, handed to the harness for
    // the stack, signs in and lists the wallets, and is closed at the end:
    const cli = deps.events.filter(event => event.startsWith('cli'))
    // The open names the stack and the stack's own cli key:
    assert.deepEqual(cli, [
      'cli build',
      `cli open p07 ${STACK_KEYS.cli.apiKey}`,
      'cli engine-config',
      'cli login-with-password --username=e2e-hello-user',
      'cli wait-for-all-wallets',
      'cli currency-wallets',
      'cli logout',
      'cli close'
    ])
    assert.equal(
      deps.events.indexOf('cli build') < deps.events.indexOf('build'),
      true
    )
    if (answer.status === 'blocked') {
      // The checkout pins an image this fake bucket does not hold:
      assert.match(answer.reason ?? '', /is pinned at/)
      return
    }
    assert.equal(answer.status, 'unbaselined', answer.reason)
    assert.equal(answer.exitCode, 4)
    const json = JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8'))
    const byId = Object.fromEntries(
      json.checkpoints.map((row: any) => [row.id, row])
    )
    assert.deepEqual(Object.keys(byId), [
      'wallets-listed',
      'wallet-row-actions',
      'settings-scrolled',
      'back-home'
    ])
    assert.equal(byId['wallets-listed'].layers.ai.verdict, 'passed')
    assert.equal(byId['wallets-listed'].layers.ai.model, 'fake-model')
    assert.equal(byId['back-home'].layers.ai.answer, 'pass')
    assert.equal(byId['wallets-listed'].layers.golden, undefined)
    assert.equal(byId['settings-scrolled'].layers.golden.verdict, 'unbaselined')
    assert.ok(
      existsSync(
        join(
          runDir,
          'goldens',
          'platform/devices/tour#tour/settings-scrolled-ios-phone-iPhone15-10x40-ios26.png'
        )
      )
    )
    assert.deepEqual(
      json.media.map((row: any) => [row.name, row.kind, row.verdict, row.file]),
      [
        ['tour-swipe', 'recording', 'saved', 'tour-swipe.mp4'],
        ['tour-stream', 'stream', 'saved', 'tour-stream.mp4']
      ]
    )
    for (const file of ['tour-swipe.mp4', 'tour-stream.mp4'])
      assert.ok(
        readFileSync(join(runDir, file))
          .subarray(4, 8)
          .equals(Buffer.from('ftyp'))
      )
    const names = fake.devices.commands.map(row => row.name)
    for (const tool of [
      'tapOn',
      'inputText',
      'pressKey',
      'swipe',
      'scroll',
      'scrollUntilVisible',
      'assertVisible',
      'assertNotVisible',
      'assertWithAI',
      'startRecording',
      'stopRecording',
      'waitForAnimationToEnd'
    ])
      assert.ok(names.includes(tool), tool)
    // An iPhone goes back with the header's chevron (the driver has no back):
    assert.ok(
      fake.devices.commands.some(
        row => row.name === 'tapOn' && row.body?.id === 'chevronBack'
      )
    )
    assert.equal(fake.devices.leases.size, 0)
  })

  it('compares the pinned golden in the harness when the bucket holds it', async () => {
    const { fake, deps } = await bench()
    const key =
      'platform/devices/tour#tour/settings-scrolled-ios-phone-iPhone15-10x40-ios26'
    // The harness compares only a pinned golden, and pins live in the GUI
    // checkout, which this test never writes. Run it on a checkout holding
    // the fake's image's pin (fakeBench --pin-into, on a scratch checkout)
    // to see the comparison; without one the golden is new.
    const pin = join(CHECKOUT, 'e2e', 'goldens', 'edge', `${key}.sha256`)
    const pinned = existsSync(pin)
      ? readFileSync(pin, 'utf8').trim()
      : undefined
    // Only the fake's own image can sit under a pin: a checkout pinning
    // another image (an accepted golden) is blocked below.
    if (pinned === createHash('sha256').update(PNG).digest('hex'))
      deps.store.objects.set(objectKey('develop', 'edge', key, pinned), PNG)
    const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-real-'))
    const answer = await runTest(deps, options(TOUR, { runDir }))
    if (answer.status === 'blocked') {
      // The checkout pins an image this fake bucket cannot hold (a golden
      // accepted on the real bucket): nothing here to compare.
      assert.match(answer.reason ?? '', /is pinned at/)
      return
    }
    if (pinned == null) {
      assert.equal(answer.status, 'unbaselined', answer.reason)
      assert.equal(
        fake.devices.commands.some(row => row.name === 'assertScreenshot'),
        false
      )
      return
    }
    // The tour's one golden is pinned and matches, so the run passes:
    assert.equal(answer.status, 'passed', answer.reason)
    assert.equal(answer.exitCode, 0)
    const json = JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8'))
    const golden = json.checkpoints.find(
      (row: any) => row.id === 'settings-scrolled'
    ).layers.golden
    assert.equal(golden.verdict, 'passed')
    assert.equal(golden.differingPercent, 0)
    assert.equal(golden.maxDifferingPercent, 0.1)
    // The harness compares it, the status bar left out, until Mason's
    // assertScreenshot takes region masks; Mason is not asked:
    assert.ok(golden.keptPixels > 0)
    assert.equal(
      fake.devices.commands.some(row => row.name === 'assertScreenshot'),
      false
    )
    // The candidate is the screenshot, and the diff the compared image:
    assert.ok(readFileSync(join(runDir, 'goldens', `${key}.png`)).equals(PNG))
    assert.equal(golden.diff, `goldens/${key}-diff.png`)
    assert.ok(existsSync(join(runDir, 'goldens', `${key}-diff.png`)))
  })

  it('records a recording Mason refuses to start (COMMAND_FAILED) as not available, and runs on', async () => {
    const { fake, deps } = await bench()
    fake.devices.fail = ({ path }) =>
      path.endsWith('/commands/startRecording')
        ? {
            status: 422,
            code: 'COMMAND_FAILED',
            message: 'screen recording is off'
          }
        : undefined
    const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-real-'))
    const answer = await runTest(deps, options(TOUR, { runDir }))
    assert.ok(['unbaselined', 'blocked'].includes(answer.status), answer.reason)
    if (answer.status === 'blocked') return
    assert.equal(answer.exitCode, 4)
    const json = JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8'))
    const swipe = json.media.find((row: any) => row.name === 'tour-swipe')
    assert.equal(swipe.verdict, 'not-available')
    assert.match(swipe.reason, /screen recording is off/)
    assert.equal(json.runner.masonOutage, undefined)
    assert.equal(
      json.checkpoints.find((row: any) => row.id === 'wallet-row-actions')
        .status,
      'passed'
    )
  })
})
