import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import { npmPinned } from '../core/composition'
import { readStackRef, runDepsOf, wiringOf } from './cli'
import { lockRunId, setLockRunId } from './compositions/dirLock'
import { Containment } from './contain'
import { type DevicesClient, IOS_TYPING_FREQUENCY } from './devices'
import { Blocked, EXIT_CODES, HarnessFault } from './errors'
import { objectKey, sha256Of } from './goldens'
import { loadSpec } from './load'
import { forgetAll, hide, isRemembered, remember } from './redact'
import {
  appIdsOf,
  compositionOf,
  failedOnlyOnGoldens,
  hideValues,
  type LanePhone,
  pickSurface,
  resultLines,
  runTest,
  writeHidden
} from './run'
import { fetchRunWorld } from './secretWorlds'
import { settleFolders } from './settle'
import { SIGNAL_ECHO_MS } from './signals'
import { refusal } from './test/escrowBench'
import { makeFakeControl } from './test/fakeControl'
import {
  checkNoKeys,
  drive,
  fundedBench,
  giveFunds
} from './test/fakeFundedPeer'
import {
  envelope,
  fakeMason,
  TEST_MASON_URL,
  TEST_TESTER_KEY,
  TEST_WORK_KEY
} from './test/fakeMason'
import {
  type FakePhotos,
  type FakePhotosOptions,
  givePhotos,
  makeFakePhotos
} from './test/fakePhotos'
import {
  BUILD,
  FIXTURE_SPEC,
  fixtureCheckout,
  runDeps,
  STACK
} from './test/fakeRun'
import { fakeSpaces } from './test/fakes'
import {
  privateTexts,
  recordRestores,
  secretFiles,
  textsUnder,
  writeSecretWorld
} from './test/fakeSecretWorld'
import { fakeSignals } from './test/fakeSignals'
import { packWorld } from './worldArchive'

const IOS = 'phone-1@lab'
const ANDROID = 'phone-2@lab'

async function bench(spec?: string): Promise<{
  fake: ReturnType<typeof fakeMason>
  deps: ReturnType<typeof runDeps>
  testFile: string
  checkout: string
}> {
  const fake = fakeMason()
  await fake.target()
  fake.devices.addPhone({ id: IOS, platform: 'ios' })
  fake.devices.addPhone({ id: ANDROID, platform: 'android' })
  const { checkout, testFile, harness } = fixtureCheckout({ spec })
  const deps = runDeps(fake, {
    load: file => loadSpec(file, { checkout, harness })
  })
  return { fake, deps, testFile, checkout }
}

const result = (runDir: string): any =>
  JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8'))

const options = (testFile: string, extra: object = {}): any => ({
  file: testFile,
  withs: [],
  excludeDevices: [],
  acceptGoldens: [],
  apps: {},
  ...extra
})

/** The bench's spec: `hello` runs `scenario`, beside any `others`. */
const spec = (
  scenario: string,
  extra = '',
  others: Record<string, string> = {}
): string => `
export default {
  id: 'accounts/login/wallets',
  fixtures: ['hello'],
  ${extra}
  surfaces: {
    'ios-app': { devices: [{ role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }] },
    'android-app': { devices: [{ role: 'phone', needs: { class: 'android-phone' }, simulator: 'never' }] }
  },
  scenarios: { hello: ${scenario}${Object.entries(others)
  .map(([name, body]) => `, ${name}: ${body}`)
  .join('')} }
}
`

describe('run with funds', () => {
  const FUND = `await ctx.accounts.freshAccount(); await ctx.accounts.fund('litecoin', '100000')`
  const FLAGS = 'cli: true, funds: true,'

  const fundsRun = async (
    body: string,
    flags = FLAGS
  ): Promise<{
    b: Awaited<ReturnType<typeof bench>>
    funds: ReturnType<typeof fundedBench>
    signals: ReturnType<typeof fakeSignals>
    runDir: string
    go: () => ReturnType<typeof runTest>
  }> => {
    const b = await bench(spec(`async ctx => { ${body} }`, flags))
    const funds = fundedBench()
    giveFunds(b.deps, funds)
    const signals = fakeSignals()
    b.deps.signals = signals
    ;(globalThis as any).edgeE2eSignals = signals
    const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-funds-'))
    const go = async (): ReturnType<typeof runTest> =>
      await drive(
        funds,
        runTest(b.deps, options(b.testFile, { runDir, surface: 'ios-app' }))
      )
    return { b, funds, signals, runDir, go }
  }

  it('goes home only once the result is final and searched, with nothing held', async () => {
    const { b, funds, signals, runDir, go } = await fundsRun(FUND)
    let seen: any
    funds.pool.onRecover = async ({ keys }) => {
      seen = result(runDir)
      assert.equal(b.fake.devices.leases.size, 0)
      assert.ok(b.deps.events.some(event => event.startsWith('stack down')))
      assert.ok(b.deps.events.includes('cli close'))
      assert.ok(b.deps.lines.some(line => /scanned .* 0 hits/.test(line)))
      assert.ok([...signals.handlers.values()].every(({ size }) => size === 0))
      return undefined
    }
    funds.pool.otherwise = {
      outcome: 'recovered',
      sent: [
        {
          ...{ currency: 'litecoin', nativeAmount: '99990', txid: 'home1' },
          ...{ feeNative: '10', feeUsd: 0.5 }
        }
      ]
    }
    const answer = await go()
    assert.equal(answer.status, 'passed', b.deps.lines.join('\n'))
    assert.equal(seen.status, 'passed')
    assert.equal(seen.costUsd, 0.01)
    assert.equal(result(runDir).costUsd, 0.51)
    assert.ok(result(runDir).runner != null)
    assert.deepEqual(funds.objects(), [
      `swept/${answer.fundsFolder ?? ''}/run.json`
    ])
    assert.equal(funds.runOf(answer.fundsFolder ?? '', 'swept').lane, 'run')
    checkNoKeys(funds)
  })

  it('is a harness error when the first payment was not awaited', async () => {
    const { funds, runDir, go } = await fundsRun(
      `await ctx.accounts.freshAccount(); ctx.accounts.fund('litecoin', '1000').catch(() => {})`
    )
    const list = funds.s3.listObjects.bind(funds.s3)
    funds.s3.listObjects = async (...args) => {
      await new Promise(resolve => setTimeout(resolve, 50))
      return await list(...args)
    }
    const { status, exitCode, fundsFolder } = await go()
    assert.deepEqual([status, exitCode], ['harness-error', 3])
    assert.equal(fundsFolder, undefined)
    assert.match(
      result(runDir).reason,
      /^funds: a payment of litecoin had no answer as the scenario ended/
    )
    assert.deepEqual(funds.asked.funds, [])
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.deepEqual(
      funds.objects().map(name => name.split('/')[0]),
      ['swept']
    )
  })

  it('writes no cost, and opens no pool, without funds', async () => {
    const { b, runDir, go } = await fundsRun('', 'cli: true,')
    const answer = await go()
    assert.equal(answer.status, 'passed')
    assert.equal(answer.fundsFolder, undefined)
    assert.ok(!('costUsd' in result(runDir)))
    assert.ok(!b.deps.events.includes('funds'))
  })

  it('builds nothing when the pool cannot pay', async () => {
    const { b, funds, go } = await fundsRun(FUND)
    funds.client.budget = async () => {
      throw refusal('engine unavailable', true)
    }
    const answer = await go()
    assert.equal(answer.status, 'blocked')
    assert.ok(!b.deps.events.includes('build'))
    assert.equal(funds.objects().length, 0)
  })

  it('makes a passed scenario whose wallets were not read a harness error, and leaves a failed one', async () => {
    for (const [body, status] of [
      [FUND, 'harness-error'],
      [`${FUND}; throw new Error('no scene')`, 'failed']
    ]) {
      const { b, funds, runDir, go } = await fundsRun(
        body.replace(FUND, `${FUND}; globalThis.edgeE2eBreak()`)
      )
      ;(globalThis as any).edgeE2eBreak = () => {
        for (const peer of funds.peers) {
          for (const wallet of peer.wallets.values()) wallet.isLoaded = false
        }
      }
      const answer = await go()
      assert.equal(answer.status, status, b.deps.lines.join('\n'))
      assert.equal(answer.exitCode, EXIT_CODES[answer.status])
      const { reason } = result(runDir)
      assert.match(
        reason,
        /funds: not all wallets were read \(wallet:litecoin\): what they sent or swapped is not in the ledger$/
      )
      if (status === 'failed') assert.match(reason, /^no scene; /)
      assert.equal(funds.keysOf(answer.fundsFolder ?? '').length, 1)
    }
  })

  it('makes a scenario with a new checkpoint a harness error, too', async () => {
    for (const end of ['unbaselined', 'needs-review']) {
      const { funds, go } = await fundsRun(
        `${FUND}; globalThis.edgeE2eBreak(); return '${end}'`
      )
      ;(globalThis as any).edgeE2eBreak = () => {
        for (const wallet of funds.peers.at(-1)!.wallets.values()) {
          wallet.isLoaded = false
        }
      }
      const answer = await go()
      assert.equal(answer.status, 'harness-error', end)
      assert.match(answer.reason ?? '', /^funds: not all wallets were read/)
    }
  })

  it('reads the wallets only once the code of the scenario is over', async () => {
    // A stray error ends the scenario, and its code then sends and goes on:
    for (const isLong of [false, true]) {
      const { b, funds, go } = await fundsRun(
        `const { walletId } = await (async () => { ${FUND.replace(
          'await ctx.accounts.fund',
          'return await ctx.accounts.fund'
        )} })()
        setImmediate(() => globalThis.edgeE2eStray.emit('unhandledRejection', new Error('stray')))
        await new Promise(resolve => setTimeout(resolve, 50))
        globalThis.edgeE2eSend(walletId)
        ${isLong ? 'await new Promise(() => {})' : ''}`
      )
      const events = new EventEmitter()
      b.deps.containment = new Containment({ proc: events as any })
      b.deps.abandonedWaitMs = isLong ? 200 : 10_000
      Object.assign(globalThis, {
        edgeE2eStray: events,
        edgeE2eSend: (from: string) => {
          const peer = funds.peers.at(-1)!
          peer.send({ from, currency: 'litecoin', amount: '5', txid: 'late1' })
        }
      })
      const answer = await go()
      assert.equal(answer.status, 'harness-error')
      assert.match(answer.reason ?? '', /an unhandled rejection .*: stray/)
      const note = funds.runOf(answer.fundsFolder ?? '')
      assert.deepEqual(
        note.entries.map(({ txid }) => txid),
        ['late1']
      )
      assert.equal(note.ended == null, isLong)
      assert.equal(note.unread != null, isLong)
      const isSaid = answer.reason?.includes('own code still ran') === true
      assert.equal(isSaid, isLong)
    }
  })

  it('contains a stray error until the way home is over', async () => {
    const { b, funds, go } = await fundsRun(FUND)
    const events = new EventEmitter()
    b.deps.containment = new Containment({
      ...{ proc: events as any, say: b.deps.say }
    })
    funds.pool.onRecover = async () => {
      // A call that the spec did not await:
      assert.equal(
        events.emit('unhandledRejection', new Error('the scenario has ended')),
        true
      )
      return undefined
    }
    const answer = await go()
    assert.equal(funds.pool.recovers.length, 1)
    assert.equal(answer.status, 'passed')
    assert.ok(
      b.deps.lines.some(line =>
        line.includes('with no scenario running: the sc')
      )
    )
    assert.equal(events.listenerCount('unhandledRejection'), 0)
  })

  it('begins the return of its leases after a signal in the scenario', async () => {
    const { funds, signals, go } = await fundsRun(
      `await ctx.accounts.freshAccount()
      await ctx.accounts.lease('litecoin')
      globalThis.edgeE2eSignals.send('SIGINT')`
    )
    let atExit: string[] = []
    const seen = signals.exited.then(() => {
      atExit = [...funds.asked.begun]
    })
    await go()
    await seen
    assert.deepEqual(atExit, ['lease-1'])
    assert.deepEqual(funds.asked.begun, ['lease-1'])
    assert.deepEqual(funds.asked.released, [])
  })

  it('waits after a signal for a key on its way into the escrow', async () => {
    const { funds, signals, go } = await fundsRun(FUND)
    const { fund } = funds.client
    funds.client.fund = async (ask, goOn) => {
      const paid = await fund(ask, goOn)
      const peer = funds.peers.at(-1)
      peer?.receive(peer.addWallet('wallet:dogecoin'), 'dogecoin', '5', 'in1')
      return paid
    }
    const late = (): string[] =>
      funds.objects().filter(name => name.includes('/dogecoin/'))
    const { putObject } = funds.s3
    funds.s3.putObject = async (...args) => {
      if (args[2].includes('/dogecoin/')) {
        signals.send('SIGINT')
        // In steps, so that the rest of the clean-up would be over first:
        for (let i = 0; i < 9000; ++i) await funds.deps.sleep(1)
      }
      await putObject(...args)
    }
    let atExit = 0
    const seen = signals.exited.then(() => {
      atExit = late().length
    })
    await go()
    await seen
    assert.equal(atExit, 1)
  })

  it('gives a wallet back that the pool lends only after the signal', async () => {
    const { funds, signals, go } = await fundsRun(
      `await ctx.accounts.freshAccount()
      await ctx.accounts.lease('litecoin').catch(() => {})
      await ctx.accounts.fund('litecoin', '100000')`
    )
    const { lease } = funds.client
    funds.client.lease = async ask => {
      signals.send('SIGINT')
      await new Promise(resolve => setTimeout(resolve, 50))
      return await lease(ask)
    }
    await go()
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.deepEqual(funds.asked.begun, ['lease-1'])
    assert.deepEqual(funds.asked.funds, [])
  })

  it('has a payment asked for no more once a stray error ended the scenario', async () => {
    const { b, funds, go } = await fundsRun(
      `await ctx.accounts.freshAccount()
      setTimeout(() => globalThis.edgeE2eStray.emit('unhandledRejection', new Error('stray')), 20)
      await ctx.accounts.fund('litecoin', '100000')`
    )
    const events = new EventEmitter()
    b.deps.containment = new Containment({ proc: events as any })
    b.deps.abandonedWaitMs = 10_000
    Object.assign(globalThis, { edgeE2eStray: events })
    // A pool that is busy for good:
    funds.client.fund = async (_ask, goOn) => {
      for (;;) {
        goOn?.()
        await new Promise(resolve => setTimeout(resolve, 10))
      }
    }
    const from = Date.now()
    const answer = await go()
    assert.ok(Date.now() - from < 9000)
    assert.equal(answer.status, 'harness-error')
    const { ended, unread } = funds.runOf(answer.fundsFolder ?? '')
    assert.deepEqual([ended?.passed, unread], [false, undefined])
  })

  it('brings its folder home also when result.json cannot be written', async () => {
    const { b, funds, runDir, go } = await fundsRun(
      `${FUND}; globalThis.edgeE2eEnd()`
    )
    ;(globalThis as any).edgeE2eEnd = () => {
      // The first look of the end, when the harness has written its own:
      const peer = funds.peers.at(-1)!
      peer.onCall = async command => {
        if (command !== 'sync') return
        mkdirSync(join(runDir, 'result.json.part'), { recursive: true })
      }
    }
    const answer = await go()
    assert.deepEqual([answer.status, answer.exitCode], ['harness-error', 3])
    assert.match(answer.reason ?? '', /^could not write result\.json: /)
    assert.equal(answer.reason?.match(/could not write/g)?.length, 1)
    assert.ok(answer.fundsFolder != null)
    assert.equal(funds.pool.recovers.length, 1)
    assert.ok(b.deps.lines.some(line => line.startsWith('could not write')))
  })

  it('leaves a folder with no end after a signal in the scenario', async () => {
    const { funds, signals, runDir, go } = await fundsRun(
      `${FUND}; globalThis.edgeE2eSignals.send('SIGINT')`
    )
    const answer = await go()
    assert.deepEqual(signals.exits, [130])
    assert.equal(answer.status, 'harness-error')
    assert.match(result(runDir).reason, /interrupted by SIGINT/)
    const { ended, unread } = funds.runOf(answer.fundsFolder ?? '')
    assert.deepEqual([ended, unread], [undefined, undefined])
    assert.equal(funds.pool.recovers.length, 0)
    assert.equal(funds.keysOf(answer.fundsFolder ?? '').length, 1)
  })

  it('is a harness error, and holds the keys, after a signal while its wallets are read', async () => {
    const { funds, signals, runDir, go } = await fundsRun(
      `${FUND}; globalThis.edgeE2eEnd()`
    )
    ;(globalThis as any).edgeE2eEnd = () => {
      const peer = funds.peers[funds.peers.length - 1]
      peer.onCall = async () => {
        peer.onCall = async () => {}
        signals.send('SIGTERM')
        await signals.exited
      }
    }
    let atExit: any
    const seen = signals.exited.then(() => {
      atExit = result(runDir)
    })
    const answer = await go()
    await seen
    assert.deepEqual(signals.exits, [143])
    // As the process would have left it:
    assert.equal(atExit.status, 'harness-error')
    assert.match(atExit.reason, /^funds: not all wallets were read/)
    assert.equal(funds.pool.recovers.length, 0)
    assert.equal(funds.keysOf(answer.fundsFolder ?? '').length, 1)
  })

  it('leaves a final result and a folder that a sweep finishes, when it dies on the way home', async () => {
    const { funds, runDir, go } = await fundsRun(FUND)
    funds.pool.onRecover = async () => {
      // A signal ends the process at once now:
      funds.dieAfter(0)
      throw new Error('The process died')
    }
    const { fundsFolder = '' } = await go()
    assert.equal(funds.revive(), true)
    assert.equal(result(runDir).status, 'passed')
    funds.pool.onRecover = undefined
    funds.pool.otherwise = { outcome: 'recovered' }
    const folder = await funds.load(fundsFolder)
    const [settled] = await funds.clock.run(
      settleFolders(funds.deps, [folder], {
        ...{ keepKeys: false, patienceMs: 60_000, repeats: true, isSweep: true }
      })
    )
    assert.equal(settled.state, 'swept')
  })

  it('is a harness error when a key is in a file after the way home', async () => {
    const { funds, runDir, go } = await fundsRun(FUND)
    funds.pool.onRecover = async ({ keys }) => {
      const text = JSON.stringify(keys[0].privateKeys)
      writeFileSync(join(runDir, 'late.txt'), text)
      return undefined
    }
    const answer = await go()
    assert.equal(answer.status, 'harness-error')
    assert.equal(answer.exitCode, 3)
    const { status, reason } = result(runDir)
    assert.equal(status, 'harness-error')
    assert.match(reason, /a one-run key is in late\.txt/)
  })

  it('says once that a key had leaked before the way home as well', async () => {
    const { funds, runDir, go } = await fundsRun(
      `${FUND}; globalThis.edgeE2eLeak()`
    )
    ;(globalThis as any).edgeE2eLeak = () => {
      const [{ keys }] = funds.peers.at(-1)!.wallets.values()
      writeFileSync(join(runDir, 'early.txt'), JSON.stringify(keys))
    }
    const { status, reason } = await go()
    assert.equal(status, 'harness-error')
    assert.equal(reason?.match(/a one-run key is in/g)?.length, 1)
  })

  it('searches after the way home also when its cost cannot be written', async () => {
    const { b, funds, runDir, go } = await fundsRun(FUND)
    funds.pool.onRecover = async ({ keys }) => {
      const text = JSON.stringify(keys[0].privateKeys)
      writeFileSync(join(runDir, 'late.txt'), text)
      // Nothing can be written in its place now:
      mkdirSync(join(runDir, 'result.json.part'))
      return undefined
    }
    const answer = await go()
    assert.deepEqual([answer.status, answer.exitCode], ['harness-error', 3])
    assert.match(answer.reason ?? '', /a one-run key is in late\.txt/)
    for (const line of [
      /^could not add the way home's cost: /,
      /^could not write result\.json: /
    ]) {
      assert.ok(b.deps.lines.some(text => line.test(text)))
    }
  })

  it('is a harness error when leases were not asked back', async () => {
    const { b, funds, runDir, go } = await fundsRun(
      `await ctx.accounts.freshAccount()
      for (let i = 0; i < 53; ++i) await ctx.accounts.lease('litecoin')`
    )
    // The limit of the way home goes by the bench's clock, too:
    Object.assign(b.deps, { after: funds.clock.after.bind(funds.clock) })
    funds.answers.release = async () => {
      await funds.deps.sleep(40 * 60_000)
      return []
    }
    const answer = await go()
    assert.equal(answer.exitCode, 3)
    const { status, reason } = result(runDir)
    assert.equal(status, 'harness-error')
    assert.match(reason, /^1 of 53 leases were not asked back/)
  })

  it('stays as it was when it had not passed and leases were not asked back', async () => {
    const { b, funds, runDir, go } = await fundsRun(
      `await ctx.accounts.freshAccount()
      for (let i = 0; i < 53; ++i) await ctx.accounts.lease('litecoin')
      throw new Error('no scene')`
    )
    Object.assign(b.deps, { after: funds.clock.after.bind(funds.clock) })
    funds.answers.release = async () => {
      await funds.deps.sleep(40 * 60_000)
      return []
    }
    const answer = await go()
    assert.equal(answer.status, 'failed')
    const { status, reason } = result(runDir)
    assert.deepEqual([status, reason], ['failed', 'no scene'])
    assert.ok(
      b.deps.lines.some(line => line.includes('1 of 53 leases were not'))
    )
  })
})

describe('run', () => {
  it("hands the harness a stack record's four handle fields only", async () => {
    const { deps, testFile } = await bench()
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-record-'))
    const file = join(dir, 'stack.json')
    // The record `stack up` writes on the machine, secrets and all:
    writeFileSync(
      file,
      JSON.stringify({
        version: 2,
        id: 'e2e-paul_x-20261204-120000',
        machine: 'tm-aaaaaaaaaa',
        couch: { port: 5984, user: 'admin', password: 'test-couch-0001' },
        createdAt: '2026-12-04T12:00:00.000Z',
        upAt: '2026-12-04T12:05:00.000Z',
        expiresAt: '2026-12-05T12:00:00.000Z',
        ...STACK
      })
    )
    deps.readStack = async ref =>
      await readStackRef(
        {
          stacksDir: dir,
          source: 'MASON_API_KEY',
          machines: undefined as any,
          relayFor: undefined as any
        },
        ref
      )
    const answer = await runTest(deps, options(testFile, { stack: file }))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.deepEqual(result(answer.runDir).handoffStackKeys, [
      'commits',
      'control',
      'hosts',
      'name'
    ])
  })

  it('passes: leases, installs, points, runs, releases, and merges runner into result.json', async () => {
    const { fake, deps, testFile, checkout } = await bench()
    const masonHome = process.env.MASON_DAEMON_HOME
    const answer = await runTest(
      deps,
      options(testFile, { stack: '/ledger.json' })
    )
    assert.equal(answer.status, 'passed', answer.reason)
    assert.equal(answer.exitCode, 0)
    const json = result(answer.runDir)
    assert.equal(json.status, 'passed')
    assert.equal(json.surface, 'ios-app')
    assert.deepEqual(json.composition, { 'edge-react-gui': 'c'.repeat(40) })
    assert.deepEqual(json.build, {
      masonRunId: 'run-9',
      buildId: '41',
      branch: 'paul/e2eHarness'
    })
    assert.deepEqual(json.stack, { name: 'p07', commits: STACK.commits })
    assert.deepEqual(json.runner.devices, {
      phone: { id: IOS, lease: 'lease-1@lab', class: 'ios-phone', os: 'ios26' }
    })
    // The handoff names the device's OS, from Mason's listing (26.1 → 26):
    assert.deepEqual(json.handoffDevices, {
      phone: {
        id: IOS,
        deviceClass: 'ios-phone',
        lease: 'lease-1@lab',
        model: 'iPhone15',
        os: 'ios',
        osMajor: 26,
        // What the harness's attach adds: the build the run installed.
        attach: {
          appFile: join(deps.config.buildsDir, '41', 'edge-41.ipa'),
          typingFrequency: IOS_TYPING_FREQUENCY
        }
      }
    })
    // Mason's home is the run's own, and the process has its own back:
    assert.ok(existsSync(join(answer.runDir, 'mason-home')))
    assert.equal(process.env.MASON_DAEMON_HOME, masonHome)
    assert.equal(json.runner.setupFailed, undefined)
    assert.deepEqual(json.goldens, {
      dir: join(answer.runDir, 'goldens-in'),
      stage: 'paul_e2eHarness'
    })
    // The lease is labelled with the run id, and released:
    const lease = fake.devices.seen.find(row => row.path === 'leases')
    assert.ok(lease != null)
    assert.match(
      deps.lines.find(line => line.includes('leased')) ?? '',
      /phone: leased phone-1@lab \(lease lease-1@lab, "edge-e2e 20261204-120000-[0-9a-f]{4}"\)/
    )
    assert.equal(fake.devices.leases.size, 0)
    assert.ok(deps.lines.includes('released phone-1@lab (lease lease-1@lab)'))
    // The order of the device calls:
    assert.deepEqual(
      fake.devices.seen
        .filter(row => row.method !== 'GET' && !row.path.includes('/blobs/'))
        .map(row => `${row.method} ${row.path.replace(`devices/${IOS}/`, '')}`),
      [
        'POST leases',
        'DELETE apps/co.edgesecure.app',
        // The other Edge app, which takes the same links:
        'DELETE apps/app.edge.develop',
        'POST apps',
        'POST attach',
        'POST commands/clearState',
        'POST commands/openLink',
        'POST commands/assertVisible',
        'POST commands/killApp',
        'POST commands/launchApp',
        'POST attach',
        'POST commands/tapOn',
        'POST commands/assertVisible',
        'DELETE leases/lease-1@lab'
      ]
    )
    // A stack it took is not taken down; the fixtures were restored:
    assert.deepEqual(deps.events, ['build', 'restore hello', 'download 41'])
    assert.equal(existsSync(join(answer.runDir, 'goldens-in')), true)
    assert.equal(checkout.length > 0, true)
  })

  it('names every lock and claim it takes, and its download, with its run id', async () => {
    const { deps, testFile } = await bench()
    setLockRunId(undefined)
    let during: string | undefined
    const download = deps.download
    deps.download = async (buildId, path) => {
      during = lockRunId()
      await download(buildId, path)
    }
    try {
      const answer = await runTest(
        deps,
        options(testFile, { stack: '/ledger.json' })
      )
      assert.equal(answer.status, 'passed', answer.reason)
      assert.match(during ?? '', /^20261204-120000-[0-9a-f]{4}$/)
      // The same id the lease names:
      assert.ok(
        deps.lines.some(line => line.includes(`"edge-e2e ${during!}"`)),
        during
      )
    } finally {
      setLockRunId(undefined)
    }
  })

  it('brings a stack up and takes it down after the releases, in reverse order', async () => {
    const twoRoles = `
export default {
  id: 'accounts/login/pair',
  surfaces: {
    'ios-app': { devices: [
      { role: 'sender', needs: { class: 'ios-phone' }, simulator: 'never' },
      { role: 'receiver', needs: { class: 'ios-phone' }, simulator: 'never' }
    ] }
  },
  scenarios: { pair: async () => 'failed' }
}
`
    const { fake, deps, testFile } = await bench(twoRoles)
    fake.devices.addPhone({ id: 'phone-3@lab', platform: 'ios' })
    const answer = await runTest(
      deps,
      options(testFile, { surface: 'ios-app' })
    )
    assert.equal(answer.status, 'failed')
    assert.equal(answer.exitCode, 1)
    const releases = deps.lines.filter(
      line => line.startsWith('released') || line.startsWith('stack e2e-')
    )
    assert.deepEqual(releases, [
      'released phone-3@lab (lease lease-2@lab)',
      'released phone-1@lab (lease lease-1@lab)',
      'stack e2e-paul_e2eHarness-20261204-120000 is down'
    ])
    assert.deepEqual(deps.events.slice(0, 2), ['build', 'stack up'])
    assert.equal(
      deps.events[deps.events.length - 1],
      'stack down e2e-paul_e2eHarness-20261204-120000'
    )
  })

  it("brings up a deliver scenario's stack delivering, and refuses a --stack that captures", async () => {
    const deliverSpec = spec(
      "async () => 'passed'",
      "stackOptions: { hello: { push: 'deliver' } },"
    )
    const { deps, testFile } = await bench(deliverSpec)
    const asked: unknown[] = []
    deps.checkKeys = async needs => {
      asked.push(needs.push)
      return {}
    }
    deps.stackUp = async (checkout, withs, push) => {
      deps.events.push(`stack up ${String(push)}`)
      return {
        id: 'e2e-paul_e2eHarness-20261204-120000',
        handle: { ...STACK, push: 'deliver' }
      }
    }
    const answer = await runTest(
      deps,
      options(testFile, { surface: 'ios-app' })
    )
    assert.equal(answer.status, 'passed')
    assert.deepEqual(asked, ['deliver'])
    assert.ok(deps.events.includes('stack up deliver'))

    // A capture-only stack taken with --stack would capture the push:
    const taken = await bench(deliverSpec)
    const refused = await runTest(
      taken.deps,
      options(taken.testFile, { surface: 'ios-app', stack: 'p01.json' })
    )
    assert.equal(refused.status, 'blocked')
    assert.equal(refused.exitCode, 2)
    assert.ok(
      taken.deps.lines.some(line =>
        line.includes(
          'accounts/login/wallets#hello needs a stack that delivers pushes; p07 is capture-only (bring one up with stack up --push deliver)'
        )
      ),
      taken.deps.lines.join('\n')
    )
    // It is refused before the build, which can wait up to its timeout:
    assert.deepEqual(taken.deps.events, [])
    // One that delivers is taken:
    const delivering = await bench(deliverSpec)
    delivering.deps.readStack = async () => ({ ...STACK, push: 'deliver' })
    const ok = await runTest(
      delivering.deps,
      options(delivering.testFile, { surface: 'ios-app', stack: 'p01.json' })
    )
    assert.equal(ok.status, 'passed')
  })

  it('reads a --stack handle again after the build, and blocks on a stack gone meanwhile', async () => {
    const { deps, testFile } = await bench(spec("async () => 'passed'"))
    const reads: string[] = []
    deps.readStack = async ref => {
      reads.push(ref)
      if (reads.length === 1) return STACK
      // As readStackRef answers a stack id whose machine holds no handle:
      throw new Blocked('stack p07 has no handle: it is not up')
    }
    const answer = await runTest(
      deps,
      options(testFile, { surface: 'ios-app', stack: 'p07' })
    )
    assert.equal(answer.status, 'blocked')
    assert.equal(answer.exitCode, 2)
    assert.match(answer.reason ?? '', /stack p07 has no handle: it is not up/)
    assert.deepEqual(reads, ['p07', 'p07'])
    // Read again after the build, before any fixture:
    assert.deepEqual(deps.events, ['build'])

    // A handle whose push mode changed meanwhile is refused there too:
    const changed = await bench(spec("async () => 'passed'"))
    let read = 0
    changed.deps.readStack = async () =>
      ++read === 1 ? STACK : { ...STACK, push: 'deliver' }
    const refused = await runTest(
      changed.deps,
      options(changed.testFile, { surface: 'ios-app', stack: 'p07' })
    )
    assert.equal(refused.status, 'blocked')
    assert.match(refused.reason ?? '', /needs a capture-only stack; p07/)
    assert.deepEqual(changed.deps.events, ['build'])
  })

  it('refuses a capture scenario on a --stack that delivers, before the build', async () => {
    const { deps, testFile } = await bench(spec("async () => 'passed'"))
    deps.readStack = async () => ({ ...STACK, push: 'deliver' })
    const refused = await runTest(
      deps,
      options(testFile, { surface: 'ios-app', stack: 'p01.json' })
    )
    assert.equal(refused.status, 'blocked')
    assert.ok(
      deps.lines.some(line =>
        line.includes(
          'accounts/login/wallets#hello needs a capture-only stack; p07 delivers pushes through Firebase (bring one up with stack up, without --push deliver)'
        )
      ),
      deps.lines.join('\n')
    )
    assert.deepEqual(deps.events, [])
  })

  it("chooses each scenario's push mode from its own stack options", async () => {
    const perScenarioSpec = spec(
      "async () => 'passed'",
      "stackOptions: { other: { push: 'deliver' }, plain: { push: 'capture' } },",
      { other: "async () => 'passed'", plain: "async () => 'passed'" }
    )
    const modes: Record<string, unknown[]> = {}
    for (const scenario of ['hello', 'other', 'plain']) {
      const { deps, testFile } = await bench(perScenarioSpec)
      const seen: unknown[] = []
      deps.checkKeys = async needs => {
        seen.push(needs.push)
        return {}
      }
      deps.stackUp = async (checkout, withs, push) => {
        seen.push(push)
        return {
          id: 'e2e-paul_e2eHarness-20261204-120000',
          handle: push === 'deliver' ? { ...STACK, push: 'deliver' } : STACK
        }
      }
      const answer = await runTest(
        deps,
        options(testFile, { surface: 'ios-app', scenario })
      )
      assert.equal(answer.status, 'passed', answer.reason)
      modes[scenario] = seen
    }
    assert.deepEqual(modes, {
      hello: ['capture', 'capture'],
      other: ['deliver', 'deliver'],
      plain: ['capture', 'capture']
    })
  })

  it('keeps a scenario with no stack options on a capture-only stack', async () => {
    const { deps, testFile } = await bench(spec("async () => 'passed'"))
    const pushes: unknown[] = []
    deps.checkKeys = async needs => {
      pushes.push(needs.push)
      return {}
    }
    deps.stackUp = async (checkout, withs, push) => {
      pushes.push(push)
      return { id: 'e2e-paul_e2eHarness-20261204-120000', handle: STACK }
    }
    const answer = await runTest(
      deps,
      options(testFile, { surface: 'ios-app' })
    )
    assert.equal(answer.status, 'passed')
    assert.deepEqual(pushes, ['capture', 'capture'])
  })

  for (const [status, code] of [
    ['blocked', 2],
    ['harness-error', 3],
    ['unbaselined', 4],
    ['needs-review', 4]
  ] as const) {
    it(`answers the harness's ${status} with exit ${code}`, async () => {
      const { deps, testFile } = await bench(spec(`async () => '${status}'`))
      const answer = await runTest(deps, options(testFile, { stack: 'p07' }))
      assert.equal(answer.status, status)
      assert.equal(answer.exitCode, code)
      assert.equal(EXIT_CODES[status], code)
      assert.equal(result(answer.runDir).status, status)
    })
  }

  it('contains a stray rejection as a harness error, and still releases', async () => {
    // The stray event goes through a stand-in for the process, so the test
    // runner's own handler never sees it:
    const events = new EventEmitter()
    ;(globalThis as any).edgeE2eStrayTarget = events
    const stray = `async () => {
      setImmediate(() => globalThis.edgeE2eStrayTarget.emit('unhandledRejection', new Error('nobody awaited this')))
      await new Promise(() => undefined)
    }`
    const { fake, deps, testFile } = await bench(spec(stray))
    deps.containment = new Containment({ proc: events as any })
    const answer = await runTest(deps, options(testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'harness-error')
    assert.equal(answer.exitCode, 3)
    assert.match(
      answer.reason ?? '',
      /an unhandled rejection during the scenario: nobody awaited this/
    )
    assert.equal(fake.devices.leases.size, 0)
    const json = result(answer.runDir)
    assert.equal(json.status, 'harness-error')
    assert.deepEqual(json.runner.devices.phone.id, IOS)
  })

  it('records a Mason outage mid-step as runner.masonOutage, exit 3', async () => {
    const { fake, deps, testFile } = await bench()
    fake.devices.fail = ({ path }) =>
      path.endsWith('/tapOn')
        ? { status: 503, code: 'PEER_UNAVAILABLE', message: 'relinking' }
        : undefined
    const answer = await runTest(deps, options(testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'harness-error')
    assert.equal(answer.exitCode, 3)
    const json = result(answer.runDir)
    assert.deepEqual(json.runner.masonOutage, {
      code: 'PEER_UNAVAILABLE',
      call: `${IOS} tapOn`,
      during: 'scenario'
    })
    assert.match(
      json.reason,
      /^Mason was away \(PEER_UNAVAILABLE\) during phone-1@lab tapOn, away mid-step/
    )
    assert.equal(fake.devices.leases.size, 0)
  })

  /** Loses every connection of the first `times` launches, each on an attach of its own. */
  const loseLaunches = (
    fake: ReturnType<typeof fakeMason>,
    times: number
  ): void => {
    fake.devices.lose = ({ path }) =>
      path.endsWith('/commands/launchApp') &&
      fake.devices.seen.filter(row => row.path.endsWith('/attach')).length <=
        times
  }

  /** A scenario that writes one golden's candidate, then runs `then`. */
  const capturing = (then = ''): string =>
    spec(`async ctx => {
      ctx.capture('accounts/login/wallets#hello/wallets-listed-ios-phone-iPhone15-10x40-ios26', 'a capture')
      ${then}
    }`)

  const accepting = { stack: 'p07', acceptGoldens: ['wallets-listed'] }

  it('passes, and accepts goldens, after an outage that setup recovered from', async () => {
    const { fake, deps, testFile } = await bench(capturing())
    loseLaunches(fake, 1)
    const answer = await runTest(deps, options(testFile, accepting))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.equal(answer.exitCode, 0)
    const json = result(answer.runDir)
    assert.equal(json.status, 'passed')
    assert.equal(json.reason, undefined)
    assert.equal(json.runner.masonOutage, undefined)
    assert.equal(json.runner.accepted.length, 1)
    assert.equal(deps.store.objects.size, 1)
    // The log keeps it:
    assert.ok(
      deps.lines.some(line => line.startsWith(`launchApp failed on ${IOS}`))
    )
    assert.ok(
      deps.lines.includes(
        `Mason was away (ECONNRESET) during ${IOS} launchApp in setup (launch), which recovered: it does not decide the run`
      )
    )
    assert.equal(fake.devices.leases.size, 0)
  })

  it('ends as a harness error when setup does not recover from an outage', async () => {
    const { fake, deps, testFile } = await bench(capturing())
    loseLaunches(fake, 2)
    const answer = await runTest(deps, options(testFile, accepting))
    assert.equal(answer.status, 'harness-error')
    assert.equal(answer.exitCode, 3)
    const json = result(answer.runDir)
    assert.deepEqual(json.runner.masonOutage, {
      code: 'ECONNRESET',
      call: `${IOS} launchApp`,
      during: 'launch'
    })
    assert.equal(json.runner.setupFailed.phase, 'launch')
    assert.match(json.reason, /^Mason was away \(ECONNRESET\).*failed twice/)
    assert.ok(!deps.lines.some(line => line.includes('which recovered')))
    assert.equal(deps.store.objects.size, 0)
    assert.equal(fake.devices.leases.size, 0)
  })

  it('ends as a harness error on an outage in the scenario after a recovered one in setup', async () => {
    const { fake, deps, testFile } = await bench(
      capturing("await ctx.device('phone').tapOn({ text: 'x' })")
    )
    loseLaunches(fake, 1)
    fake.devices.fail = ({ path }) =>
      path.endsWith('/tapOn')
        ? { status: 503, code: 'PEER_UNAVAILABLE', message: 'relinking' }
        : undefined
    const answer = await runTest(deps, options(testFile, accepting))
    assert.equal(answer.status, 'harness-error')
    assert.equal(answer.exitCode, 3)
    // The scenario's outage, not setup's:
    assert.deepEqual(result(answer.runDir).runner.masonOutage, {
      code: 'PEER_UNAVAILABLE',
      call: `${IOS} tapOn`,
      during: 'scenario'
    })
    assert.equal(deps.store.objects.size, 0)
  })

  it('rides out a listing outage', async () => {
    const { fake, deps, testFile } = await bench()
    let listings = 0
    fake.devices.fail = ({ path }) =>
      path === 'devices' && ++listings <= 5
        ? { status: 503, code: 'PEER_UNAVAILABLE', message: 'relinking' }
        : undefined
    const answer = await runTest(deps, options(testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.ok(
      deps.lines.some(line => line.includes('Mason is away (PEER_UNAVAILABLE'))
    )
  })

  it('blocks at once when every iOS phone is excluded, before any build, stack or lease', async () => {
    const { fake, deps, testFile } = await bench()
    const answer = await runTest(
      deps,
      options(testFile, { excludeDevices: [IOS] })
    )
    // No build, no stack, no restore, no download:
    assert.deepEqual(deps.events, [])
    assert.deepEqual(
      fake.devices.seen.map(row => `${row.method} ${row.path}`),
      ['GET status', 'GET devices', 'GET leases']
    )
    assert.equal(answer.status, 'blocked')
    assert.equal(answer.exitCode, 2)
    assert.equal(
      answer.reason,
      `no physical ios-phone that is not excluded (excluded: ${IOS})`
    )
    assert.equal(
      fake.devices.seen.filter(
        row => row.method === 'POST' && row.path === 'leases'
      ).length,
      0
    )
    assert.deepEqual(result(answer.runDir).runner.setupFailed, {
      phase: 'lease',
      role: 'phone'
    })
    // The settings' list counts too:
    const second = await bench()
    second.deps.config.excludeDevices = [IOS]
    assert.equal(
      (await runTest(second.deps, options(second.testFile, { stack: 'p07' })))
        .status,
      'blocked'
    )
    assert.deepEqual(second.deps.events, [])
  })

  it('blocks at once when the target has no device of the class, before any build', async () => {
    const { fake, deps, testFile } = await bench()
    fake.devices.phones.splice(0, 1)
    const answer = await runTest(
      deps,
      options(testFile, { surface: 'ios-app' })
    )
    assert.equal(answer.status, 'blocked')
    assert.equal(answer.reason, 'no ios-phone on 127.0.0.1')
    assert.deepEqual(deps.events, [])
    // A simulator or a cloud phone of the class is no match either:
    fake.devices.addPhone({
      id: 'sim-1@lab',
      platform: 'ios',
      kind: 'simulator'
    })
    const again = await runTest(deps, options(testFile, { surface: 'ios-app' }))
    assert.equal(again.reason, 'no ios-phone on 127.0.0.1')
  })

  it('leases the larger iPhone only for a role that needs it', async () => {
    const plusSpec = FIXTURE_SPEC.replace(
      "{ role: 'phone', needs: { class: 'ios-phone' }",
      "{ role: 'phone', needs: { class: 'ios-phone-plus' }"
    )
    assert.notEqual(plusSpec, FIXTURE_SPEC)
    // No Plus on the target: blocked at once, naming the class.
    const missing = await bench(plusSpec)
    const blocked = await runTest(
      missing.deps,
      options(missing.testFile, { surface: 'ios-app', stack: 'p07' })
    )
    assert.equal(blocked.status, 'blocked')
    assert.equal(blocked.reason, 'no ios-phone-plus on 127.0.0.1')
    assert.deepEqual(missing.deps.events, [])

    // A Plus that is attached but busy is waited for, after the build:
    const busy = await bench(plusSpec)
    busy.fake.devices.addPhone({
      id: 'plus-3@lab',
      platform: 'ios',
      capabilities: { class: 'ios-phone-plus', features: [] }
    })
    busy.fake.devices.leases.set('lease-9@lab', {
      id: 'lease-9@lab',
      device: 'plus-3@lab',
      holder: 'key:other',
      label: 'someone',
      ttlSec: 60,
      state: 'active'
    })
    busy.fake.devices.phones.find(p => p.id === 'plus-3@lab')!.lease =
      'lease-9@lab'
    busy.deps.config.deviceWaitMinutes = 1
    const waited = await runTest(
      busy.deps,
      options(busy.testFile, { surface: 'ios-app', stack: 'p07' })
    )
    assert.equal(busy.deps.events[0], 'build')
    assert.equal(waited.reason, 'no free ios-phone-plus on 127.0.0.1')
    assert.ok(
      busy.deps.lines.includes(
        'no free ios-phone-plus on 127.0.0.1 yet; waiting up to 1 min'
      )
    )

    // With a Plus beside the iPhone, the Plus role takes the Plus:
    const plus = await bench(plusSpec)
    plus.fake.devices.addPhone({
      id: 'plus-3@lab',
      platform: 'ios',
      capabilities: { class: 'ios-phone-plus', features: [] }
    })
    const ran = await runTest(
      plus.deps,
      options(plus.testFile, { surface: 'ios-app', stack: 'p07' })
    )
    assert.equal(ran.status, 'passed', ran.reason)
    assert.equal(result(ran.runDir).runner.devices.phone.id, 'plus-3@lab')
    assert.equal(
      result(ran.runDir).runner.devices.phone.class,
      'ios-phone-plus'
    )

    // And an ios-phone role never takes it, even listed first:
    const iphone = await bench()
    iphone.fake.devices.phones.unshift({
      ...iphone.fake.devices.phones[0],
      id: 'plus-0@lab',
      name: 'plus-0',
      capabilities: { class: 'ios-phone-plus', features: [] }
    })
    const hello = await runTest(
      iphone.deps,
      options(iphone.testFile, { surface: 'ios-app', stack: 'p07' })
    )
    assert.equal(hello.status, 'passed', hello.reason)
    assert.equal(result(hello.runDir).runner.devices.phone.id, IOS)
  })

  it('does not block on a phone that is only busy: it builds, then waits for it', async () => {
    const { fake, deps, testFile } = await bench()
    fake.devices.leases.set('lease-9@lab', {
      id: 'lease-9@lab',
      device: IOS,
      holder: 'key:other',
      label: 'someone',
      ttlSec: 60,
      state: 'active'
    })
    fake.devices.phones[0].lease = 'lease-9@lab'
    deps.config.deviceWaitMinutes = 1
    const answer = await runTest(
      deps,
      options(testFile, { surface: 'ios-app' })
    )
    assert.deepEqual(deps.events.slice(0, 3), [
      'build',
      'stack up',
      'restore hello'
    ])
    assert.equal(answer.status, 'blocked')
    assert.equal(answer.reason, 'no free ios-phone on 127.0.0.1')
    assert.ok(
      deps.lines.includes(
        'no free ios-phone on 127.0.0.1 yet; waiting up to 1 min'
      )
    )
  })

  const PHASES: Array<
    [string, (b: Awaited<ReturnType<typeof bench>>) => void, object]
  > = [
    [
      'build',
      b => {
        b.deps.build = async () => {
          throw new Error('the build broke')
        }
      },
      {}
    ],
    [
      'stack',
      b => {
        b.deps.readStack = () => {
          throw new Error('no ledger')
        }
      },
      {}
    ],
    [
      'restore',
      b => {
        b.deps.control = () =>
          makeFakeControl({
            restoreWorld: async () => {
              throw new Error('restore failed')
            }
          })
      },
      {}
    ],
    [
      'lease',
      b => {
        b.fake.devices.fail = ({ path }) =>
          path === 'leases'
            ? { status: 502, code: 'DEVICE_ERROR', message: 'x' }
            : undefined
      },
      { role: 'phone' }
    ],
    [
      'installApp',
      b => {
        b.fake.devices.fail = ({ path }) =>
          path.endsWith('/apps')
            ? { status: 502, code: 'DEVICE_ERROR', message: 'devicectl' }
            : undefined
      },
      { role: 'phone', device: IOS }
    ],
    [
      'clearState',
      b => {
        b.fake.devices.fail = ({ path }) =>
          path.endsWith('/clearState')
            ? { status: 422, code: 'COMMAND_FAILED', message: 'x' }
            : undefined
      },
      { role: 'phone', device: IOS }
    ],
    [
      'stackLink',
      b => {
        b.fake.devices.visible = () => false
      },
      { role: 'phone', device: IOS }
    ],
    [
      'launch',
      b => {
        b.fake.devices.fail = ({ path }) =>
          path.endsWith('/launchApp')
            ? { status: 502, code: 'DEVICE_ERROR', message: 'x' }
            : undefined
      },
      { role: 'phone', device: IOS }
    ]
  ]
  for (const [phase, breakIt, where] of PHASES) {
    it(`records setupFailed in the ${phase} phase`, async () => {
      const b = await bench()
      breakIt(b)
      const answer = await runTest(
        b.deps,
        options(b.testFile, { stack: 'p07' })
      )
      assert.equal(answer.status, 'harness-error', answer.reason)
      const json = result(answer.runDir)
      assert.deepEqual(json.runner.setupFailed, { phase, ...where })
      assert.equal(json.spec, 'accounts/login/wallets')
      assert.equal(b.fake.devices.leases.size, 0)
    })
  }

  it("builds the checkout's CLI before the app, hands its session to a spec that declares cli, and closes it", async () => {
    const b = await bench(
      spec(
        `async ctx => {
          const answer = await ctx.cli.run(['account-info'], {})
          if (answer.code !== 0) throw new Error('cli failed')
        }`,
        'cli: true,'
      )
    )
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.deepEqual(b.deps.events, [
      'cli build',
      'build',
      'restore hello',
      'download 41',
      // The stack's name, and the stack's own cli pair:
      'cli open p07 stack-cli-key',
      'cli account-info',
      'cli close'
    ])
  })

  it('closes the CLI session when the scenario fails', async () => {
    const b = await bench(
      spec(
        `async () => {
          throw new Error('broken')
        }`,
        'cli: true,'
      )
    )
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'failed', answer.reason)
    assert.equal(b.deps.events.at(-1), 'cli close')
  })

  it('closes the CLI session when the containment cannot be installed', async () => {
    const b = await bench(spec('async () => undefined', 'cli: true,'))
    b.deps.containment = new Containment({ proc: new EventEmitter() as any })
    b.deps.containment.install = () => {
      throw new Error('no listeners')
    }
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'harness-error', answer.reason)
    assert.equal(b.deps.events.at(-1), 'cli close')
    assert.equal(b.fake.devices.leases.size, 0)
  })

  it('says so when the CLI session does not close after the containment failed', async () => {
    const b = await bench(spec('async () => undefined', 'cli: true,'))
    b.deps.containment = new Containment({ proc: new EventEmitter() as any })
    b.deps.containment.install = () => {
      throw new Error('no listeners')
    }
    b.deps.edgeCli = async () => ({
      open: () => ({
        run: async () => ({ code: 0, stdout: '', stderr: '' }),
        abort: () => {},
        withholdAnswers: () => {},
        close: async () => {
          throw new Error('engine wedged')
        }
      })
    })
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'harness-error', answer.reason)
    assert.ok(
      b.deps.lines.includes('the CLI session did not close: engine wedged')
    )
    assert.equal(b.fake.devices.leases.size, 0)
  })

  it('closes the CLI session while the containment is still installed', async () => {
    const b = await bench(spec('async () => undefined', 'cli: true,'))
    const events = new EventEmitter()
    b.deps.containment = new Containment({ proc: events as any })
    const listening: number[] = []
    b.deps.edgeCli = async () => ({
      open: () => ({
        run: async () => ({ code: 0, stdout: '', stderr: '' }),
        abort: () => {},
        withholdAnswers: () => {},
        close: async () => {
          listening.push(events.listenerCount('unhandledRejection'))
        }
      })
    })
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.deepEqual(listening, [1])
    assert.equal(events.listenerCount('unhandledRejection'), 0)
  })

  it('says so, and still finishes, when the CLI session does not close', async () => {
    const b = await bench(spec('async () => undefined', 'cli: true,'))
    b.deps.edgeCli = async () => ({
      open: () => ({
        run: async () => ({ code: 0, stdout: '', stderr: '' }),
        abort: () => {},
        withholdAnswers: () => {},
        close: async () => {
          throw new Error('engine wedged')
        }
      })
    })
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.ok(
      b.deps.lines.includes('the CLI session did not close: engine wedged')
    )
  })

  it('blocks a spec that takes a standing key and names a spend, with no build, stack or lease', async () => {
    const b = await bench(
      spec(
        "async ctx => { await ctx.standingKeys('wallet:bitcoin'); await ctx.cli.run(['spend'], {}) }",
        'cli: true,'
      )
    )
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'blocked', answer.reason)
    assert.match(
      answer.reason ?? '',
      /^tests\/accounts\/login\/wallets\.e2e\.ts:\d+: standing-spend: names the CLI command spend, which spends$/
    )
    assert.deepEqual(b.deps.events, [])
    assert.deepEqual(b.fake.devices.seen, [])
  })

  it("hands a CLI spec its standing keys, over the run's testing Space, and a spec without cli none", async () => {
    const withCli = await bench(
      spec(
        "async ctx => { if (typeof ctx.standingKeys !== 'function') throw new Error('no standing keys') }",
        'cli: true,'
      )
    )
    let stores = 0
    const testingStore = withCli.deps.testingStore
    withCli.deps.testingStore = async () => {
      ++stores
      return await testingStore()
    }
    const passed = await runTest(
      withCli.deps,
      options(withCli.testFile, { stack: 'p07' })
    )
    assert.equal(passed.status, 'passed', passed.reason)
    // Reached only when a scenario asks for a key:
    assert.equal(stores, 0)

    const asks = await bench(
      spec(
        "async ctx => { await ctx.standingKeys('wallet:bitcoin') }",
        'cli: true,'
      )
    )
    const blocked = await runTest(
      asks.deps,
      options(asks.testFile, { stack: 'p07' })
    )
    // The Space is empty (the fixture harness reads only an error's own
    // `status`, so a BlockedError fails here, where the real one blocks):
    assert.equal(blocked.status, 'failed', blocked.reason)
    assert.match(
      blocked.reason ?? '',
      /^Standing keys: the testing Space has no standing-keys\/index\.json/
    )

    const without = await bench(
      spec(
        "async ctx => { if (ctx.standingKeys !== undefined) throw new Error('standing keys without cli') }"
      )
    )
    const alone = await runTest(
      without.deps,
      options(without.testFile, { stack: 'p07' })
    )
    assert.equal(alone.status, 'passed', alone.reason)
  })

  it('records setupFailed in the cli phase, before any build, when the CLI does not build', async () => {
    const b = await bench(spec('async () => undefined', 'cli: true,'))
    b.deps.edgeCli = async () => {
      throw new HarnessFault('npm run build:cli failed (exit 1)')
    }
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'harness-error', answer.reason)
    assert.deepEqual(result(answer.runDir).runner.setupFailed, {
      phase: 'cli'
    })
    assert.deepEqual(b.deps.events, [])
  })

  it('records setupFailed in the cli phase, installs no containment and still releases, when the session does not open', async () => {
    const b = await bench(spec('async () => undefined', 'cli: true,'))
    b.deps.edgeCli = async () => ({
      open: () => {
        throw new Error('EACCES: /tmp')
      }
    })
    let installs = 0
    b.deps.containment = new Containment({ proc: new EventEmitter() as any })
    const install = b.deps.containment.install.bind(b.deps.containment)
    b.deps.containment.install = () => {
      ++installs
      return install()
    }
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'harness-error', answer.reason)
    assert.deepEqual(result(answer.runDir).runner.setupFailed, {
      phase: 'cli'
    })
    assert.equal(installs, 0)
    assert.equal(b.fake.devices.leases.size, 0)
  })

  it('blocks a spec that declares cli on a taken stack whose handle holds no key pairs of its own, before building anything', async () => {
    const b = await bench(spec('async () => undefined', 'cli: true,'))
    // A version 2 handle, from before stacks made their own pairs:
    b.deps.readStack = async () => STACK
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'blocked', answer.reason)
    assert.match(
      answer.reason ?? '',
      /^the handle given for stack p07 holds no key pairs of its own/
    )
    assert.deepEqual(b.deps.events, [])
  })

  it('still runs a spec that does not declare cli on a stack with no key pairs of its own', async () => {
    const b = await bench()
    b.deps.readStack = async () => STACK
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'passed', answer.reason)
  })

  it('blocks the cli phase when the stack it brought up answers no key pairs', async () => {
    const b = await bench(spec('async () => undefined', 'cli: true,'))
    b.deps.stackUp = async () => ({
      id: 'e2e-paul_e2eHarness-20261204-120000',
      handle: STACK
    })
    const answer = await runTest(b.deps, options(b.testFile))
    assert.equal(answer.status, 'blocked', answer.reason)
    assert.deepEqual(result(answer.runDir).runner.setupFailed, {
      phase: 'cli'
    })
    assert.ok(!b.deps.events.some(event => event.startsWith('cli open')))
  })

  it('hands a scenario its account functions, on its own CLI session, stack and clock', async () => {
    const b = await bench(
      spec(
        `async ctx => {
          const { username } = ctx.accounts.newCredentials()
          if (!username.startsWith('e2e-20261204-120000-')) throw new Error(username)
          await ctx.accounts.freshAccount()
          await ctx.accounts.freshAccount({ ipValidation: 'enforce' })
        }`,
        'cli: true,'
      )
    )
    // A clock on which every reading comes 30 s after the last:
    let time = 0
    b.deps.clock = () => (time += 30_000)
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.match(
      answer.reason ?? '',
      /^Fresh account: create-account and logout took 30 s together/
    )
    const events = b.deps.events.map(event =>
      event.replace(/--username=e2e-.*/, '--username=<fresh>')
    )
    assert.deepEqual(
      events.slice(events.indexOf('cli create-account --username=<fresh>')),
      [
        'cli create-account --username=<fresh>',
        'cli account-info',
        'ip validation bypass on p07',
        'cli engine-status',
        'cli create-account --username=<fresh>',
        'cli logout',
        'cli close'
      ]
    )
  })

  it('builds no CLI for a spec that does not declare cli', async () => {
    const b = await bench()
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.equal(
      b.deps.events.some(event => event.startsWith('cli')),
      false
    )
  })

  it('fetches a declared secret from Mason with the others, by name, and blocks one Mason lacks', async () => {
    const b = await bench(spec('async () => undefined', "secrets: ['ipApi'],"))
    const withWiring = (): void => {
      const env = {
        MASON_URL: TEST_MASON_URL,
        MASON_API_KEY: TEST_WORK_KEY,
        MASON_SECRETS_KEY: TEST_TESTER_KEY
      }
      const cli = { openMaster: b.fake.open }
      b.deps.checkKeys = runDepsOf(
        b.deps.config,
        wiringOf(env, cli),
        cli,
        () => undefined,
        env
      ).checkKeys
    }
    withWiring()
    let answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'blocked')
    assert.equal(
      answer.reason,
      "the spec declares the secret ipApi, which Mason's fixture-project project does not hold"
    )
    assert.deepEqual(b.deps.events, [])
    b.fake.addSecret('ipApi', 'test-declared-0001')
    withWiring()
    b.fake.requests.length = 0
    answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'passed', answer.reason)
    // The list, then each needed default variant by id, all with the tester key:
    const reads = b.fake.requests.filter(request =>
      request.path.startsWith('/api/v2/projects/fixture-project/secrets')
    )
    assert.ok(
      reads.every(
        request => request.authorization === `Bearer ${TEST_TESTER_KEY}`
      )
    )
    const byId = new Map(
      b.fake.secrets['fixture-project'].map(variant => [
        `/api/v2/projects/fixture-project/secrets/${variant.id}`,
        variant.name
      ])
    )
    assert.deepEqual(
      reads.map(request => byId.get(request.path) ?? 'list'),
      ['list', 'TESTING_SPACE', 'ipApi']
    )
  })

  it('records setupFailed in the handoff phase, blocked', async () => {
    const b = await bench(spec('async () => undefined', "secrets: ['ipApi'],"))
    b.deps.checkKeys = async () => ({ ipApi: 'test-ip-key-0001' })
    const harness = b.deps.load(b.testFile)
    b.deps.load = () => ({
      ...harness,
      harness: {
        ...harness.harness,
        handoffProblem: () => 'the handoff lacks something'
      }
    })
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'blocked')
    assert.deepEqual(result(answer.runDir).runner.setupFailed, {
      phase: 'handoff'
    })
    assert.equal(b.fake.devices.leases.size, 0)
  })

  it('blocks on a missing secret or surface before anything is procured', async () => {
    const b = await bench(spec('async () => undefined', "secrets: ['ipApi'],"))
    b.deps.config.apps = {}
    let answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(
      answer.reason,
      "the spec declares the secret ipApi, which the testing secrets' Mason project does not hold"
    )
    answer = await runTest(
      b.deps,
      options(b.testFile, {
        stack: 'p07',
        surface: 'web',
        apps: { 'edge-ios': 'x' }
      })
    )
    assert.match(
      answer.reason ?? '',
      /the spec has no surface web; it has ios-app, android-app/
    )
    assert.equal(answer.exitCode, 2)
    assert.deepEqual(b.deps.events, [])
    // An android surface by name:
    b.deps.config.apps = { 'edge-android': 'co.edgesecure.app' }
    b.deps.checkKeys = async () => ({ ipApi: 'test-ip-key-0001' })
    const android = await runTest(
      b.deps,
      options(b.testFile, { stack: 'p07', surface: 'android-app' })
    )
    assert.equal(android.status, 'passed', android.reason)
    assert.equal(result(android.runDir).runner.devices.phone.id, ANDROID)
  })

  it("takes each app id from --app, else the settings, else the build's bundle id, and blocks an override naming another app", async () => {
    const appIds = (b: Awaited<ReturnType<typeof bench>>): string[] =>
      b.fake.devices.commands
        .filter(command => command.name === 'clearState')
        .map(command => command.body?.appId)
    const withBundle = (bundleId: string): typeof BUILD => ({
      ...BUILD,
      builds: {
        ...BUILD.builds,
        ios: { ...BUILD.builds.ios, bundleId }
      }
    })
    // No --app and no settings: Mason's record of the build names it.
    const recorded = await bench()
    recorded.deps.config.apps = {}
    recorded.deps.build = async () => withBundle('co.edgesecure.e2e')
    let answer = await runTest(
      recorded.deps,
      options(recorded.testFile, { stack: 'p07' })
    )
    assert.equal(answer.status, 'passed', answer.reason)
    assert.deepEqual(appIds(recorded), ['co.edgesecure.e2e'])
    // An override that names the recorded app is taken:
    const same = await bench()
    same.deps.build = async () => withBundle('co.edgesecure.app')
    answer = await runTest(same.deps, options(same.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.deepEqual(appIds(same), ['co.edgesecure.app'])
    // One that names another app blocks, before a stack or a lease: the
    // build installs the recorded app, not the override's.
    const other = await bench()
    other.deps.build = async () => withBundle('app.edge.develop')
    answer = await runTest(
      other.deps,
      options(other.testFile, { stack: 'p07' })
    )
    assert.equal(answer.status, 'blocked')
    assert.equal(
      answer.reason,
      `the settings' apps.edge-ios (co.edgesecure.app) names another app than Mason's ios build ${BUILD.builds.ios.id}, which is app.edge.develop: drop it, or add or drop --production`
    )
    answer = await runTest(
      other.deps,
      options(other.testFile, {
        stack: 'p07',
        apps: { 'edge-ios': 'co.edgesecure.given' }
      })
    )
    assert.equal(answer.status, 'blocked')
    assert.match(
      String(answer.reason),
      /^--app edge-ios=co\.edgesecure\.given names another app than Mason's ios build/
    )
    assert.deepEqual(appIds(other), [])
    assert.equal(other.fake.devices.leases.size, 0)
    // A build with no recorded app takes the settings, and --app before them:
    const set = await bench()
    set.deps.build = async () => withBundle('')
    answer = await runTest(set.deps, options(set.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'passed', answer.reason)
    answer = await runTest(
      set.deps,
      options(set.testFile, {
        stack: 'p07',
        apps: { 'edge-ios': 'co.edgesecure.given' }
      })
    )
    assert.equal(answer.status, 'passed', answer.reason)
    assert.deepEqual(appIds(set), ['co.edgesecure.app', 'co.edgesecure.given'])
    // A build Mason recorded no bundle id for blocks before a stack or a lease:
    const bare = await bench()
    bare.deps.config.apps = {}
    bare.deps.build = async () => withBundle('')
    answer = await runTest(bare.deps, options(bare.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'blocked')
    assert.equal(
      answer.reason,
      `no app id for edge-ios: Mason's ios build ${BUILD.builds.ios.id} records no bundle id; pass --app edge-ios=<id>`
    )
    assert.deepEqual(result(answer.runDir).runner.setupFailed, {
      phase: 'build'
    })
    assert.deepEqual(appIds(bare), [])
    assert.equal(bare.fake.devices.leases.size, 0)
  })

  it('names the app ids of each kind, and blocks a kind with no build', () => {
    const builds = {
      ios: { ...BUILD.builds.ios, bundleId: 'co.edgesecure.ios' },
      android: { ...BUILD.builds.android, bundleId: 'co.edgesecure.droid' }
    }
    assert.deepEqual(
      appIdsOf(['edge-ios', 'edge-android'], { builds }, {}, {}),
      { 'edge-ios': 'co.edgesecure.ios', 'edge-android': 'co.edgesecure.droid' }
    )
    const noRecord = {
      ...builds,
      android: { ...builds.android, bundleId: undefined }
    }
    assert.throws(
      () => appIdsOf(['edge-android'], { builds: noRecord }, {}, {}),
      {
        name: 'Blocked',
        message: `no app id for edge-android: Mason's android build ${builds.android.id} records no bundle id; pass --app edge-android=<id>`
      }
    )
    assert.throws(() => appIdsOf(['edge-web'], { builds }, {}, {}), {
      name: 'Blocked',
      message: 'no app id for edge-web: pass --app edge-web=<id>'
    })
    assert.deepEqual(
      appIdsOf(['edge-web'], { builds }, { 'edge-web': 'given' }, {}),
      { 'edge-web': 'given' }
    )
  })

  it('blocks a load that fails, writing no result outside a run directory', async () => {
    const b = await bench()
    b.deps.load = () => {
      throw Object.assign(new Error('harness is version 1'), {
        name: 'HarnessFault'
      })
    }
    const answer = await runTest(b.deps, options(b.testFile))
    assert.equal(answer.status, 'harness-error')
    assert.equal(answer.exitCode, 3)
    assert.equal(answer.runDir, '')
  })

  it('fetches the pinned goldens and accepts candidates into the run stage', async () => {
    const accepting = `async ctx => {
      ctx.capture('accounts/login/wallets#hello/wallets-listed-ios-phone-iPhone15-10x40-ios26', 'a new capture')
      return 'unbaselined'
    }`
    const b = await bench(spec(accepting))
    const pinned =
      'accounts/login/wallets#hello/wallets-listed-ios-phone-iPhone15-10x40-ios26'
    const pin = join(b.checkout, 'e2e', 'goldens', 'edge', `${pinned}.sha256`)
    mkdirSync(dirname(pin), { recursive: true })
    const old = Buffer.from('the old golden')
    writeFileSync(pin, `${sha256Of(old)}\n`)
    b.deps.store.objects.set(
      objectKey('master', 'edge', pinned, sha256Of(old)),
      old
    )
    const answer = await runTest(
      b.deps,
      options(b.testFile, { stack: 'p07', acceptGoldens: ['wallets-listed'] })
    )
    assert.equal(answer.status, 'unbaselined')
    assert.equal(answer.exitCode, 4)
    assert.ok(
      readFileSync(join(answer.runDir, 'goldens-in', `${pinned}.png`)).equals(
        old
      )
    )
    const sha = sha256Of(Buffer.from('a new capture'))
    assert.equal(readFileSync(pin, 'utf8'), `${sha}\n`)
    assert.ok(
      b.deps.store.objects.has(
        objectKey('paul_e2eHarness', 'edge', pinned, sha)
      )
    )
    assert.deepEqual(result(answer.runDir).runner.accepted, [pinned])
    // Into develop: refused before anything is leased.
    const d = await bench(spec(accepting))
    d.deps.build = async () => ({
      ...BUILD,
      composition: {
        ...BUILD.composition,
        gui: { ...BUILD.composition.gui, ref: 'develop' }
      }
    })
    const refused = await runTest(
      d.deps,
      options(d.testFile, { stack: 'p07', acceptGoldens: ['wallets-listed'] })
    )
    assert.equal(refused.status, 'blocked')
    assert.match(refused.reason ?? '', /never develop/)
    assert.deepEqual(result(refused.runDir).runner.setupFailed, {
      phase: 'build'
    })
    // With --production: refused before the build, since a stage's goldens
    // are the develop app's.
    const p = await bench(spec(accepting))
    let built = false
    p.deps.build = async () => {
      built = true
      return BUILD
    }
    const production = await runTest(
      p.deps,
      options(p.testFile, {
        stack: 'p07',
        acceptGoldens: ['wallets-listed'],
        production: true
      })
    )
    assert.equal(production.status, 'blocked')
    assert.equal(
      production.reason,
      "--accept-goldens is refused with --production: a stage's goldens are the develop app's"
    )
    assert.equal(built, false)
    assert.equal(p.fake.devices.leases.size, 0)
  })

  it('picks the first surface whose classes the target lists, and blocks when none is', () => {
    const needs: any = {
      surfaces: [
        {
          surface: 'ios-app',
          roles: [{ role: 'phone', class: 'ios-phone' }],
          apps: ['edge-ios']
        },
        {
          surface: 'android-app',
          roles: [{ role: 'phone', class: 'android-phone' }],
          apps: ['edge-android']
        }
      ]
    }
    assert.equal(
      pickSurface(needs, new Set(['android-phone'])).surface,
      'android-app'
    )
    assert.throws(
      () => pickSurface(needs, new Set()),
      /lists no device for any surface \(ios-app: ios-phone; android-app: android-phone\)/
    )
    const composed = compositionOf({
      ...BUILD,
      composition: {
        ...BUILD.composition,
        modules: [
          { module: 'edge-core-js', ref: 'x', commit: 'f'.repeat(40) } as any,
          {
            module: 'edge-sync-client',
            ref: '1.2.3',
            registry: { version: '1.2.3' }
          } as any,
          { module: 'zcash-native', ref: 'r' } as any
        ]
      }
    })
    assert.deepEqual(composed, {
      'edge-react-gui': 'c'.repeat(40),
      'edge-core-js': 'f'.repeat(40),
      'edge-sync-client': 'npm:1.2.3',
      'zcash-native': 'npm:r'
    })
    // A spec reads the same format through core's npmPinned:
    assert.equal(npmPinned(composed, 'edge-sync-client'), true)
    assert.equal(npmPinned(composed, 'edge-core-js'), false)
  })

  it('blocks a role whose class does not run on its surface', async () => {
    const odd = `
export default {
  id: 'x/y/z',
  surfaces: { 'ios-app': { devices: [{ role: 'phone', needs: { class: 'android-phone' }, simulator: 'never' }] } },
  scenarios: { z: async () => undefined }
}
`
    const b = await bench(odd)
    const answer = await runTest(
      b.deps,
      options(b.testFile, { surface: 'ios-app', stack: 'p07' })
    )
    assert.equal(
      answer.reason,
      "role phone's class android-phone does not run on ios-app"
    )
  })

  it('releases a lease granted under its label that it never got the answer for', async () => {
    const { fake, deps, testFile } = await bench()
    const inner = fake.answer
    fake.answer = async request => {
      const answer = await inner(request)
      if (
        request.method === 'POST' &&
        request.url.pathname.endsWith('/leases')
      ) {
        // A person's lease carrying this run's label, which is not the run's:
        const label = JSON.parse(request.body!.toString('utf8')).holder
        fake.devices.leases.set('lease-8@lab', {
          id: 'lease-8@lab',
          device: 'phone-2@lab',
          holder: 'account:7',
          label,
          ttlSec: 60,
          state: 'active'
        })
        // The grant is made, but its answer never reaches the run:
        return envelope({
          status: 502,
          code: 'DEVICE_ERROR',
          message: 'the answer was lost'
        })
      }
      return answer
    }
    const answer = await runTest(deps, options(testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'harness-error')
    assert.ok(
      deps.lines.includes(
        'released phone-1@lab (lease lease-1@lab, granted to this run without its answer reaching it)'
      ),
      deps.lines.join('\n')
    )
    // Only the account's lease is left:
    assert.deepEqual([...fake.devices.leases.keys()], ['lease-8@lab'])
    // Another key's lease under another label is left alone too:
    const second = await bench()
    second.fake.devices.leases.set('lease-9@lab', {
      id: 'lease-9@lab',
      device: 'phone-2@lab',
      holder: 'key:other',
      label: 'edge-e2e someone-else',
      ttlSec: 60,
      state: 'active'
    })
    await runTest(second.deps, options(second.testFile, { stack: 'p07' }))
    assert.ok(second.fake.devices.leases.has('lease-9@lab'))
  })

  it('lists the leases once more when the first listing fails, and releases each on its own', async () => {
    const once = await bench()
    let listings = 0
    once.fake.devices.fail = ({ method, path }) =>
      method === 'GET' && path === 'leases' && ++listings === 1
        ? { status: 400, code: 'USAGE', message: 'no' }
        : undefined
    await runTest(once.deps, options(once.testFile, { stack: 'p07' }))
    assert.equal(listings, 2)
    assert.deepEqual(
      once.deps.lines.filter(line => line.startsWith('could not list')),
      ["could not list this run's leases (trying once more): no (USAGE)"]
    )
    const twice = await bench()
    twice.fake.devices.fail = ({ method, path }) =>
      method === 'GET' && path === 'leases'
        ? { status: 400, code: 'USAGE', message: 'no' }
        : undefined
    await runTest(twice.deps, options(twice.testFile, { stack: 'p07' }))
    assert.equal(
      twice.deps.lines.filter(line => line.startsWith('could not list')).length,
      2
    )
    // One release that fails does not stop the next:
    const both = await bench()
    const inner = both.fake.answer
    both.fake.answer = async request => {
      const answer = await inner(request)
      if (
        request.method === 'POST' &&
        request.url.pathname.endsWith('/leases')
      ) {
        // A second lease of this run's, as an earlier lost answer left it:
        const label = JSON.parse(request.body!.toString('utf8')).holder
        both.fake.devices.leases.set('lease-7@lab', {
          id: 'lease-7@lab',
          device: 'phone-2@lab',
          holder: 'key:mine',
          label,
          ttlSec: 60,
          state: 'active'
        })
        return envelope({
          status: 502,
          code: 'DEVICE_ERROR',
          message: 'the answer was lost'
        })
      }
      return answer
    }
    both.fake.devices.fail = ({ method, path }) =>
      method === 'DELETE' && path === 'leases/lease-1@lab'
        ? { status: 400, code: 'USAGE', message: 'stuck' }
        : undefined
    await runTest(both.deps, options(both.testFile, { stack: 'p07' }))
    assert.ok(
      both.deps.lines.some(line =>
        line.startsWith('could not release phone-1@lab (lease lease-1@lab): ')
      )
    )
    assert.ok(
      both.deps.lines.includes(
        'released phone-2@lab (lease lease-7@lab, granted to this run without its answer reaching it)'
      )
    )
  })

  it('lists the leases once after an outage, which the watch has ridden out already', async () => {
    const b = await bench()
    b.fake.devices.fail = ({ method, path }) =>
      method === 'GET' && path === 'leases'
        ? { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'restarting' }
        : undefined
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'harness-error')
    assert.deepEqual(
      b.deps.lines.filter(line => line.startsWith('could not list')),
      ["could not list this run's leases: restarting (DAEMON_UNAVAILABLE)"]
    )
  })

  it('says at the end that a lease had ended during the run, not that it was released', async () => {
    const b = await bench()
    b.fake.devices.fail = ({ path }) =>
      path.endsWith('/commands/tapOn')
        ? { status: 409, code: 'LEASE_EXPIRED', message: 'lease gone' }
        : undefined
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.notEqual(answer.status, 'passed')
    assert.ok(
      b.deps.lines.includes(
        'the lease lease-1@lab on phone-1@lab had already ended'
      ),
      b.deps.lines.join('\n')
    )
    assert.ok(!b.deps.lines.some(line => line.startsWith('released')))
  })

  describe('with images in the photo library', () => {
    const ELEVEN = JSON.stringify(
      Object.fromEntries('abcdefghijk'.split('').map(name => [name, name]))
    )
    /** A run whose scenario adds eleven images, then does `then`. */
    const photosBench = async (
      then: string,
      fakes: FakePhotosOptions = {}
    ): Promise<Awaited<ReturnType<typeof bench>> & { photos: FakePhotos }> => {
      const b = await bench(
        spec(
          `async ctx => { await ctx.photoLibrary.addAll(${ELEVEN}); ${then} }`,
          'photos: true,'
        )
      )
      const photos = makeFakePhotos(fakes)
      givePhotos(b.deps, photos)
      return { ...b, photos }
    }
    const states = (runDir: string): string[] =>
      JSON.parse(readFileSync(join(runDir, 'photos.json'), 'utf8')).images.map(
        ({ state }: { state: string }) => state
      )
    const REMOVED = Array(11).fill('removed')

    it('removes them however the scenario ends, before the phone is released', async () => {
      const cases: Array<[string, string, string | undefined]> = [
        ["return 'passed'", 'passed', undefined],
        [
          "throw Object.assign(new Error('no Send scene'), { status: 'failed' })",
          'failed',
          'no Send scene'
        ]
      ]
      for (const [then, status, reason] of cases) {
        const b = await photosBench(then)
        const answer = await runTest(
          b.deps,
          options(b.testFile, { stack: 'p07' })
        )
        assert.equal(answer.status, status, b.deps.lines.join('\n'))
        assert.equal(answer.reason, reason)
        assert.deepEqual(states(answer.runDir), REMOVED)
        assert.equal(b.photos.pictures.length, 0)
        const at = (text: string): number =>
          b.deps.lines.findIndex(line => line.includes(text))
        assert.ok(at('11 of 11 image(s) removed') < at('released phone-1@lab'))
        // The scenario's attach and the cleanup's capture nothing:
        const { handoffDevices } = result(answer.runDir)
        assert.equal(handoffDevices.phone.attach.artifacts, 'none')
        assert.equal(handoffDevices.phone.attach.discardReports, true)
      }
    })

    it('captures nothing at a failed step outside the app, in setup or in the cleanup', async () => {
      const b = await photosBench(
        `const phone = ctx.device('phone')
        await phone.pressKey({ key: 'Home' })
        await phone.tapOn({ text: 'nowhere' })`
      )
      /** What Mason was told to capture as each step ran. */
      const captures: unknown[] = []
      b.fake.devices.fail = ({ path }) => {
        if (!path.includes('/commands/')) return undefined
        captures.push((b.fake.devices.phones[0].attached as any).artifacts)
        return path.endsWith('/tapOn')
          ? { status: 422, code: 'COMMAND_FAILED', message: 'not found' }
          : undefined
      }
      const answer = await runTest(
        b.deps,
        options(b.testFile, { stack: 'p07' })
      )
      assert.notEqual(answer.status, 'passed')
      assert.ok(captures.length > 3)
      assert.deepEqual([...new Set(captures)], ['none'])
      assert.deepEqual(states(answer.runDir), REMOVED)
    })

    it('is a harness error that keeps the scenario’s reason when one is left', async () => {
      const b = await photosBench("throw new Error('no Send scene')", {
        miscount: 1
      })
      const answer = await runTest(
        b.deps,
        options(b.testFile, { stack: 'p07' })
      )
      assert.equal(answer.status, 'harness-error')
      assert.match(
        answer.reason ?? '',
        /^no Send scene; left in the phone's photo library: a \(not deleted\), b .*, k \(not deleted\)$/
      )
      assert.equal(result(answer.runDir).reason, answer.reason)
      assert.deepEqual(states(answer.runDir), Array(11).fill('left'))
    })

    it('releases the phone and takes the stack down when photos.json cannot be written', async () => {
      let runDir = ''
      const b = await photosBench("return 'passed'", {
        before: (command, { appId }) => {
          if (command !== 'launchApp' || appId !== 'com.apple.mobileslideshow')
            return
          const file = join(runDir, 'photos.json')
          rmSync(file, { force: true, recursive: true })
          mkdirSync(file)
        }
      })
      const { devices } = b.deps
      b.deps.devices = dir => {
        runDir = dir
        return devices(dir)
      }
      const answer = await runTest(b.deps, options(b.testFile))
      assert.equal(answer.status, 'passed', answer.reason)
      assert.match(
        b.deps.lines.join('\n'),
        /^photo library: could not write photos\.json: Error: EISDIR/m
      )
      assert.equal(b.photos.pictures.length, 0)
      assert.equal(b.fake.devices.leases.size, 0)
      const downs = b.deps.events.filter(event =>
        event.startsWith('stack down')
      )
      assert.equal(downs.length, 1)
    })

    it('is a harness error that names them on a second signal, also after a pass', async () => {
      const signals = fakeSignals()
      const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-second-signal-'))
      let clock = 0
      let atExit: any
      const b = await photosBench("return 'passed'", {
        before: (command, { appId }) => {
          if (command !== 'launchApp' || appId !== 'com.apple.mobileslideshow')
            return
          if (atExit != null) return
          signals.send('SIGINT')
          clock = SIGNAL_ECHO_MS + 1
          signals.send('SIGINT')
          assert.deepEqual(signals.exits, [130])
          atExit = result(runDir)
        }
      })
      b.deps.signals = signals
      const { now } = b.deps
      b.deps.now = () => new Date(now().getTime() + clock)
      await runTest(b.deps, options(b.testFile, { stack: 'p07', runDir }))
      assert.equal(atExit.status, 'harness-error')
      assert.match(
        atExit.reason,
        /left in the phone's photo library: a \(not deleted\), .*k \(not deleted\)/
      )
    })

    it('removes them on a signal while the scenario still taps, then releases', async () => {
      const signals = fakeSignals()
      ;(globalThis as any).edgeE2eSignals = signals
      const b = await photosBench(
        `globalThis.edgeE2eSignals.send('SIGTERM');
        for (;;) await ctx.device('phone').tapOn({ text: 'mine' })`
      )
      b.deps.signals = signals
      let leasedAtExit = -1
      const atExit = signals.exited.then(() => {
        leasedAtExit = b.fake.devices.leases.size
      })
      const answer = await runTest(
        b.deps,
        options(b.testFile, { stack: 'p07' })
      )
      await atExit
      assert.deepEqual(signals.exits, [143])
      assert.equal(leasedAtExit, 0)
      assert.equal(answer.reason, 'interrupted by SIGTERM')
      assert.deepEqual(states(answer.runDir), REMOVED)
      const { calls } = b.photos
      const opened = calls.findIndex(
        ({ params }) => params.appId === 'com.apple.mobileslideshow'
      )
      assert.ok(opened > 0)
      assert.ok(
        calls.slice(opened).every(({ params }) => params.text !== 'mine')
      )
    })
  })

  it('has Mason keep no picture of a key, however the scenario ends', async () => {
    const tap = "await ctx.device('phone').tapOn({ text: 'Next' })"
    const cases: Array<[string, string, RegExp]> = [
      ['a failed step', tap, /not found/],
      ['a throw', "throw new Error('no field')", /no field/],
      [
        'a signal',
        `globalThis.edgeE2eSignals.send('SIGTERM'); ${tap}`,
        /interrupted by SIGTERM/
      ]
    ]
    for (const [how, then, reason] of cases) {
      for (const showsKeys of [true, false]) {
        const b = await bench(
          spec(`async ctx => { ${then} }`, `showsKeys: ${String(showsKeys)},`)
        )
        const signals = fakeSignals()
        ;(globalThis as any).edgeE2eSignals = signals
        b.deps.signals = signals
        /** What Mason was told to keep as each step ran. */
        const kept = new Set<string>()
        b.fake.devices.fail = ({ path }) => {
          if (!path.includes('/commands/')) return undefined
          const { artifacts, discardReports } = b.fake.devices.phones[0]
            .attached as any
          kept.add(`${String(artifacts)} ${String(discardReports)}`)
          return path.endsWith('/tapOn')
            ? { status: 422, code: 'COMMAND_FAILED', message: 'not found' }
            : undefined
        }
        const answer = await runTest(
          b.deps,
          options(b.testFile, { stack: 'p07' })
        )
        assert.match(answer.reason ?? '', reason, how)
        // Without the flag Mason's default holds, a capture of every failure:
        assert.deepEqual(
          [...kept],
          [showsKeys ? 'none true' : 'undefined undefined'],
          how
        )
      }
    }
  })

  describe('with a key or a seed on the screen', () => {
    /** A run of a scenario that shows a key, then does `then`, by its events. */
    const keyBench = async (
      then: string,
      showsKeys = true
    ): Promise<
      Awaited<ReturnType<typeof bench>> & { events: string[]; taps: string[] }
    > => {
      const b = await bench(
        spec(
          `async ctx => { globalThis.edgeE2eEvents.push('key shows'); ${then} }`,
          `showsKeys: ${String(showsKeys)},`
        )
      )
      const { events } = b.deps
      const taps: string[] = []
      ;(globalThis as any).edgeE2eEvents = events
      b.fake.devices.fail = ({ method, path }) => {
        if (path.endsWith('/commands/tapOn')) taps.push(path)
        if (path.endsWith('/commands/killApp')) {
          const { artifacts } = b.fake.devices.phones[0].attached as any
          events.push(`kill ${String(artifacts)}`)
        }
        if (method === 'DELETE' && path.startsWith('leases/'))
          events.push('release')
        return undefined
      }
      return { ...b, events, taps }
    }
    /** What happened to the phone and the stack from when the key showed. */
    const since = (events: string[]): string[] =>
      events
        .slice(events.indexOf('key shows') + 1)
        .map(event => event.replace(/^stack down .*/, 'stack down'))
    const MAY_SHOW = `${IOS} may still show a key or a seed`

    it('stops the app before the phone is released, however the scenario ends', async () => {
      const tap = "await ctx.device('phone').tapOn({ text: 'Next' })"
      for (const [then, status] of [
        ["return 'passed'", 'passed'],
        ["throw new Error('no field')", 'failed'],
        [
          `globalThis.edgeE2eSignals.send('SIGTERM'); for (let i = 0; i < 50; ++i) ${tap}`,
          'harness-error'
        ]
      ]) {
        const signals = fakeSignals()
        ;(globalThis as any).edgeE2eSignals = signals
        const b = await keyBench(then)
        b.deps.signals = signals
        const answer = await runTest(b.deps, options(b.testFile))
        assert.equal(answer.status, status, answer.reason)
        assert.doesNotMatch(answer.reason ?? '', /may still show/)
        assert.deepEqual(since(b.events), [
          'kill none',
          'release',
          'stack down'
        ])
        // The scenario has lost its phone by then: of its 50 taps only one in
        // flight at the signal was sent.
        assert.ok(b.taps.length <= 1, `${b.taps.length} taps were sent`)
      }
      // Without the flag nothing is on the screen to hide:
      const plain = await keyBench("return 'passed'", false)
      await runTest(plain.deps, options(plain.testFile))
      assert.deepEqual(since(plain.events), ['release', 'stack down'])
    })

    it('asks again for a phone that Mason did not answer for, and gives up after three times', async () => {
      const signal = "globalThis.edgeE2eSignals.send('SIGTERM')"
      for (const then of ["return 'passed'", signal]) {
        for (const lost of [1, 2, 3]) {
          const signals = fakeSignals()
          ;(globalThis as any).edgeE2eSignals = signals
          const b = await keyBench(then)
          b.deps.signals = signals
          const { fail } = b.fake.devices
          let attaches = 0
          b.fake.devices.fail = request => {
            if (
              b.events.includes('key shows') &&
              request.path.endsWith('/attach') &&
              ++attaches <= lost
            )
              return {
                status: 503,
                code: 'DAEMON_UNAVAILABLE',
                message: 'gone'
              }
            return fail?.(request)
          }
          const answer = await runTest(b.deps, options(b.testFile))
          const how = `${then}, ${lost} lost: ${b.deps.lines.join('\n')}`
          const isHidden = lost < 3
          assert.equal(attaches, Math.min(lost + 1, 3), how)
          assert.deepEqual(
            since(b.events),
            [...(isHidden ? ['kill none'] : []), 'release', 'stack down'],
            how
          )
          assert.equal(
            answer.status,
            isHidden && then !== signal ? 'passed' : 'harness-error',
            how
          )
          assert.equal((answer.reason ?? '').includes(MAY_SHOW), !isHidden, how)
        }
      }
    })

    it('is a harness error that still releases and takes the stack down when the app does not stop', async () => {
      for (const how of ['fails', 'hangs']) {
        const b = await keyBench("return 'passed'")
        b.deps.hideKeysMs = how === 'hangs' ? 20 : undefined
        const { devices } = b.deps
        b.deps.devices = dir => {
          const client = devices(dir)
          return {
            ...client,
            attach: async (...args) => {
              if (!b.events.includes('key shows'))
                return await client.attach(...args)
              if (how === 'hangs') await new Promise(() => {})
              throw new Error('no session')
            }
          }
        }
        const answer = await runTest(b.deps, options(b.testFile))
        assert.equal(answer.status, 'harness-error')
        assert.equal(answer.reason, MAY_SHOW)
        assert.equal(result(answer.runDir).reason, MAY_SHOW)
        assert.deepEqual(since(b.events), ['release', 'stack down'])
        assert.match(
          b.deps.lines.join('\n'),
          how === 'hangs'
            ? /could not stop the app that shows a key: no answer within 0\.02 s/
            : /could not stop the app that shows a key: no session/
        )
      }
    })
  })

  const STACK_DOWN = 'stack down e2e-paul_e2eHarness-20261204-120000'

  for (const [signal, code] of [
    ['SIGHUP', 129],
    ['SIGINT', 130],
    ['SIGTERM', 143]
  ] as const) {
    it(`releases its leases and takes its stack down once on ${signal}, then exits ${code}`, async () => {
      const b = await bench(spec('async () => undefined', 'cli: true,'))
      const signals = fakeSignals()
      b.deps.signals = signals
      let leasedAtExit = -1
      let downsAtExit = -1
      // A signal with the phones leased and the stack up, as the scenario
      // is about to start:
      b.deps.edgeCli = async () => ({
        open: () => {
          signals.send(signal)
          return {
            run: async () => ({ code: 0, stdout: '', stderr: '' }),
            abort: () => {},
            withholdAnswers: () => {},
            close: async () => {
              await signals.exited
            }
          }
        }
      })
      const atExit = signals.exited.then(() => {
        leasedAtExit = b.fake.devices.leases.size
        downsAtExit = b.deps.events.filter(event => event === STACK_DOWN).length
      })
      const answer = await runTest(b.deps, options(b.testFile))
      await atExit
      assert.deepEqual(signals.exits, [code])
      assert.equal(leasedAtExit, 0)
      assert.equal(downsAtExit, 1)
      // The result names the signal, not what the released leases broke:
      assert.equal(answer.status, 'harness-error')
      assert.equal(answer.reason, `interrupted by ${signal}`)
      const written = result(answer.runDir)
      assert.equal(written.reason, `interrupted by ${signal}`)
      assert.equal(written.runner.setupFailed, undefined)
      // The run's own end did not clean up again:
      assert.equal(
        b.deps.events.filter(event => event === STACK_DOWN).length,
        1
      )
      assert.ok(
        b.deps.lines.includes(
          `${signal}: releasing this run's leases and its stack, then exiting`
        )
      )
      // Its handlers came off:
      assert.equal(signals.handlers.get('SIGINT')?.size, 0)
      assert.equal(signals.handlers.get('SIGTERM')?.size, 0)
    })
  }

  /** What result.json held as the process exited, or undefined. */
  const resultAtExit = async (
    signals: { exited: Promise<number> },
    runDir: string
  ): Promise<any> => {
    await signals.exited
    const file = join(runDir, 'result.json')
    return existsSync(file) ? result(runDir) : undefined
  }

  it('brings no stack up after a signal during the build, and says why the run ended', async () => {
    for (const settles of [true, false]) {
      const b = await bench()
      const signals = fakeSignals()
      b.deps.signals = signals
      let release = (): void => {}
      b.deps.build = async () => {
        signals.send('SIGINT')
        // A build still going when the process exits, or one that ends:
        if (!settles)
          await new Promise<void>(resolve => {
            release = resolve
          })
        return BUILD
      }
      const runDir = join(b.checkout, `run-${String(settles)}`)
      const atExit = resultAtExit(signals, runDir)
      const running = runTest(b.deps, options(b.testFile, { runDir }))
      const written = await atExit
      release()
      const answer = await running
      assert.deepEqual(signals.exits, [130])
      assert.equal(written.status, 'harness-error')
      assert.equal(written.reason, 'interrupted by SIGINT')
      assert.equal(written.runner.setupFailed, undefined)
      assert.equal(answer.reason, 'interrupted by SIGINT')
      assert.deepEqual(
        b.deps.events.filter(event => /^(stack|restore)/.test(event)),
        []
      )
      assert.equal(b.fake.devices.leases.size, 0)
      assert.ok(b.deps.lines.includes('harness-error: interrupted by SIGINT'))
    }
  })

  it('takes down a stack still coming up at a signal, once its bring-up has settled', async () => {
    for (const outcome of ['stopped', 'up'] as const) {
      const b = await bench()
      const signals = fakeSignals()
      b.deps.signals = signals
      const up = b.deps.stackUp
      b.deps.stackUp = async (checkout, withs, push, given) => {
        const answer = await up(checkout, withs, push, given)
        signals.send('SIGTERM')
        assert.equal(given?.signal?.aborted, true)
        // Its machine's creation is still in flight for a while:
        await new Promise(resolve => setTimeout(resolve, 50))
        assert.ok(!b.deps.events.includes(STACK_DOWN))
        b.deps.events.push('bring-up settled')
        if (outcome === 'stopped') throw given?.signal?.reason
        return answer
      }
      const runDir = join(b.checkout, `run-${outcome}`)
      const atExit = resultAtExit(signals, runDir)
      await runTest(b.deps, options(b.testFile, { runDir }))
      assert.equal((await atExit).reason, 'interrupted by SIGTERM')
      assert.deepEqual(signals.exits, [143])
      assert.deepEqual(
        b.deps.events.filter(event => event !== 'build'),
        ['stack up', 'bring-up settled', STACK_DOWN]
      )
    }
  })

  it('asks for no lease after a signal that lands during the device listing', async () => {
    const b = await bench()
    const signals = fakeSignals()
    b.deps.signals = signals
    // The lease step's listing, after the download; the first was the check's:
    b.fake.devices.fail = ({ method, path }) => {
      if (
        method === 'GET' &&
        path === 'devices' &&
        b.deps.events.some(event => event.startsWith('download'))
      )
        signals.send('SIGINT')
      return undefined
    }
    const answer = await runTest(b.deps, options(b.testFile))
    assert.deepEqual(signals.exits, [130])
    assert.equal(answer.reason, 'interrupted by SIGINT')
    assert.ok(
      !b.fake.devices.seen.some(
        row => row.method === 'POST' && row.path === 'leases'
      )
    )
    assert.equal(b.fake.devices.leases.size, 0)
    assert.equal(b.deps.events.filter(event => event === STACK_DOWN).length, 1)
  })

  it('waits for a lease request in flight at a signal, and releases it before the client closes', async () => {
    const b = await bench()
    const signals = fakeSignals()
    b.deps.signals = signals
    const { devices } = b.deps
    let leasedAtClose = -1
    b.deps.devices = runDir => {
      const client = devices(runDir)
      return {
        ...client,
        lease: async (id, given) => {
          signals.send('SIGTERM')
          // On its way to Mason, which grants it after the signal:
          await new Promise(resolve => setTimeout(resolve, 50))
          return await client.lease(id, given)
        },
        close: async () => {
          leasedAtClose = b.fake.devices.leases.size
          await client.close()
        }
      }
    }
    const answer = await runTest(b.deps, options(b.testFile))
    assert.deepEqual(signals.exits, [143])
    assert.equal(answer.reason, 'interrupted by SIGTERM')
    assert.equal(leasedAtClose, 0)
    assert.equal(b.fake.devices.leases.size, 0)
    assert.ok(b.deps.lines.some(line => line.startsWith(`released ${IOS} `)))
    // Nothing was installed on it:
    assert.ok(!b.fake.devices.seen.some(row => row.path.includes('install')))
  })

  it('sends a lease request riding an outage no more after a signal', async () => {
    const b = await bench()
    const signals = fakeSignals()
    b.deps.signals = signals
    b.fake.devices.fail = ({ method, path }) =>
      method === 'POST' && path === 'leases'
        ? { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'restarting' }
        : undefined
    const { sleep } = b.deps
    b.deps.sleep = async ms => {
      signals.send('SIGINT')
      await sleep(ms)
    }
    const answer = await runTest(b.deps, options(b.testFile))
    assert.deepEqual(signals.exits, [130])
    assert.equal(answer.reason, 'interrupted by SIGINT')
    assert.equal(
      b.fake.devices.seen.filter(
        row => row.method === 'POST' && row.path === 'leases'
      ).length,
      1
    )
  })

  it('keeps a pass when the CLI session closes at a signal before the cleanup has ended', async () => {
    const b = await bench(spec('async () => undefined', 'cli: true,'))
    const signals = fakeSignals()
    b.deps.signals = signals
    b.deps.edgeCli = async () => ({
      open: () => ({
        run: async () => ({ code: 0, stdout: '', stderr: '' }),
        abort: () => {},
        withholdAnswers: () => {},
        close: async () => {
          signals.send('SIGINT')
        }
      })
    })
    b.deps.stackDown = async () => {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    const runDir = join(b.checkout, 'closed')
    const atExit = resultAtExit(signals, runDir)
    const answer = await runTest(b.deps, options(b.testFile, { runDir }))
    const written = await atExit
    assert.deepEqual(signals.exits, [130])
    for (const row of [written, answer]) {
      assert.equal(row.status, 'passed')
      assert.equal(row.reason, undefined)
    }
  })

  it('records an accept a signal cut short, and starts no further checkpoint', async () => {
    for (const fails of [false, true]) {
      // A second checkpoint's candidate, beside the first's:
      const b = await bench(
        capturing(
          `ctx.capture('accounts/login/wallets#hello/wallets-again-ios-phone-iPhone15-10x40-ios26', 'another')`
        )
      )
      const signals = fakeSignals()
      b.deps.signals = signals
      const { devices, store } = b.deps
      let onClosed = (): void => {}
      const closed = new Promise<void>(resolve => {
        onClosed = resolve
      })
      b.deps.devices = runDir => {
        const client = devices(runDir)
        return {
          ...client,
          close: async () => {
            await client.close()
            onClosed()
          }
        }
      }
      const { put } = store
      store.put = async (key, bytes) => {
        signals.send('SIGINT')
        // The upload outlasts the rest of the cleanup, whose last call is
        // the client's close:
        await closed
        await new Promise(resolve => setTimeout(resolve, 50))
        if (fails) throw new Error('the bucket fell over')
        await put(key, bytes)
      }
      const runDir = join(b.checkout, 'accepting')
      const atExit = resultAtExit(signals, runDir)
      await runTest(
        b.deps,
        options(b.testFile, {
          stack: 'p07',
          acceptGoldens: ['wallets-listed', 'wallets-again'],
          runDir
        })
      )
      const written = await atExit
      assert.deepEqual(signals.exits, [130])
      assert.equal(written.status, 'passed')
      assert.equal(written.reason, undefined)
      assert.equal(written.runner.acceptInterrupted, 'interrupted by SIGINT')
      assert.equal(store.objects.size, fails ? 0 : 1)
      const accepted: string[] = written.runner.accepted
      assert.equal(accepted.length, fails ? 0 : 1)
      if (!fails) assert.match(accepted[0], /wallets-listed/)
      assert.equal(
        b.deps.lines.includes('after the signal: the bucket fell over'),
        fails
      )
      assert.ok(
        b.deps.lines.some(line =>
          line.startsWith('accepting goldens was interrupted by SIGINT;')
        )
      )
    }
  })

  it('keeps an outcome settled before a signal, which still sets the exit code', async () => {
    const failing = await bench(
      spec(`async () => { throw new Error('the wallet list is empty') }`)
    )
    const broken = await bench()
    broken.deps.build = async () => {
      throw new Error('the compiler fell over')
    }
    broken.deps.checkKeys = async () => ({})
    for (const [b, expected] of [
      [failing, { reason: /the wallet list is empty/, setupFailed: undefined }],
      [
        broken,
        { reason: /the compiler fell over/, setupFailed: { phase: 'build' } }
      ]
    ] as const) {
      const alone = await runTest(b.deps, options(b.testFile))
      assert.match(String(alone.reason), expected.reason)
      const signals = fakeSignals()
      b.deps.signals = signals
      // A signal during the run's own cleanup, as the client closes:
      const { devices } = b.deps
      b.deps.devices = runDir => {
        const client = devices(runDir)
        return {
          ...client,
          close: async () => {
            signals.send('SIGTERM')
            await client.close()
          }
        }
      }
      const runDir = join(b.checkout, 'interrupted')
      const atExit = resultAtExit(signals, runDir)
      const answer = await runTest(b.deps, options(b.testFile, { runDir }))
      assert.deepEqual(signals.exits, [143])
      assert.equal(answer.status, alone.status)
      const written = await atExit
      assert.equal(written.status, alone.status)
      assert.equal(written.reason, alone.reason)
      assert.deepEqual(written.runner.setupFailed, expected.setupFailed)
    }
  })

  it('keeps the harness’s checkpoints when a signal lands as the CLI session closes', async () => {
    const b = await bench(spec('async () => undefined', 'cli: true,'))
    const signals = fakeSignals()
    b.deps.signals = signals
    b.deps.edgeCli = async () => ({
      open: () => ({
        run: async () => ({ code: 0, stdout: '', stderr: '' }),
        abort: () => {},
        withholdAnswers: () => {},
        close: async () => {
          signals.send('SIGINT')
          await signals.exited
        }
      })
    })
    const runDir = join(b.checkout, 'closing')
    const atExit = resultAtExit(signals, runDir)
    await runTest(b.deps, options(b.testFile, { runDir }))
    const written = await atExit
    assert.deepEqual(signals.exits, [130])
    assert.ok(Array.isArray(written.checkpoints), JSON.stringify(written))
    assert.equal(written.status, 'passed')
  })

  it('never runs the scenario after a signal sent as its CLI session opens', async () => {
    const b = await bench(spec('async () => undefined', 'cli: true,'))
    const { load } = b.deps
    let ran = false
    b.deps.load = file => {
      const loaded = load(file)
      return {
        ...loaded,
        harness: {
          ...loaded.harness,
          runScenario: async (...args) => {
            ran = true
            return await loaded.harness.runScenario(...args)
          }
        }
      }
    }
    const signals = fakeSignals()
    b.deps.signals = signals
    b.deps.edgeCli = async () => ({
      open: () => {
        signals.send('SIGINT')
        return {
          run: async () => ({ code: 0, stdout: '', stderr: '' }),
          abort: () => {},
          withholdAnswers: () => {},
          close: async () => {}
        }
      }
    })
    await runTest(b.deps, options(b.testFile))
    assert.deepEqual(signals.exits, [130])
    assert.equal(ran, false)
  })

  it('accepts no golden after a signal during the scenario', async () => {
    const mark = '__edgeE2eSignal'
    const b = await bench(capturing(`globalThis.${mark}()`))
    const signals = fakeSignals()
    b.deps.signals = signals
    ;(globalThis as any)[mark] = () => {
      signals.send('SIGINT')
    }
    try {
      const answer = await runTest(b.deps, options(b.testFile, accepting))
      assert.deepEqual(signals.exits, [130])
      assert.equal(answer.reason, 'interrupted by SIGINT')
      assert.equal(b.deps.store.objects.size, 0)
      assert.equal(result(answer.runDir).runner.accepted, undefined)
    } finally {
      Reflect.deleteProperty(globalThis, mark)
    }
  })

  it('listens on the process itself by default, only while it runs', async () => {
    const b = await bench()
    const counts = (): number[] => [
      process.listenerCount('SIGHUP'),
      process.listenerCount('SIGINT'),
      process.listenerCount('SIGTERM')
    ]
    const before = counts()
    let during: number[] = []
    const { control } = b.deps
    b.deps.control = handle => {
      during = counts()
      return control(handle)
    }
    const answer = await runTest(b.deps, options(b.testFile))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.deepEqual(
      during,
      before.map(count => count + 1)
    )
    assert.deepEqual(counts(), before)
  })

  it('waits for no bring-up that has chosen no id yet, since it makes no machine', async () => {
    const b = await bench()
    const signals = fakeSignals()
    b.deps.signals = signals
    b.deps.stackUp = async (_checkout, _withs, _push, given) => {
      signals.send('SIGINT')
      await signals.exited
      throw given?.signal?.reason
    }
    const answer = await runTest(b.deps, options(b.testFile))
    assert.deepEqual(signals.exits, [130])
    assert.equal(answer.reason, 'interrupted by SIGINT')
    assert.ok(!b.deps.events.includes(STACK_DOWN))
  })

  it('exits at once on a second signal during a bring-up, with the result written', async () => {
    const b = await bench()
    const signals = fakeSignals()
    b.deps.signals = signals
    b.deps.stackUp = async (_checkout, _withs, _push, given) => {
      given?.onId?.('e2e-paul_e2eHarness-20261204-120000')
      signals.send('SIGINT')
      b.deps.sleep(SIGNAL_ECHO_MS).catch(() => undefined)
      signals.send('SIGINT')
      assert.deepEqual(signals.exits, [130])
      throw given?.signal?.reason
    }
    const runDir = join(b.checkout, 'run')
    const atExit = resultAtExit(signals, runDir)
    await runTest(b.deps, options(b.testFile, { runDir }))
    assert.equal((await atExit).reason, 'interrupted by SIGINT')
  })

  it('exits at once on a second signal, still cleaning up only once', async () => {
    const b = await bench(spec('async () => undefined', 'cli: true,'))
    const signals = fakeSignals()
    b.deps.signals = signals
    b.deps.edgeCli = async () => ({
      open: () => {
        signals.send('SIGINT')
        // Past the echo window, so this is a second signal:
        b.deps.sleep(SIGNAL_ECHO_MS).catch(() => undefined)
        signals.send('SIGTERM')
        return {
          run: async () => ({ code: 0, stdout: '', stderr: '' }),
          abort: () => {},
          withholdAnswers: () => {},
          close: async () => {}
        }
      }
    })
    await runTest(b.deps, options(b.testFile))
    assert.equal(signals.exits[0], 143)
    assert.deepEqual(signals.exits, [143, 130])
    assert.ok(
      b.deps.lines.includes(
        'SIGTERM again: exiting without waiting for the cleanup'
      )
    )
    assert.equal(b.deps.events.filter(event => event === STACK_DOWN).length, 1)
  })

  it('takes the same signal again at once as one keypress, which npm forwards', async () => {
    const b = await bench(spec('async () => undefined', 'cli: true,'))
    const signals = fakeSignals()
    b.deps.signals = signals
    let leasedAtExit = -1
    b.deps.edgeCli = async () => ({
      open: () => {
        // The terminal's SIGINT and the one npm forwards:
        signals.send('SIGINT')
        signals.send('SIGINT')
        b.deps.sleep(SIGNAL_ECHO_MS - 1).catch(() => undefined)
        signals.send('SIGINT')
        return {
          run: async () => ({ code: 0, stdout: '', stderr: '' }),
          abort: () => {},
          withholdAnswers: () => {},
          close: async () => {
            await signals.exited
          }
        }
      }
    })
    const atExit = signals.exited.then(() => {
      leasedAtExit = b.fake.devices.leases.size
    })
    await runTest(b.deps, options(b.testFile))
    await atExit
    assert.deepEqual(signals.exits, [130])
    assert.equal(leasedAtExit, 0)
    assert.equal(
      b.deps.lines.some(line => line.includes('again')),
      false
    )
    assert.equal(b.deps.events.filter(event => event === STACK_DOWN).length, 1)
  })

  it('listens for signals only while it runs, and never exits by itself', async () => {
    const b = await bench()
    const signals = fakeSignals()
    b.deps.signals = signals
    let listening = 0
    const control = b.deps.control
    b.deps.control = handle => {
      listening = signals.handlers.get('SIGINT')?.size ?? 0
      return control(handle)
    }
    const answer = await runTest(b.deps, options(b.testFile))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.equal(listening, 1)
    assert.equal(signals.handlers.get('SIGINT')?.size, 0)
    assert.equal(signals.handlers.get('SIGTERM')?.size, 0)
    assert.deepEqual(signals.exits, [])
    assert.equal(b.deps.events.filter(event => event === STACK_DOWN).length, 1)
  })

  it('still exits when its stack does not come down after a signal', async () => {
    const b = await bench(spec('async () => undefined', 'cli: true,'))
    const signals = fakeSignals()
    b.deps.signals = signals
    b.deps.stackDown = async () => {
      throw new Error('mason away')
    }
    b.deps.edgeCli = async () => ({
      open: () => {
        signals.send('SIGTERM')
        return {
          run: async () => ({ code: 0, stdout: '', stderr: '' }),
          abort: () => {},
          withholdAnswers: () => {},
          close: async () => {
            await signals.exited
          }
        }
      }
    })
    await runTest(b.deps, options(b.testFile))
    assert.deepEqual(signals.exits, [143])
    assert.ok(
      b.deps.lines.some(line =>
        line.startsWith('could not take down e2e-paul_e2eHarness-')
      )
    )
  })

  it('takes its stack down and writes its result when the Mason client does not close', async () => {
    const b = await bench()
    const { devices } = b.deps
    b.deps.devices = runDir => {
      const client = devices(runDir)
      return {
        ...client,
        close: async () => {
          await client.close()
          throw new Error('socket wedged')
        }
      }
    }
    const answer = await runTest(b.deps, options(b.testFile))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.equal(result(answer.runDir).status, 'passed')
    assert.ok(
      b.deps.lines.includes('the Mason client did not close: socket wedged')
    )
    assert.ok(
      b.deps.events.includes('stack down e2e-paul_e2eHarness-20261204-120000')
    )
  })

  it('ends blocked (exit 2) when the devices target refuses the key mid-scenario', async () => {
    const { fake, deps, testFile } = await bench()
    fake.devices.fail = ({ path }) => {
      if (path.endsWith('/commands/tapOn'))
        fake.devices.key = 'a-revoked-key-0001'
      return undefined
    }
    const answer = await runTest(deps, options(testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'blocked')
    assert.equal(answer.exitCode, 2)
    assert.match(
      answer.reason ?? '',
      /answered 401 to the devices target assertVisible: your work key \(MASON_API_KEY\) needs testDevices\.lease/
    )
  })

  it('hides every remembered secret in result.json', async () => {
    remember('test-secret-in-a-reason-0001')
    try {
      const { deps, testFile } = await bench(
        spec(
          "async () => { throw new Error('saw test-secret-in-a-reason-0001') }"
        )
      )
      // Before the teardown too, where a killed runner would leave the file:
      let atTeardown = ''
      const { stackDown } = deps
      deps.stackDown = async id => {
        const { runsDir } = deps.config
        const [run] = readdirSync(runsDir)
        atTeardown = readFileSync(join(runsDir, run, 'result.json'), 'utf8')
        await stackDown(id)
      }
      const answer = await runTest(deps, options(testFile))
      assert.equal(answer.status, 'failed')
      assert.match(atTeardown, /"reason": "saw <hidden>"/)
      const text = readFileSync(join(answer.runDir, 'result.json'), 'utf8')
      assert.equal(text.includes('test-secret-in-a-reason-0001'), false)
      assert.match(text, /saw <hidden>/)
      assert.equal(answer.reason, 'saw <hidden>')
    } finally {
      forgetAll()
    }
  })

  it('checks the testing key up front only when the scenario has pins or accepts goldens', async () => {
    const asked: boolean[] = []
    const plain = await bench()
    plain.deps.checkKeys = async needs => {
      asked.push(needs.goldens)
      return {}
    }
    await runTest(plain.deps, options(plain.testFile, { stack: 'p07' }))
    await runTest(
      plain.deps,
      options(plain.testFile, {
        stack: 'p07',
        acceptGoldens: ['wallets-listed']
      })
    )
    const pinned = await bench()
    const pin = join(
      pinned.checkout,
      'e2e',
      'goldens',
      'edge',
      'accounts/login/wallets#hello/wallets-listed-android-phone-Pixel6Pro-10x40-android16.sha256'
    )
    mkdirSync(dirname(pin), { recursive: true })
    writeFileSync(pin, `${'a'.repeat(64)}\n`)
    pinned.deps.checkKeys = async needs => {
      asked.push(needs.goldens)
      throw Object.assign(
        new Error(
          "secret testingSpace is not among Mason's fixture-project secrets (TESTING_SPACE)"
        ),
        { name: 'Blocked' }
      )
    }
    // An Android pin counts for both surfaces, as an iPhone's reference:
    pinned.deps.config.apps = { 'edge-android': 'co.edgesecure.app' }
    const blocked = await runTest(
      pinned.deps,
      options(pinned.testFile, { stack: 'p07', surface: 'android-app' })
    )
    assert.deepEqual(asked, [false, true, true])
    assert.equal(blocked.status, 'blocked')
    assert.equal(pinned.deps.events.length, 0)
    pinned.deps.config.apps = { 'edge-ios': 'co.edgesecure.app' }
    await runTest(
      pinned.deps,
      options(pinned.testFile, { stack: 'p07', surface: 'ios-app' })
    )
    assert.deepEqual(asked, [false, true, true, true])
  })

  it('accepts no goldens after a Mason outage or a refused key', async () => {
    const writing = `async ctx => {
      ctx.capture('accounts/login/wallets#hello/wallets-listed-ios-phone-iPhone15-10x40-ios26', 'a capture')
      for (const text of ['x', 'y'])
        try { await ctx.device('phone').tapOn({ text }) } catch (error) {}
      return 'unbaselined'
    }`
    const outage = await bench(spec(writing))
    outage.fake.devices.fail = ({ path }) =>
      path.endsWith('/tapOn')
        ? { status: 503, code: 'PEER_UNAVAILABLE', message: 'relinking' }
        : undefined
    const one = await runTest(
      outage.deps,
      options(outage.testFile, {
        stack: 'p07',
        acceptGoldens: ['wallets-listed']
      })
    )
    assert.equal(one.status, 'harness-error')
    assert.equal(outage.deps.store.objects.size, 0)
    assert.ok(
      outage.deps.lines.some(line => line.startsWith('not accepting goldens'))
    )
    const refused = await bench(spec(writing))
    refused.fake.devices.fail = ({ path }) => {
      if (path.endsWith('/tapOn'))
        refused.fake.devices.key = 'a-revoked-key-0001'
      return undefined
    }
    const two = await runTest(
      refused.deps,
      options(refused.testFile, {
        stack: 'p07',
        acceptGoldens: ['wallets-listed']
      })
    )
    assert.equal(two.status, 'blocked')
    assert.equal(refused.deps.store.objects.size, 0, two.reason)
  })

  it('redacts each string of result.json before it is written as JSON', () => {
    remember('test-secret-with-"quote"-0001')
    try {
      assert.deepEqual(
        hideValues({
          a: ['x test-secret-with-"quote"-0001'],
          b: 1,
          c: null,
          d: { e: 'test-secret-with-"quote"-0001' }
        }),
        {
          a: ['x <hidden>'],
          b: 1,
          c: null,
          d: { e: '<hidden>' }
        }
      )
      // The JSON text holds it escaped, which hide() on the text alone misses:
      assert.equal(
        hide(JSON.stringify({ e: 'test-secret-with-"quote"-0001' })).includes(
          '<hidden>'
        ),
        false
      )
    } finally {
      forgetAll()
    }
  })

  it('accepts goldens only from a run that passed, waits for review, or failed only on goldens', async () => {
    const writing = (outcome: string): string => `async ctx => {
      ctx.capture('accounts/login/wallets#hello/wallets-listed-ios-phone-iPhone15-10x40-ios26', 'a capture')
      ${outcome}
    }`
    const failed = await bench(
      spec(writing("throw new Error('the app crashed')"))
    )
    const answer = await runTest(
      failed.deps,
      options(failed.testFile, {
        stack: 'p07',
        acceptGoldens: ['wallets-listed']
      })
    )
    assert.equal(answer.status, 'failed')
    assert.equal(failed.deps.store.objects.size, 0)
    assert.ok(
      failed.deps.lines.includes(
        'not accepting goldens: the run is failed, not only on golden layers'
      )
    )
    assert.equal(
      JSON.parse(readFileSync(join(answer.runDir, 'result.json'), 'utf8'))
        .runner.accepted,
      undefined
    )
    const passed = await bench(spec(writing('')))
    await runTest(
      passed.deps,
      options(passed.testFile, {
        stack: 'p07',
        acceptGoldens: ['wallets-listed']
      })
    )
    assert.equal(passed.deps.store.objects.size, 1)
  })

  it("accepts none of an earlier run's candidates from a directory used again", async () => {
    const b = await bench(capturing())
    const runDir = join(b.checkout, 'again')
    // The same phone, before its owner changed its resolution:
    const old = join(
      runDir,
      'goldens',
      'accounts/login/wallets#hello/wallets-listed-ios-phone-iPhone15-20x80-ios26.png'
    )
    mkdirSync(dirname(old), { recursive: true })
    writeFileSync(old, 'an earlier capture')
    const answer = await runTest(
      b.deps,
      options(b.testFile, { ...accepting, runDir })
    )
    assert.equal(answer.status, 'passed', answer.reason)
    assert.deepEqual(result(runDir).runner.accepted, [
      'accounts/login/wallets#hello/wallets-listed-ios-phone-iPhone15-10x40-ios26'
    ])
    assert.equal(b.deps.store.objects.size, 1)
  })

  it("fetches only the leased device's own pin for a checkpoint it has one for", async () => {
    const b = await bench()
    const write = (key: string, bytes: Buffer): void => {
      const pin = join(b.checkout, 'e2e', 'goldens', 'edge', `${key}.sha256`)
      mkdirSync(dirname(pin), { recursive: true })
      writeFileSync(pin, `${sha256Of(bytes)}\n`)
      b.deps.store.objects.set(
        objectKey('develop', 'edge', key, sha256Of(bytes)),
        bytes
      )
    }
    write(
      'accounts/login/wallets#hello/wallets-listed-ios-phone-iPhone15-10x40-ios26',
      Buffer.from('on 26')
    )
    write(
      'accounts/login/wallets#hello/wallets-listed-ios-phone-iPhone15-10x40-ios27',
      Buffer.from('on 27')
    )
    write(
      'accounts/login/wallets#hello/wallets-listed-android-phone-Pixel6Pro-10x40-android16',
      Buffer.from('android')
    )
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'passed', answer.reason)
    const dir = join(
      answer.runDir,
      'goldens-in',
      'accounts',
      'login',
      'wallets#hello'
    )
    assert.deepEqual(readdirSync(dir), [
      'wallets-listed-ios-phone-iPhone15-10x40-ios26.png'
    ])
    assert.ok(
      readFileSync(
        join(dir, 'wallets-listed-ios-phone-iPhone15-10x40-ios26.png')
      ).equals(Buffer.from('on 26'))
    )
    // On iOS 27 the other pin is the one:
    const c = await bench()
    c.fake.devices.phones[0].osVersion = '27.0.1'
    const pin = join(
      c.checkout,
      'e2e',
      'goldens',
      'edge',
      'accounts/login/wallets#hello/wallets-listed-ios-phone-iPhone15-10x40-ios27.sha256'
    )
    mkdirSync(dirname(pin), { recursive: true })
    writeFileSync(pin, `${sha256Of(Buffer.from('on 27'))}\n`)
    c.deps.store.objects.set(
      objectKey(
        'master',
        'edge',
        'accounts/login/wallets#hello/wallets-listed-ios-phone-iPhone15-10x40-ios27',
        sha256Of(Buffer.from('on 27'))
      ),
      Buffer.from('on 27')
    )
    const on27 = await runTest(c.deps, options(c.testFile, { stack: 'p07' }))
    assert.equal(on27.status, 'passed', on27.reason)
    assert.ok(
      existsSync(
        join(
          on27.runDir,
          'goldens-in',
          'accounts',
          'login',
          'wallets#hello',
          'wallets-listed-ios-phone-iPhone15-10x40-ios27.png'
        )
      )
    )
    // A pin for the device's OS that no stage holds blocks after the lease, naming it, and the lease is released:
    const d = await bench()
    const missing = join(
      d.checkout,
      'e2e',
      'goldens',
      'edge',
      'accounts/login/wallets#hello/wallets-listed-ios-phone-iPhone15-10x40-ios26.sha256'
    )
    mkdirSync(dirname(missing), { recursive: true })
    writeFileSync(missing, `${'b'.repeat(64)}\n`)
    const blocked = await runTest(d.deps, options(d.testFile, { stack: 'p07' }))
    assert.equal(blocked.status, 'blocked')
    assert.match(
      blocked.reason ?? '',
      /golden accounts\/login\/wallets#hello\/wallets-listed-ios-phone-iPhone15-10x40-ios26 is pinned at b{64}/
    )
    assert.equal(d.fake.devices.leases.size, 0)
  })

  it("blocks a device with no OS version: the harness needs each role's OS", async () => {
    const plain = await bench()
    plain.fake.devices.phones[0].osVersion = undefined
    const blocked = await runTest(
      plain.deps,
      options(plain.testFile, { stack: 'p07' })
    )
    assert.equal(blocked.status, 'blocked')
    assert.equal(
      blocked.reason,
      `${IOS} reports no OS version; the harness needs each role's OS (and its goldens' keys, <class>-<Model>-<width>x<height>-<os><major>, need it too)`
    )
    assert.deepEqual(result(blocked.runDir).runner.setupFailed, {
      phase: 'lease',
      role: 'phone'
    })
    assert.equal(plain.fake.devices.leases.size, 0)
  })

  it('takes the model from the hardware, never from the name an owner gave the phone', async () => {
    const b = await bench()
    b.fake.devices.phones[0].name = "Someone's iPhone 16"
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'passed', answer.reason)
    const { phone } = result(answer.runDir).handoffDevices
    assert.equal(phone.model, 'iPhone15')
    assert.ok(!JSON.stringify(phone).includes('Someone'))
    // Without a hardware model, the name does not stand in for it:
    const c = await bench()
    c.fake.devices.phones[0].name = 'iPhone 15'
    c.fake.devices.phones[0].model = undefined
    const blocked = await runTest(
      c.deps,
      options(c.testFile, { surface: 'ios-app', stack: 'p07' })
    )
    assert.equal(blocked.status, 'blocked')
    assert.match(blocked.reason ?? '', /reports no model/)
  })

  it('blocks a device whose model is missing or unknown', async () => {
    for (const [model, said] of [
      [undefined, 'reports no model'],
      [
        'iPhone99,9',
        'reports the model iPhone99,9, which e2e/runner/models.json does not name'
      ]
    ] as const) {
      const b = await bench()
      b.fake.devices.phones[0].model = model
      const answer = await runTest(
        b.deps,
        options(b.testFile, { surface: 'ios-app', stack: 'p07' })
      )
      assert.equal(answer.status, 'blocked')
      assert.equal(
        answer.reason,
        `${IOS} ${said}; its goldens' keys, <class>-<Model>-<width>x<height>-<os><major>, need its marketing name`
      )
      // At once: no build, no stack, no lease:
      assert.deepEqual(b.deps.events, [])
      assert.equal(
        b.fake.devices.seen.some(
          row => row.method === 'POST' && row.path === 'leases'
        ),
        false
      )
    }
  })

  it('picks a surface it can lease a phone for, else blocks on the first', async () => {
    const b = await bench()
    const [iPhone, pixel] = b.fake.devices.phones
    iPhone.model = 'iPhone99,9'
    const answer = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.equal(result(answer.runDir).surface, 'android-app')
    // With no such surface, the block names the first one's phone:
    pixel.model = undefined
    const blocked = await runTest(b.deps, options(b.testFile, { stack: 'p07' }))
    assert.equal(blocked.status, 'blocked')
    assert.match(
      blocked.reason ?? '',
      /^phone-1@lab reports the model iPhone99/
    )
  })

  it('blocks on a held phone whose model has no name, though none is leased', async () => {
    const b = await bench()
    const phone: LanePhone = {
      label: 'edge-e2e lane-things',
      held: {
        device: {
          id: IOS,
          platform: 'ios',
          osVersion: '26.1',
          model: 'iPhone99,9'
        },
        handle: {
          id: IOS,
          lease: { id: 'lease-1@lab', device: IOS },
          renew: async () => ({ id: 'lease-1@lab', device: IOS }),
          release: async () => undefined
        },
        release: async () => undefined
      }
    }
    const answer = await runTest(
      b.deps,
      options(b.testFile, { surface: 'ios-app', stack: 'p07', phone })
    )
    assert.equal(answer.status, 'blocked')
    assert.match(
      answer.reason ?? '',
      /^phone-1@lab reports the model iPhone99,9, which e2e\/runner\/models\.json does not name/
    )
    assert.deepEqual(result(answer.runDir).runner.setupFailed, {
      phase: 'lease',
      role: 'phone'
    })
  })

  it('names every phone it blocks on, but none that is excluded', async () => {
    const b = await bench()
    b.fake.devices.phones[0].model = 'iPhone99,9'
    b.fake.devices.addPhone({ id: 'a@lab', platform: 'ios' })
    b.fake.devices.addPhone({ id: 'b@lab', platform: 'ios' })
    const added = b.fake.devices.phones.slice(-2)
    added[0].model = undefined
    // The only one with a named model is excluded:
    const answer = await runTest(
      b.deps,
      options(b.testFile, { surface: 'ios-app', excludeDevices: ['b@lab'] })
    )
    assert.equal(answer.status, 'blocked')
    assert.equal(
      answer.reason,
      `${IOS} reports the model iPhone99,9, which e2e/runner/models.json does not name; a@lab reports no model; their goldens' keys, <class>-<Model>-<width>x<height>-<os><major>, need their marketing names`
    )
    assert.deepEqual(b.deps.events, [])
    // With it, the run goes ahead:
    const again = await runTest(
      b.deps,
      options(b.testFile, { surface: 'ios-app', stack: 'p07' })
    )
    assert.equal(again.status, 'passed', again.reason)
  })

  it("prints an unbaselined golden's candidate, and what to compare it with", () => {
    const linesOf = (references?: unknown): string[] =>
      resultLines({
        checkpoints: [
          {
            id: 'home',
            status: 'unbaselined',
            layers: {
              invariants: 'passed',
              expect: 'passed',
              golden: {
                verdict: 'unbaselined',
                candidate: 'goldens/new.png',
                references
              }
            }
          }
        ]
      })
    const head = [
      'checkpoint home: unbaselined — invariants passed, expect passed, golden unbaselined',
      '  candidate goldens/new.png'
    ]
    assert.deepEqual(
      linesOf([{ key: 'a', image: 'goldens-in/a.png' }, { key: 'b' }]),
      [
        ...head,
        '  reference goldens-in/a.png',
        '  reference b: its image could not be fetched'
      ]
    )
    for (const none of [[], undefined])
      assert.deepEqual(linesOf(none), [
        ...head,
        '  no golden on any device: a new checkpoint, for Paul to look at'
      ])
  })

  it('tells a failure from golden layers alone', () => {
    const golden = { status: 'failed', problems: ['golden k: SIZE_MISMATCH'] }
    assert.equal(
      failedOnlyOnGoldens({
        status: 'failed',
        reason: 'failed: a',
        checkpoints: [golden, { status: 'passed', problems: [] }]
      }),
      true
    )
    assert.equal(
      failedOnlyOnGoldens({
        status: 'failed',
        reason: 'failed: a',
        checkpoints: [
          { status: 'failed', problems: ['golden k', 'AI check failed: x'] }
        ]
      }),
      false
    )
    assert.equal(
      failedOnlyOnGoldens({
        status: 'failed',
        reason: 'the app crashed',
        checkpoints: [golden]
      }),
      false
    )
    assert.equal(
      failedOnlyOnGoldens({
        status: 'failed',
        reason: 'failed: a',
        checkpoints: []
      }),
      false
    )
    assert.equal(
      failedOnlyOnGoldens({
        status: 'failed',
        reason: 'failed: a',
        checkpoints: [{ status: 'failed' }]
      }),
      false
    )
    assert.equal(failedOnlyOnGoldens({ status: 'passed' }), false)
    assert.equal(failedOnlyOnGoldens(undefined), false)
  })

  it('says a release or a stack down that fails, and keeps its answer', async () => {
    const b = await bench()
    b.deps.stackDown = async () => {
      throw new Error('machine stuck')
    }
    b.fake.devices.fail = ({ method, path }) =>
      method === 'DELETE' && path.startsWith('leases/')
        ? { status: 403, code: 'FORBIDDEN', message: 'not yours' }
        : undefined
    const answer = await runTest(b.deps, options(b.testFile))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.ok(
      b.deps.lines.some(line =>
        /^could not release phone-1@lab: .*FORBIDDEN/.test(line)
      )
    )
    assert.ok(
      b.deps.lines.some(
        line =>
          line ===
          'could not take down e2e-paul_e2eHarness-20261204-120000: machine stuck'
      )
    )
  })

  it("leaves a plain run's device answering after its scenario has ended", async () => {
    const b = await bench(
      spec(
        "async ctx => { globalThis.lastDevice = ctx.device('phone'); return 'passed' }"
      )
    )
    // Its lease and its client stay, so only the runner could refuse the
    // device's calls:
    const { devices } = b.deps
    const open: DevicesClient[] = []
    b.deps.devices = runDir => {
      const client = devices(runDir)
      open.push(client)
      return { ...client, close: async () => undefined }
    }
    b.fake.devices.fail = ({ method, path }) =>
      method === 'DELETE' && path.startsWith('leases/')
        ? { status: 500, code: 'INTERNAL', message: 'broken' }
        : undefined
    const answer = await runTest(b.deps, options(b.testFile))
    assert.equal(answer.status, 'passed', answer.reason)
    await (globalThis as any).lastDevice.tapOn({ text: 'Sign in' })
    assert.equal(b.fake.devices.commands.at(-1)?.name, 'tapOn')
    b.fake.devices.fail = undefined
    for (const client of open) await client.close()
  })

  it("leases and installs a lane's phone once, and neither releases nor sweeps it", async () => {
    const b = await bench(spec("async () => 'passed'"))
    // One client for both runs, as a lane hands them:
    const client = b.deps.devices(mkdtempSync(join(tmpdir(), 'edge-e2e-lane-')))
    b.deps.devices = () => client
    const phone: LanePhone = { label: 'edge-e2e lane-things' }
    const run = async (): Promise<string[]> => {
      b.fake.devices.seen.length = 0
      const answer = await runTest(
        b.deps,
        options(b.testFile, { stack: 'p07', phone })
      )
      assert.equal(answer.status, 'passed', answer.reason)
      assert.equal(result(answer.runDir).runner.devices.phone.id, IOS)
      return b.fake.devices.seen
        .filter(row => row.method !== 'GET' && !row.path.includes('/blobs/'))
        .map(row => row.path.replace(`devices/${IOS}/`, ''))
    }
    const first = await run()
    assert.deepEqual(first.slice(0, 1), ['leases'])
    assert.ok(first.includes('apps'))
    assert.deepEqual(phone.app, {
      deviceId: IOS,
      platform: 'ios',
      appId: 'co.edgesecure.app'
    })
    assert.equal(phone.held?.device.id, IOS)
    assert.equal(
      b.fake.devices.leases.get('lease-1@lab')?.label,
      'edge-e2e lane-things'
    )

    // The second neither leases nor installs, and stops the app first:
    assert.deepEqual(await run(), [
      'attach',
      'commands/killApp',
      'attach',
      'commands/clearState',
      'commands/openLink',
      'commands/assertVisible',
      'commands/killApp',
      'commands/launchApp',
      'attach'
    ])
    assert.deepEqual([...b.fake.devices.leases.keys()], ['lease-1@lab'])
    assert.ok(
      b.deps.lines.includes(
        'phone: still on phone-1@lab (lease lease-1@lab, "edge-e2e lane-things")'
      )
    )
  })

  it("names the stopApp phase when a lane's last app cannot be stopped, before any restore", async () => {
    const b = await bench(spec("async () => 'passed'"))
    const client = b.deps.devices(mkdtempSync(join(tmpdir(), 'edge-e2e-lane-')))
    b.deps.devices = () => client
    const phone: LanePhone = { label: 'edge-e2e lane-things' }
    const given = options(b.testFile, { stack: 'p07', phone })
    await runTest(b.deps, given)
    b.deps.events.length = 0
    b.fake.devices.fail = ({ path }) =>
      path.endsWith('/killApp')
        ? { status: 502, code: 'DEVICE_ERROR', message: 'gone' }
        : undefined
    const answer = await runTest(b.deps, given)
    assert.equal(answer.status, 'harness-error')
    assert.match(answer.reason ?? '', /killApp .* failed twice/)
    assert.deepEqual(result(answer.runDir).runner.setupFailed, {
      phase: 'stopApp',
      role: 'phone',
      device: IOS
    })
    assert.ok(!b.deps.events.includes('restore hello'))
  })

  it('replaces a JSON file whole, so no reader or crash meets half of one', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'edge-e2e-write-')), 'run')
    writeHidden(dir, 'lane.json', { first: true })
    const open = openSync(join(dir, 'lane.json'), 'r')
    writeHidden(dir, 'lane.json', { second: true })
    // The file opened before is still the whole first one:
    assert.deepEqual(JSON.parse(readFileSync(open, 'utf8')), { first: true })
    closeSync(open)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'lane.json'), 'utf8')), {
      second: true
    })
    assert.deepEqual(readdirSync(dir), ['lane.json'])
  })

  it('writes result.json itself when the harness wrote none', async () => {
    const b = await bench()
    const loaded = b.deps.load(b.testFile)
    b.deps.load = () => ({
      ...loaded,
      harness: { ...loaded.harness, runScenario: async () => ({}) }
    })
    const answer = await runTest(
      b.deps,
      options(b.testFile, { stack: 'p07', runDir: join(b.checkout, 'my-run') })
    )
    assert.equal(answer.runDir, join(b.checkout, 'my-run'))
    assert.equal(answer.status, 'harness-error')
    const json = result(answer.runDir)
    assert.equal(json.status, 'harness-error')
    assert.equal(json.spec, 'accounts/login/wallets')
    assert.equal(json.runner.devices.phone.id, IOS)
  })
})

describe('a run on a secret world', () => {
  const WORLD = 'secret-run'
  const SECRET = (scenario: string): string =>
    spec(scenario, `cli: true,`).replace(`['hello']`, `['${WORLD}']`)
  /** A bench whose checkout pins the world's blob, and a Space that holds it. */
  const secretBench = async (
    scenario: string,
    committed: { capturedAt?: string; pin?: string } = {},
    extra = ''
  ): Promise<
    Awaited<ReturnType<typeof bench>> & {
      files: ReturnType<typeof secretFiles>
      sent: unknown[][]
    }
  > => {
    const b = await bench(
      SECRET(scenario).replace('cli: true,', `cli: true, ${extra}`)
    )
    const files = secretFiles(WORLD)
    const blob = packWorld(files)
    const pin = sha256Of(blob)
    writeSecretWorld(b.checkout, files, { pin, ...committed })
    const s3 = fakeSpaces()
    s3.objects.set(
      `fixture-bucket/worlds/${WORLD}/${committed.pin ?? pin}.tar.zst`,
      blob
    )
    const { deps } = b
    deps.secretWorld = async (checkout, world) => {
      deps.events.push(`fetch ${world}`)
      return await fetchRunWorld(
        {
          checkout,
          store: async () => ({
            s3,
            space: {
              key: { accessKey: 'a', secretKey: 's' },
              bucket: 'fixture-bucket'
            }
          })
        },
        world
      )
    }
    const sent = recordRestores(deps, STACK)
    return { ...b, files, sent }
  }

  afterEach(() => {
    forgetAll()
  })

  it("gives the harness the runner's hide, for what it writes itself", async () => {
    const { deps, testFile, files } = await secretBench(
      "async ctx => { ctx.account('user') }"
    )
    const { password } = files.accounts.accounts[0]
    const loaded = deps.load(testFile)
    let written: unknown
    deps.load = () => ({
      ...loaded,
      harness: {
        ...loaded.harness,
        runScenario: async (...args) => {
          written = args[3].hide?.({ reason: `saw ${password}` })
          return await loaded.harness.runScenario(...args)
        }
      }
    })
    const answer = await runTest(deps, options(testFile))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.deepEqual(written, { reason: 'saw <hidden>' })
  })

  it('fetches it before the build, and restores and signs in from memory', async () => {
    const { deps, testFile, files, sent } = await secretBench(
      `async ctx => {
        const { username, password } = ctx.account('user')
        await ctx.device('phone').inputText(username)
        throw new Error('typed ' + username + ' and ' + password)
      }`
    )
    const answer = await runTest(deps, options(testFile))
    assert.equal(answer.status, 'failed', answer.reason)
    assert.equal(answer.reason, 'typed <hidden> and <hidden>')
    assert.deepEqual(answer.secretWorlds, [WORLD])
    assert.deepEqual(answer.accountRoles, ['user'])
    assert.deepEqual(deps.events.slice(0, 5), [
      `fetch ${WORLD}`,
      'cli build',
      'build',
      'stack up',
      `restore ${WORLD}`
    ])
    assert.equal(sent.length, 1)
    assert.equal(sent[0][0], WORLD)
    const { couch } = sent[0][1] as typeof files
    assert.deepEqual(couch, files.couch)
    // Neither the stack, a file of the run nor a line gets a credential:
    assert.ok(isRemembered(files.accounts.accounts[0].password))
    const texts = [
      JSON.stringify(sent),
      deps.lines.map(hide).join('\n'),
      ...textsUnder(answer.runDir)
    ]
    assert.ok(texts.length > 2)
    for (const secret of privateTexts(files))
      for (const text of texts) assert.ok(!text.includes(secret), text)
    assert.ok(
      deps.lines.includes(
        `world ${WORLD}: nothing checked whether its accounts sent anything; only a lane does`
      )
    )
  })

  it('blocks on a wrong hash or another capture, with no build, stack or lease', async () => {
    const cases: Array<[{ capturedAt?: string; pin?: string }, RegExp]> = [
      [
        { pin: 'b'.repeat(64) },
        /the blob of world secret-run is not the one pinned/
      ],
      [
        { capturedAt: '2026-12-19T10:00:00.000Z' },
        /expected\.json is for another capture/
      ]
    ]
    for (const [committed, reason] of cases) {
      const { deps, testFile, fake } = await secretBench(
        "async () => 'passed'",
        committed
      )
      const answer = await runTest(deps, options(testFile))
      assert.equal(answer.status, 'blocked')
      assert.equal(answer.exitCode, 2)
      assert.match(answer.reason ?? '', reason)
      assert.equal(answer.secretWorlds, undefined)
      assert.deepEqual(deps.events, [`fetch ${WORLD}`])
      assert.ok(!fake.devices.seen.some(row => row.method !== 'GET'))
    }
  })

  it('blocks a spec that imports a rig that sends, with no build, stack or lease', async () => {
    const { deps, testFile, fake, checkout } = await secretBench(
      "async () => 'passed'"
    )
    const rig = join(checkout, 'e2e', 'rigs', 'sendCrypto.ts')
    mkdirSync(dirname(rig), { recursive: true })
    writeFileSync(rig, 'export const sendCrypto = 1\n')
    writeFileSync(
      testFile,
      `import { sendCrypto } from '../../../rigs/sendCrypto'\n${readFileSync(
        testFile,
        'utf8'
      )}`
    )
    const answer = await runTest(deps, options(testFile))
    assert.equal(answer.status, 'blocked')
    assert.equal(answer.exitCode, 2)
    assert.equal(
      answer.reason,
      'tests/accounts/login/wallets.e2e.ts:1: secret-spend: imports sendCrypto, a rig that sends'
    )
    assert.deepEqual(deps.events, [])
    assert.deepEqual(fake.devices.seen, [])
  })

  /** The run's clears, uninstalls and releases, in order. */
  const ends = (fake: ReturnType<typeof fakeMason>): string[] =>
    fake.devices.seen.flatMap(({ method, path }) =>
      method === 'POST' && path.endsWith('/commands/clearState')
        ? ['clear']
        : method === 'DELETE' && /\/apps\/[^/]+$/.test(path)
        ? ['uninstall']
        : method === 'DELETE' && /^leases\/[^/]+$/.test(path)
        ? ['release']
        : []
    )

  it('clears the app it signed in, before the release', async () => {
    const { deps, testFile, fake } = await secretBench(
      "async ctx => { ctx.account('user') }"
    )
    const answer = await runTest(deps, options(testFile))
    assert.equal(answer.status, 'passed', answer.reason)
    // The install's two uninstalls and the stack link's clear, then the
    // clear after the scenario:
    assert.deepEqual(ends(fake), [
      'uninstall',
      'uninstall',
      'clear',
      'clear',
      'release'
    ])
    assert.ok(
      deps.lines.includes(
        `${IOS}: clearState co.edgesecure.app, signed in to a secret world`
      ),
      deps.lines.join('\n')
    )
  })

  it('captures nothing as it clears the app of a scenario that shows a key or pictures', async () => {
    for (const extra of ['showsKeys: true,', 'photos: true,']) {
      const { deps, testFile, fake } = await secretBench(
        "async ctx => { ctx.account('user') }",
        {},
        extra
      )
      const captures: unknown[] = []
      fake.devices.fail = ({ path }) => {
        if (path.endsWith('/clearState'))
          captures.push((fake.devices.phones[0].attached as any).artifacts)
        return undefined
      }
      const answer = await runTest(deps, options(testFile))
      assert.equal(answer.status, 'passed', answer.reason)
      // The stack link's, and the one after the scenario:
      assert.deepEqual(captures, ['none', 'none'], extra)
    }
  })

  it('uninstalls the app when its clear fails, and is a harness error when that fails too', async () => {
    for (const uninstallFails of [false, true]) {
      const { deps, testFile, fake } = await secretBench(
        "async ctx => { ctx.account('user') }"
      )
      let clears = 0
      // The stack link's clear works; the one after the scenario does not:
      fake.devices.fail = ({ method, path }) =>
        (path.endsWith('/clearState') && ++clears > 1) ||
        (uninstallFails &&
          method === 'DELETE' &&
          path.includes('/apps/') &&
          clears > 1)
          ? { status: 502, code: 'DEVICE_ERROR', message: 'gone' }
          : undefined
      const answer = await runTest(deps, options(testFile))
      const said = deps.lines.join('\n')
      assert.deepEqual(
        ends(fake).slice(-3),
        ['clear', 'uninstall', 'release'],
        said
      )
      if (!uninstallFails) {
        assert.equal(answer.status, 'passed', said)
        continue
      }
      assert.equal(answer.status, 'harness-error', said)
      assert.equal(answer.exitCode, 3)
      assert.match(
        answer.reason ?? '',
        new RegExp(
          `^could not clear the app on ${IOS} of a secret world's sign-in: `
        )
      )
      assert.equal(result(answer.runDir).status, 'harness-error')
    }
  })

  it('keeps why the app could not be cleared when a signal ended the run', async () => {
    const { deps, testFile, fake } = await secretBench(
      "async ctx => { ctx.account('user'); globalThis.sendSignal() }"
    )
    const signals = fakeSignals()
    deps.signals = signals
    let sent = false
    const shared = globalThis as { sendSignal?: () => void }
    shared.sendSignal = () => {
      sent = true
      signals.send('SIGINT')
    }
    fake.devices.fail = ({ method, path }) =>
      sent &&
      (path.endsWith('/clearState') ||
        (method === 'DELETE' && path.includes('/apps/')))
        ? { status: 502, code: 'DEVICE_ERROR', message: 'gone' }
        : undefined
    try {
      const answer = await runTest(deps, options(testFile))
      assert.deepEqual(signals.exits, [130])
      assert.equal(answer.status, 'harness-error')
      const written: string = result(answer.runDir).reason
      assert.equal(written, answer.reason)
      assert.match(
        written,
        new RegExp(
          `^could not clear the app on ${IOS} of a secret world's sign-in: .*; interrupted by SIGINT$`
        )
      )
    } finally {
      delete shared.sendSignal
    }
  })

  it('says nothing of a check on a public world, and clears nothing after it', async () => {
    const { deps, testFile, fake } = await bench()
    const answer = await runTest(deps, options(testFile))
    assert.equal(answer.status, 'passed', answer.reason)
    assert.deepEqual(answer.secretWorlds, [])
    assert.ok(!deps.lines.some(line => line.includes('nothing checked')))
    assert.deepEqual(ends(fake).slice(-2), ['clear', 'release'])
    assert.ok(!deps.lines.some(line => line.includes('signed in to a secret')))
  })
})
