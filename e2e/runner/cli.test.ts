import assert from 'node:assert/strict'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import {
  cacheOf,
  type CliDeps,
  contextOf,
  lanesDepsOf,
  main,
  NO_CHECKOUT,
  parallelOf,
  parseArgs,
  pushOf,
  runDepsOf,
  serverRefs,
  ttlOf,
  USAGE,
  wiringOf
} from './cli'
import type { BuildAnswer } from './compositions/build/compose'
import { defaultConfig, loadConfig } from './config'
import type { PushMode } from './harness'
import { CHECKOUT } from './load'
import { machinesClient } from './machines'
import { NO_TARGET } from './mason'
import { forgetAll } from './redact'
import type { RunDeps, StackUpOptions } from './run'
import type { RunSignals } from './signals'
import { imageNameOf, imageScriptOf } from './stacks/image'
import type { StackContext } from './stacks/pool'
import {
  type FakeMason,
  fakeMason,
  TEST_FIREBASE_KEY_LINE,
  TEST_MASON_URL,
  TEST_SECRETS,
  TEST_TESTER_KEY,
  TEST_WORK_KEY,
  testTarget,
  without,
  WORK_PERMISSIONS
} from './test/fakeMason'
import {
  addPool,
  DEVELOP_MASONFILE,
  FAKE_MASON_BIN,
  fakeAcme,
  fakeRegistry,
  type FakeRelay,
  fakeRelay,
  fakeSpaces,
  type FakeStack,
  fakeStack,
  FIXTURE_GIT_ENV,
  guiCheckout,
  lookupIn,
  moduleWorld,
  scriptedExec,
  type ServerRepo,
  serverRepo,
  testConfig
} from './test/fakes'
import { fakeSignals } from './test/fakeSignals'
import { oneProject } from './testingSecrets'

afterEach(() => {
  forgetAll()
})

const now = (): Date => new Date('2026-12-01T10:00:00Z')

/** The runner environment: the fake's address and a developer's two keys. */
const MASON_ENV = {
  MASON_URL: TEST_MASON_URL,
  MASON_API_KEY: TEST_WORK_KEY,
  MASON_SECRETS_KEY: TEST_TESTER_KEY
}

/** Developer B's work key. */
const KEY_B = 'test-work-key-b-0002'

/** A CLI wired to the fakes, and the fakes, for one test. */
interface Harness {
  gui: { path: string; apiKeysPath: string }
  stackUpAs: (
    checkout: string,
    fixedRates?: string,
    push?: PushMode,
    options?: StackUpOptions
  ) => ReturnType<RunDeps['stackUp']>
  stackDownAs: RunDeps['stackDown']
  run: (
    args: string[],
    env?: Record<string, string>,
    more?: { homeDir?: string; signals?: RunSignals }
  ) => Promise<number>
  lines: string[]
  relay: FakeRelay
  stack: FakeStack
  repo: ServerRepo
  home: string
  mason: FakeMason
  s3: ReturnType<typeof fakeSpaces>
  interactive: Array<{ file: string; args: string[]; key?: string }>
  readStackAs: (
    env: Record<string, string>,
    homeDir?: string
  ) => Promise<unknown>
  /** What a test gives the world commands in place of the real thing. */
  world: NonNullable<CliDeps['world']>
  /** What the stack commands are wired to, on the first work key. */
  deps: () => CliDeps
}

async function harness(): Promise<Harness> {
  const home = mkdtempSync(join(tmpdir(), 'edge-e2e-cli-'))
  const configFile = join(home, 'local.json')
  writeFileSync(configFile, JSON.stringify({ cacheDir: join(home, 'cache') }))
  const repo = serverRepo()
  const stack = fakeStack()
  const acme = fakeAcme(now)
  const lines: string[] = []
  const mason = fakeMason()
  addPool(mason)
  mason.principals.set(KEY_B, {
    permissions: WORK_PERMISSIONS,
    projects: ['edge-react-gui']
  })
  const relay = fakeRelay(mason)
  const s3 = fakeSpaces()
  mason.snapshots.push({
    id: 'snap-image',
    name: imageNameOf(
      repo.serversJsonText,
      imageScriptOf(repo.servers),
      'fixture-1-fixture-account'
    ),
    machine: 'tm-aaaaaaaaaa',
    region: 'fixture-1',
    regions: ['fixture-1'],
    state: 'available',
    mode: 'stop',
    steps: []
  })
  const interactive: Array<{ file: string; args: string[]; key?: string }> = []
  // The checkout the CLI runs, as the runner would run its own:
  const gui = guiCheckout()
  // The machines client and relay of the key the run's environment names:
  const contextFor = (key: string): Partial<StackContext> => ({
    machines: machinesClient({
      master: mason.open({ target: testTarget({ key }) }),
      sleep: async () => undefined,
      pollMs: 0
    }),
    relayFor: relay.relayFor(key),
    exec: relay.exec,
    cache: repo.cache(join(home, 'cache')),
    servers: repo.servers,
    serversJsonText: repo.serversJsonText,
    now,
    suffix: () => 'a1b2',
    pause: async () => undefined,
    pollTries: 5,
    confirmTries: 2,
    host: 'bench',
    fetchFn: relay.fetchFn(stack.fetchFn),
    lookup: lookupIn(mason),
    acmeFor: acme.acmeFor
  })
  const world: Harness['world'] = {}
  const run = async (
    args: string[],
    env: Record<string, string> = MASON_ENV,
    { homeDir = home, signals }: { homeDir?: string; signals?: RunSignals } = {}
  ): Promise<number> =>
    await main(args, {
      signals,
      env: { HOME: homeDir, EDGE_E2E_CONFIG: configFile, ...env },
      print: line => lines.push(line),
      checkout: gui.path,
      openMaster: mason.open,
      s3For: () => s3,
      context: contextFor(env.MASON_API_KEY ?? ''),
      world,
      masonBin: async () => FAKE_MASON_BIN,
      interactive: async (file, runArgs, runEnv) => {
        interactive.push({ file, args: runArgs, key: runEnv.MASON_API_KEY })
        return 0
      }
    })
  // run's readStack, wired as `e2e run --stack <id>` wires it:
  const readStackAs = async (
    env: Record<string, string>,
    homeDir = home
  ): Promise<unknown> => {
    const runEnv = { HOME: homeDir, EDGE_E2E_CONFIG: configFile, ...env }
    const deps = {
      openMaster: mason.open,
      context: contextFor(env.MASON_API_KEY ?? '')
    }
    return await runDepsOf(
      testConfig(),
      wiringOf(runEnv, deps),
      deps,
      line => lines.push(line),
      runEnv
    ).readStack(UP_ID)
  }
  // run's own dependencies, wired as `e2e run [--fixed-rates <file>]` wires
  // them:
  const runDepsAs = (fixedRates?: string): RunDeps => {
    const runEnv = { HOME: home, EDGE_E2E_CONFIG: configFile, ...MASON_ENV }
    const deps = {
      openMaster: mason.open,
      s3For: () => s3,
      context: contextFor(TEST_WORK_KEY)
    }
    return runDepsOf(
      testConfig(),
      wiringOf(runEnv, deps),
      deps,
      line => lines.push(line),
      runEnv,
      fixedRates
    )
  }
  const stackUpAs: Harness['stackUpAs'] = async (
    checkout,
    fixedRates,
    push,
    options
  ) => await runDepsAs(fixedRates).stackUp(checkout, [], push, options)
  const stackDownAs: Harness['stackDownAs'] = async id => {
    await runDepsAs().stackDown(id)
  }
  return {
    gui,
    stackUpAs,
    stackDownAs,
    run,
    lines,
    relay,
    stack,
    repo,
    home,
    mason,
    s3,
    interactive,
    readStackAs,
    world,
    deps: () => ({
      openMaster: mason.open,
      context: contextFor(TEST_WORK_KEY)
    })
  }
}

const UP_ID = 'e2e-checkout-20261201-100000-a1b2'

describe('the e2e CLI', () => {
  it('brings a stack up, lists it, prints its handle, and takes it down', async () => {
    const { gui, run, lines, mason, home } = await harness()
    assert.equal(
      await run(['stack', 'up', '--api-keys', gui.apiKeysPath]),
      0,
      lines.join('\n')
    )
    assert.equal(lines[lines.length - 1], `stack: ${UP_ID} p01`)
    const handle = join(home, '.cache', 'edge-e2e', 'stacks', `${UP_ID}.json`)
    assert.ok(
      lines.includes(`${UP_ID} is up on p01. Handle: ${handle}`),
      lines.join('\n')
    )
    assert.equal(statSync(handle).mode & 0o777, 0o600)
    const machine = mason.machines[0]
    assert.equal(machine.request.ttlMinutes, 1440)
    assert.equal(machine.request.minCores, 4)
    assert.equal(machine.request.minMemoryGb, 8)
    lines.length = 0
    assert.equal(await run(['stack', 'status']), 0)
    assert.match(
      lines[0],
      new RegExp(
        `^p01: yours, machine ${machine.id} \\(ready\\), stack ${UP_ID}, `
      )
    )
    assert.equal(lines[1], 'p02: free')
    lines.length = 0
    assert.equal(await run(['stack', 'handle', UP_ID]), 0)
    assert.deepEqual(lines, [handle])
    assert.equal(await run(['stack', 'down', UP_ID]), 0)
    assert.equal(machine.state, 'destroyed')
    assert.ok(!existsSync(handle))
    assert.ok(
      existsSync(
        join(home, '.cache', 'edge-e2e', 'stack-logs', UP_ID, 'login.log')
      )
    )
    lines.length = 0
    assert.equal(await run(['stack', 'reap']), 0)
    assert.deepEqual(lines, ['Nothing to reap.'])
  })

  it('takes --name and --ttl, and refuses a bad --ttl before any request', async () => {
    const { gui, run, lines, mason } = await harness()
    const args = ['stack', 'up', '--api-keys', gui.apiKeysPath]
    assert.equal(await run([...args, '--name', 'p07', '--ttl', '30']), 0)
    assert.equal(lines[lines.length - 1], `stack: ${UP_ID} p07`)
    assert.equal(mason.machines[0].request.ttlMinutes, 30)
    const before = mason.requests.length
    for (const ttl of ['4', '1.5', 'soon', '-10']) {
      assert.equal(await run([...args, '--ttl', ttl]), 2)
      assert.equal(
        lines[lines.length - 1],
        `blocked: --ttl takes a whole number of minutes, 5 or more, not ${ttl}`
      )
    }
    assert.equal(mason.requests.length, before)
    assert.equal(ttlOf(undefined), undefined)
    assert.equal(ttlOf('5'), 5)
  })

  it('names a stack after its first server branch', async () => {
    const { gui, run, lines, stack, repo } = await harness()
    stack.commits = { info: repo.branchCommit }
    assert.equal(
      await run([
        'stack',
        'up',
        '--api-keys',
        gui.apiKeysPath,
        '--with',
        'edge-info-server=jon/infoChange'
      ]),
      0
    )
    assert.equal(
      lines[lines.length - 1],
      'stack: e2e-jon_infoChange-20261201-100000-a1b2 p01'
    )
  })

  it('brings a stack up delivering with --push deliver, fetching PUSH_FIREBASE_ADMIN only then and printing no value', async () => {
    const { gui, run, lines, mason, relay } = await harness()
    const secretFetches = (): string[] =>
      mason.requests
        .filter(request =>
          /^\/api\/v2\/projects\/fixture-project\/secrets\/./.test(request.path)
        )
        .map(request => request.path)
    const deployOf = (): string =>
      relay.calls
        .filter(call => call.command?.includes('e2e-deploy.sh') === true)
        .map(call => call.input ?? '')
        .pop() ?? ''
    const args = ['stack', 'up', '--api-keys', gui.apiKeysPath]
    // Capture-only, the default, reads no Firebase key:
    assert.equal(await run(args), 0)
    assert.equal(secretFetches().length, 2)
    assert.ok(lines.includes('Push: capture-only.'))
    assert.ok(deployOf().includes('"captureOnly": true'))
    assert.equal(await run(['stack', 'down', UP_ID]), 0)

    lines.length = 0
    assert.equal(await run([...args, '--push', 'deliver']), 0)
    assert.equal(secretFetches().length, 5)
    assert.ok(
      lines.includes('Push: deliver (the app key sends through Firebase).')
    )
    const deploy = deployOf()
    assert.ok(deploy.includes('"captureOnly": false'))
    assert.ok(deploy.includes('"adminsdk": {'))
    assert.ok(deploy.includes(TEST_FIREBASE_KEY_LINE))
    for (const value of [
      ...Object.values(TEST_SECRETS),
      TEST_FIREBASE_KEY_LINE,
      'test-firebase-key-id-0001'
    ])
      for (const line of lines) assert.ok(!line.includes(value), line)
    assert.equal(await run(['stack', 'down', UP_ID]), 0)

    // A value that is no service account blocks before any machine:
    without(mason, 'PUSH_FIREBASE_ADMIN')
    mason.addSecret('PUSH_FIREBASE_ADMIN', 'not-a-service-account-0001')
    const machines = mason.machines.length
    assert.equal(await run([...args, '--push', 'deliver']), 2)
    assert.equal(
      lines[lines.length - 1],
      "blocked: secret PUSH_FIREBASE_ADMIN is not a Firebase service account's JSON key: it is not JSON"
    )
    assert.equal(mason.machines.length, machines)
    assert.equal(await run([...args, '--push', 'loud']), 2)
    assert.equal(
      lines[lines.length - 1],
      'blocked: --push takes capture or deliver, not loud'
    )
  })

  it("passes a run's onId and signal on to the bring-up, and takes down what is gone already", async () => {
    const { gui, mason, stackUpAs, stackDownAs } = await harness()
    const stop = new AbortController()
    const ids: string[] = []
    await assert.rejects(
      stackUpAs(gui.path, undefined, undefined, {
        onId: id => {
          ids.push(id)
          stop.abort(new Error('stopped'))
        },
        signal: stop.signal
      }),
      /^Error: stopped$/
    )
    assert.deepEqual(ids, [UP_ID])
    assert.equal(mason.machines.length, 0)
    // The run's cleanup asks again for a stack that is gone:
    await stackDownAs(UP_ID)
  })

  it('takes down what stack up made on a signal, then exits with its code', async () => {
    for (const [signal, code] of [
      ['SIGHUP', 129],
      ['SIGINT', 130],
      ['SIGTERM', 143]
    ] as const) {
      const { gui, run, lines, mason } = await harness()
      const signals = fakeSignals()
      const original = mason.answer
      mason.answer = async request => {
        if (
          request.method === 'POST' &&
          request.url.pathname === '/api/v2/test-machines'
        ) {
          // Mason has the request, and makes the machine only after the
          // signal, so a takedown that did not wait would find none. The
          // terminal and npm deliver one keypress twice:
          signals.send(signal)
          signals.send(signal)
          await new Promise(resolve => setTimeout(resolve, 100))
          assert.deepEqual(signals.exits, [])
        }
        return await original(request)
      }
      const atExit = signals.exited.then(() =>
        mason.machines.map(machine => machine.state)
      )
      await run(['stack', 'up', '--api-keys', gui.apiKeysPath], undefined, {
        signals
      })
      assert.deepEqual(signals.exits, [code])
      assert.deepEqual(await atExit, ['destroyed'])
      assert.ok(
        lines.includes(
          `${signal}: taking down what this stack up made, then exiting`
        )
      )
      assert.equal(signals.handlers.get('SIGINT')?.size, 0)
      assert.equal(signals.handlers.get('SIGTERM')?.size, 0)
    }
  })

  it('destroys the builder stack image made on a signal, then exits with its code', async () => {
    for (const [signal, code] of [
      ['SIGHUP', 129],
      ['SIGINT', 130],
      ['SIGTERM', 143]
    ] as const) {
      const { run, lines, mason } = await harness()
      // No image yet, so one is built:
      mason.snapshots.length = 0
      const signals = fakeSignals()
      const original = mason.answer
      mason.answer = async request => {
        if (
          request.method === 'POST' &&
          request.url.pathname === '/api/v2/test-machines'
        ) {
          // Before Mason makes the machine, as for stack up:
          signals.send(signal)
          await new Promise(resolve => setTimeout(resolve, 100))
          assert.deepEqual(signals.exits, [])
        }
        return await original(request)
      }
      const atExit = signals.exited.then(() =>
        mason.machines.map(machine => machine.state)
      )
      await run(['stack', 'image'], undefined, { signals })
      assert.deepEqual(signals.exits, [code])
      assert.deepEqual(await atExit, ['destroyed'])
      assert.equal(mason.snapshots.length, 0)
      assert.ok(
        lines.includes(
          `${signal}: destroying the image builder this stack image made, then exiting`
        )
      )
      assert.equal(signals.handlers.get('SIGINT')?.size, 0)
    }
  })

  it('waits only for a machine to be made, not to be ready, on a signal', async () => {
    for (const command of ['up', 'image']) {
      const { gui, run, mason } = await harness()
      if (command === 'image') mason.snapshots.length = 0
      // It never gets past its init script:
      mason.machineSteps = ['initializing']
      const signals = fakeSignals()
      const original = mason.answer
      let looks = 0
      mason.answer = async request => {
        if (
          request.method === 'GET' &&
          request.url.pathname.startsWith('/api/v2/test-machines/')
        ) {
          signals.send('SIGINT')
          // Ends a wait for it to be ready, so that shows as a failure:
          if (++looks === 1000)
            for (const machine of mason.machines) machine.state = 'destroyed'
        }
        return await original(request)
      }
      await run(
        command === 'up'
          ? ['stack', 'up', '--api-keys', gui.apiKeysPath]
          : ['stack', 'image'],
        undefined,
        { signals }
      )
      assert.deepEqual(signals.exits, [130])
      assert.deepEqual(
        mason.machines.map(machine => machine.state),
        ['destroyed']
      )
      assert.ok(looks < 1000, `looked ${looks} times`)
    }
  })

  it('makes no image builder after a signal', async () => {
    const { run, mason } = await harness()
    mason.snapshots.length = 0
    const signals = fakeSignals()
    const original = mason.answer
    mason.answer = async request => {
      if (request.url.pathname.startsWith('/api/v2/snapshots'))
        signals.send('SIGINT')
      return await original(request)
    }
    await run(['stack', 'image'], undefined, { signals })
    assert.deepEqual(signals.exits, [130])
    assert.equal(mason.machines.length, 0)
  })

  it('stops listening for signals once stack up is done', async () => {
    const { gui, run } = await harness()
    const signals = fakeSignals()
    assert.equal(
      await run(['stack', 'up', '--api-keys', gui.apiKeysPath], undefined, {
        signals
      }),
      0
    )
    assert.equal(signals.handlers.get('SIGINT')?.size, 0)
    assert.deepEqual(signals.exits, [])
  })

  it("brings up a deliver run's stack delivering, and reads its handle back with push", async () => {
    const { gui, run, relay, stackUpAs, readStackAs } = await harness()
    const up = await stackUpAs(gui.path, undefined, 'deliver')
    assert.equal(up.id, UP_ID)
    const deploy =
      relay.calls.find(call => call.command?.includes('e2e-deploy.sh') === true)
        ?.input ?? ''
    assert.ok(deploy.includes('"captureOnly": false'))
    assert.ok(deploy.includes('"adminsdk": {'))
    assert.equal(up.handle.push, 'deliver')
    // run --stack reads the record on the machine, and keeps its push:
    const read = (await readStackAs(MASON_ENV)) as Awaited<
      ReturnType<RunDeps['readStack']>
    >
    assert.equal(read.push, 'deliver')
    // The stack's own key pairs reach the run, beside its handle:
    assert.ok(up.apiKeys != null)
    assert.deepEqual(up.apiKeys, read.apiKeys)
    assert.equal(await run(['stack', 'down', UP_ID]), 0)
  })

  it("gives a run's stack the minutes asked for, else the settings' day, and answers when it ends", async () => {
    const minutesUp = async (ttlMinutes?: number): Promise<number> => {
      const { gui, mason, stackUpAs } = await harness()
      const up = await stackUpAs(gui.path, undefined, undefined, { ttlMinutes })
      const machine = mason.machines.find(({ labels }) =>
        labels.includes(up.id)
      )
      assert.ok(machine != null)
      assert.equal(up.expiresAt, new Date(machine.expiresAt).toISOString())
      return (machine.expiresAt - machine.createdAt) / 60_000
    }
    assert.equal(await minutesUp(120), 120)
    assert.equal(await minutesUp(), 1440)
  })

  it('reads --push: capture by default, or deliver', () => {
    assert.equal(pushOf(undefined), 'capture')
    assert.equal(pushOf('capture'), 'capture')
    assert.equal(pushOf('deliver'), 'deliver')
    assert.throws(
      () => pushOf('send'),
      /--push takes capture or deliver, not send/
    )
  })

  it("reads up's secrets from Mason with the tester key, and blocks a missing one or a --checkout before any machine", async () => {
    const { gui, run, lines, mason, s3 } = await harness()
    const args = ['stack', 'up', '--api-keys', gui.apiKeysPath]
    assert.equal(await run(args), 0)
    // IP_API and TESTING_SPACE, each fetched by id with the tester key:
    const fetched = mason.requests.filter(request =>
      /^\/api\/v2\/projects\/fixture-project\/secrets\/./.test(request.path)
    )
    assert.equal(fetched.length, 2)
    assert.ok(
      fetched.every(
        request => request.authorization === `Bearer ${TEST_TESTER_KEY}`
      )
    )
    // The certificate went to TESTING_SPACE's bucket:
    assert.ok(
      [...s3.objects.keys()].some(name =>
        name.startsWith('fixture-bucket/certs/')
      )
    )
    for (const value of Object.values(TEST_SECRETS))
      for (const line of lines) assert.ok(!line.includes(value), line)
    assert.equal(await run(['stack', 'down', UP_ID]), 0)
    const made = (): number =>
      mason.requests.filter(
        (request: any) =>
          request.method === 'POST' && request.path === '/api/v2/test-machines'
      ).length
    const before = made()
    without(mason, 'IP_API')
    assert.equal(await run(args), 2)
    assert.equal(
      lines[lines.length - 1],
      "blocked: secret ipApi is not among Mason's fixture-project secrets (IP_API)"
    )
    // The tester key, before anything is made:
    const { MASON_SECRETS_KEY: _, ...noTester } = MASON_ENV
    assert.equal(await run(args, noTester), 2)
    assert.match(
      lines[lines.length - 1],
      /^blocked: no tester key: set MASON_SECRETS_KEY/
    )
    assert.equal(await run(['stack', 'up', '--checkout', gui.path]), 2)
    assert.equal(lines[lines.length - 1], `blocked: ${NO_CHECKOUT}`)
    assert.equal(await run([...args, 'stray']), 2)
    assert.match(lines[lines.length - 1], /^blocked: stack up takes no stray/)
    assert.equal(await run(['stack', 'up', '--with', 'edge-core-js=jon/x']), 2)
    assert.match(
      lines[lines.length - 1],
      /takes --with only for edge-login-server, edge-sync-server, edge-info-server, edge-change-server, edge-rates-server, edge-push-server, edge-referral-server/
    )
    assert.equal(made(), before)
  })

  it('takes stack up --fixed-rates <file>, and blocks a bad one before any machine', async () => {
    const { gui, run, lines, mason, relay } = await harness()
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-cli-rates-'))
    const file = join(dir, 'rates.json')
    writeFileSync(
      file,
      JSON.stringify({
        default: 25000,
        overrides: [{ rate: 0.8, fiatCurrency: 'iso:GBP' }]
      })
    )
    const args = ['stack', 'up', '--api-keys', gui.apiKeysPath]
    assert.equal(
      await run([...args, '--fixed-rates', file]),
      0,
      lines.join('\n')
    )
    assert.ok(lines.includes(`Fixed rates: ${file}.`), lines.join('\n'))
    const deploy =
      relay.calls.find(call => call.command?.includes('e2e-deploy.sh') === true)
        ?.input ?? ''
    assert.match(deploy, /"default": 25000,/)
    assert.match(deploy, /"fiatCurrency": "iso:GBP"/)
    assert.equal(await run(['stack', 'down', UP_ID]), 0)
    const made = (): number =>
      mason.requests.filter(
        (request: any) =>
          request.method === 'POST' && request.path === '/api/v2/test-machines'
      ).length
    const before = made()
    writeFileSync(
      file,
      JSON.stringify({
        default: 1,
        overrides: [{ rate: 1, fiatCurrency: 'iso:USD' }]
      })
    )
    assert.equal(await run([...args, '--fixed-rates', file]), 2)
    assert.equal(
      lines[lines.length - 1],
      `blocked: ${file}: fixedRates.overrides[0].fiatCurrency cannot be iso:USD, which is 1 by definition`
    )
    assert.equal(made(), before)
  })

  it('passes run --fixed-rates <file> to the stack run brings up, and refuses it with --stack', async () => {
    const { gui, run, lines, mason, relay, stackUpAs } = await harness()
    const file = join(
      mkdtempSync(join(tmpdir(), 'edge-e2e-cli-rates-')),
      'r.json'
    )
    writeFileSync(file, JSON.stringify({ default: 42000 }))
    const up = await stackUpAs(gui.path, file)
    assert.equal(up.id, UP_ID)
    assert.ok(lines.includes(`Fixed rates: ${file}.`), lines.join('\n'))
    const deploy =
      relay.calls.find(call => call.command?.includes('e2e-deploy.sh') === true)
        ?.input ?? ''
    assert.match(deploy, /"default": 42000,/)
    assert.equal(await run(['stack', 'down', UP_ID]), 0)
    // run refuses --fixed-rates with --stack, before any request:
    const before = mason.requests.length
    assert.equal(
      await run(['run', 'x.e2e.ts', '--stack', UP_ID, '--fixed-rates', file]),
      2
    )
    assert.match(
      lines[lines.length - 1],
      /^blocked: --fixed-rates sets the rates of the stack run brings up, so it cannot go with --stack/
    )
    assert.equal(mason.requests.length, before)
    // The usage names it for run and stack up:
    assert.match(USAGE, /e2e run .*\[--fixed-rates <file>\] \[--app/)
    assert.match(
      USAGE,
      /e2e stack up .*\[--api-keys <file>\] \[--fixed-rates <file>\]/
    )
  })

  it('has no spaces setup: the bucket and its key are TESTING_SPACE', async () => {
    const { run, lines, mason } = await harness()
    assert.equal(await run(['spaces', 'setup']), 2)
    assert.match(lines[lines.length - 1], /^blocked: usage: /)
    assert.equal(mason.requests.length, 0)
  })

  it('reuses the stack image, and builds a missing one', async () => {
    const { run, lines, mason } = await harness()
    assert.equal(await run(['stack', 'image']), 0)
    assert.match(
      lines[lines.length - 1],
      /^image: edge-e2e-stack-[0-9a-f]{12}-fixture-1-fixture-account$/
    )
    assert.equal(mason.machines.length, 0)
    const name = mason.snapshots[0].name
    mason.snapshots.splice(0)
    assert.equal(await run(['stack', 'image']), 0)
    assert.equal(lines[lines.length - 1], `image: ${name}`)
    assert.equal(mason.machines.length, 1)
    assert.deepEqual(mason.machines[0].labels, [
      'edge-e2e-image',
      'e2e-image-20261201-100000-a1b2'
    ])
    assert.notEqual(mason.machines[0].state, 'ready')
  })

  it('takes a stack down, lists, reaps and reads handles with no tester key and no secret', async () => {
    const { gui, run, lines, mason } = await harness()
    assert.equal(await run(['stack', 'up', '--api-keys', gui.apiKeysPath]), 0)
    const { MASON_SECRETS_KEY: _, ...noTester } = MASON_ENV
    for (const name of ['TESTING_SPACE', 'IP_API', 'DEV_SPACE'])
      without(mason, name)
    const secretReads = (): number =>
      mason.requests.filter(request => request.path.includes('/secrets')).length
    const before = secretReads()
    lines.length = 0
    assert.equal(await run(['stack', 'status'], noTester), 0)
    assert.equal(await run(['stack', 'handle', UP_ID], noTester), 0)
    assert.equal(await run(['stack', 'reap'], noTester), 0)
    assert.equal(await run(['stack', 'image'], noTester), 0)
    assert.equal(await run(['stack', 'down', UP_ID], noTester), 0)
    assert.ok(
      !lines.some((line: string) => line.startsWith('blocked')),
      lines.join('\n')
    )
    assert.equal(secretReads(), before)
    assert.equal(mason.machines[0].state, 'destroyed')
  })

  it("keeps a stack to its own key: B's status, handle, down and ssh, and a second client of A", async () => {
    const { gui, run, lines, mason, home, interactive, readStackAs } =
      await harness()
    assert.equal(await run(['stack', 'up', '--api-keys', gui.apiKeysPath]), 0)
    const machine = mason.machines[0]
    const B = { ...MASON_ENV, MASON_API_KEY: KEY_B }
    const notAmong = `blocked: no stack ${UP_ID} among the machines of your work key (MASON_API_KEY): a stack is reached only with the key that brought it up. One you lost ends at its TTL; an admin can destroy it sooner (mason machine destroy <tm-id>)`
    lines.length = 0
    assert.equal(await run(['stack', 'status'], B), 0)
    assert.equal(lines[0], `p01: held by machine ${machine.id}`)
    for (const command of ['handle', 'down', 'ssh']) {
      assert.equal(await run(['stack', command, UP_ID], B), 2)
      assert.equal(lines[lines.length - 1], notAmong)
    }
    // run --stack reads the handle the same way:
    await assert.rejects(
      readStackAs(B),
      (error: Error) => `blocked: ${error.message}` === notAmong
    )
    assert.equal(machine.state, 'ready')
    assert.equal(interactive.length, 0)
    // A's own ssh runs the pinned mason with A's key, forwards and command:
    assert.equal(
      await run([
        'stack',
        'ssh',
        UP_ID,
        '--forward',
        '5984:5984',
        '--',
        'systemctl',
        'status'
      ]),
      0
    )
    assert.deepEqual(interactive, [
      {
        file: FAKE_MASON_BIN,
        args: [
          'ssh',
          machine.id,
          '--forward',
          '5984:5984',
          '--',
          'systemctl',
          'status'
        ],
        key: TEST_WORK_KEY
      }
    ])
    // As npm run passes it on when it has taken the only `--`:
    assert.equal(
      await run([
        'stack',
        'ssh',
        UP_ID,
        '--forward',
        '15984:5984',
        'sleep',
        '20'
      ]),
      0
    )
    assert.deepEqual(interactive[1].args, [
      'ssh',
      machine.id,
      '--forward',
      '15984:5984',
      '--',
      'sleep',
      '20'
    ])
    assert.equal(await run(['stack', 'ssh', UP_ID, 'ls', '--', '-la']), 0)
    assert.deepEqual(interactive[2].args, [
      'ssh',
      machine.id,
      '--',
      'ls',
      '-la'
    ])
    assert.equal(await run(['stack', 'ssh', UP_ID, '--forward', 'couch']), 2)
    assert.match(
      lines[lines.length - 1],
      /--forward takes <local port>:<remote port>, not couch/
    )
    assert.equal(await run(['stack', 'ssh']), 2)
    assert.match(lines[lines.length - 1], /stack ssh needs one stack id/)
    // A second client of A, with an empty cache:
    const a2 = mkdtempSync(join(tmpdir(), 'edge-e2e-cli-a2-'))
    // The handle's four fields, and the stack's own key pairs beside them:
    const read = (await readStackAs(MASON_ENV, a2)) as any
    assert.deepEqual(Object.keys(read).sort(), [
      'apiKeys',
      'commits',
      'control',
      'hosts',
      'name'
    ])
    assert.deepEqual(Object.keys(read.apiKeys).sort(), ['cli', 'harness'])
    lines.length = 0
    assert.equal(
      await run(['stack', 'handle', UP_ID], MASON_ENV, { homeDir: a2 }),
      0
    )
    const copy = join(a2, '.cache', 'edge-e2e', 'stacks', `${UP_ID}.json`)
    assert.deepEqual(lines, [copy])
    assert.equal(statSync(copy).mode & 0o777, 0o600)
    assert.equal(
      await run(['stack', 'down', UP_ID], MASON_ENV, { homeDir: a2 }),
      0
    )
    assert.equal(machine.state, 'destroyed')
    assert.ok(
      existsSync(join(home, '.cache', 'edge-e2e', 'stacks', `${UP_ID}.json`))
    )
    // After the down, A's own commands block the same way:
    for (const command of ['handle', 'down', 'ssh']) {
      assert.equal(await run(['stack', command, UP_ID]), 2)
      assert.equal(lines[lines.length - 1], notAmong)
    }
    await assert.rejects(
      readStackAs(MASON_ENV),
      (error: Error) => `blocked: ${error.message}` === notAmong
    )
  })

  it('checks whether a stack reaches the CAPTCHA providers, by id and by handle file', async () => {
    const { gui, run, lines, relay, home, mason } = await harness()
    assert.equal(await run(['stack', 'up', '--api-keys', gui.apiKeysPath]), 0)
    const handle = join(home, '.cache', 'edge-e2e', 'stacks', `${UP_ID}.json`)
    const answer = (prosopo: string): void => {
      relay.sshAnswers = [
        {
          match: 'siteverify',
          result: {
            stdout: `api.hcaptcha.com 200 0\napi.prosopo.io ${prosopo}\nwww.google.com 200 0\n`
          }
        }
      ]
    }
    const check = async (
      ref: string,
      env?: Record<string, string>
    ): Promise<number> => {
      lines.length = 0
      return await run(['stack', 'check', 'egress', '--stack', ref], env)
    }
    answer('400 0')
    for (const ref of [UP_ID, handle]) {
      assert.equal(await check(ref), 0)
      assert.deepEqual(lines, [
        'api.hcaptcha.com: answered 200',
        'api.prosopo.io: answered 400',
        'www.google.com: answered 200'
      ])
      const [last] = relay.calls.slice(-1)
      assert.equal(last.machine, mason.machines[0].id)
    }
    answer('000 28')
    assert.equal(await check(handle), 2)
    assert.deepEqual(lines, [
      'api.hcaptcha.com: answered 200',
      'api.prosopo.io: no answer (curl exit 28)',
      'www.google.com: answered 200',
      'blocked: the stack cannot reach api.prosopo.io'
    ])
    // A relay that fails says nothing of the providers:
    relay.sshAnswers = [{ match: 'siteverify', result: { code: 255 } }]
    assert.equal(await check(UP_ID), 3)
    assert.match(lines[0], /^harness-error: the egress check did not run/)

    // The refusals:
    assert.equal(await check(handle, { ...MASON_ENV, MASON_API_KEY: KEY_B }), 2)
    assert.match(lines[0], /^blocked: no stack .* among the machines/)
    const bare = join(home, 'bare.json')
    writeFileSync(bare, '{"name":"p01"}')
    assert.equal(await check(bare), 2)
    assert.equal(lines[0], `blocked: ${bare} names no stack id`)
    writeFileSync(bare, '{')
    assert.equal(await check(bare), 2)
    assert.equal(lines[0], `blocked: ${bare} is not a JSON handle file`)
    const missing = join(home, 'missing.json')
    assert.equal(await check(missing), 2)
    assert.equal(
      lines[0],
      `blocked: --stack takes a stack id or a handle file, not ${missing}`
    )
    assert.equal(await run(['stack', 'check', 'egress']), 2)
    assert.match(
      lines[lines.length - 1],
      /^blocked: stack check egress needs --stack/
    )
    for (const words of [[], ['ingress'], ['egress', 'x']]) {
      assert.equal(await run(['stack', 'check', ...words, '--stack', UP_ID]), 2)
      assert.match(
        lines[lines.length - 1],
        /^blocked: stack check takes egress/
      )
    }
  })

  it('hands the stack commands a module cache, and refuses the bucket to a command that did not fetch it', () => {
    const config = defaultConfig({ HOME: tmpdir() })
    const print = (): void => undefined
    const ctx = contextOf(
      config,
      { target: () => NO_TARGET } as any,
      {},
      {},
      print,
      { HOME: '/fixture-home' }
    )
    assert.equal('token' in ctx.cache, false)
    assert.equal(ctx.cache.remoteFor, undefined)
    assert.equal(ctx.stacksDir, '/fixture-home/.cache/edge-e2e/stacks')
    assert.equal(ctx.logsDir, '/fixture-home/.cache/edge-e2e/stack-logs')
    assert.throws(() => ctx.bucket, /did not fetch TESTING_SPACE/)
    assert.throws(() => ctx.spaceKey, /did not fetch TESTING_SPACE/)
    assert.throws(() => ctx.s3, /did not fetch TESTING_SPACE/)
  })

  it('reports usage with exit 2', async () => {
    const { run, lines } = await harness()
    assert.equal(await run(['stack', 'down']), 2)
    assert.equal(await run(['stack', 'down', 'e2e-x-20261201-100000']), 2)
    assert.match(
      lines[lines.length - 1],
      /^blocked: no stack e2e-x-20261201-100000 among/
    )
    assert.equal(await run(['stack', 'handle', 'a', 'b']), 2)
    assert.equal(await run(['stack', 'status', 'x']), 2)
    assert.equal(await run(['stack', 'reap', 'x']), 2)
    assert.equal(await run(['stack', 'image', 'x']), 2)
    assert.equal(await run(['stack', 'nope']), 2)
    assert.equal(await run(['other']), 2)
    for (const args of [
      ['lane'],
      ['lane', 'run'],
      ['lane', 'run', 'a', 'b', '--surface', 'ios-app'],
      ['lane', 'stop', 'a', '--surface', 'ios-app']
    ]) {
      assert.equal(await run(args), 2)
      assert.match(lines[lines.length - 1], /^blocked: usage: e2e run/)
    }
    assert.equal(await run(['lane', 'run', 'a']), 2)
    assert.match(lines[lines.length - 1], /^blocked: lane run needs --surface/)
    assert.equal(await run(['lane', 'run', 'a', '--with', 'b=c']), 2)
    assert.match(lines[lines.length - 1], /unknown flag --with/)
    const lanes = ['--lanes', 'a,b', '--surface', 'ios-app']
    for (const args of [
      ['lanes'],
      ['lanes', 'stop', ...lanes],
      ['lanes', 'run', 'a', ...lanes]
    ]) {
      assert.equal(await run(args), 2)
      assert.match(lines[lines.length - 1], /^blocked: usage: e2e run/)
    }
    for (const args of [lanes.slice(0, 2), lanes.slice(2)]) {
      assert.equal(await run(['lanes', 'run', ...args]), 2)
      assert.match(
        lines[lines.length - 1],
        /^blocked: lanes run needs --lanes and --surface/
      )
    }
    assert.equal(await run(['lanes', 'run', ...lanes, '--parallel', '0']), 2)
    assert.match(lines[lines.length - 1], /--parallel takes a whole number/)
    assert.equal(await run(['stack', 'up', '--bogus', 'x']), 2)
    assert.match(lines[lines.length - 1], /unknown flag --bogus/)
  })
})

describe('world capture and verify', () => {
  const PASSWORD = 'a-captured-password'

  it('refuses a command line that is not whole, before any request', async () => {
    const { run, lines, mason } = await harness()
    const cases: Array<[string[], RegExp]> = [
      [['capture'], /world capture needs a world and --stack/],
      [['capture', 'secret-x'], /world capture needs a world and --stack/],
      [['capture', 'secret-x', '--stack', 's'], /needs --accounts/],
      [
        ['capture', 'secret-x', '--stack', 's', '--accounts', 'a.json'],
        /needs --secret/
      ],
      [['verify', 'secret-x'], /world verify needs a world and --stack/],
      [['verify', 'hello', '--stack', 's'], /hello is a public world: npm run/],
      [['build', 'secret-x', '--stack', 's'], /^blocked: usage/],
      [['verify', 'secret-x', 'y', '--stack', 's'], /^blocked: usage/],
      [['capture', 'secret-x', '--bogus', 's'], /unknown flag --bogus/],
      // A capture's flags on a verify, which would be of another world:
      [
        ['verify', 'secret-x', '--stack', 's', '--as', 'secret-y'],
        /unknown flag --as/
      ],
      [
        ['verify', 'secret-x', '--stack', 's', '--accounts', 'a.json'],
        /unknown flag --accounts/
      ],
      [
        ['verify', 'secret-x', '--stack', 's', '--secret'],
        /unknown flag --secret/
      ],
      // The harness pair is the stack's own, from its handle:
      [
        ['verify', 'secret-x', '--stack', 's', '--api-keys', 'k.json'],
        /unknown flag --api-keys/
      ]
    ]
    for (const [args, pattern] of cases) {
      assert.equal(await run(['world', ...args]), 2, args.join(' '))
      assert.match(lines[lines.length - 1], pattern)
    }
    assert.deepEqual(mason.requests, [])
  })

  it('captures from a running stack and verifies what it pinned', async () => {
    const h = await harness()
    const { gui, home, lines, run, s3, world } = h
    assert.equal(await run(['stack', 'up', '--api-keys', gui.apiKeysPath]), 0)
    const name = 'secret-cli'
    const dir = join(gui.path, 'e2e', 'fixtures', 'worlds', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'world.ts'),
      `export const world = { accounts: [
        { role: 'user', ipValidation: 'bypass', wallets: [] }
      ] }`
    )
    const accounts = join(home, 'accounts.json')
    const row = { role: 'user', username: 'a captured one', password: PASSWORD }
    writeFileSync(accounts, JSON.stringify({ accounts: [row] }), {
      mode: 0o600
    })
    const account = {
      rootLoginId: '1',
      allKeys: [],
      currencyWallets: {},
      currencyWalletErrors: {},
      sync: async () => {},
      waitForAllWallets: async () => {},
      logout: async () => {}
    }
    const hosts: unknown[] = []
    const keys: unknown[] = []
    const login: { error?: Error } = {}
    world.openContext = async options => {
      hosts.push(options.hosts.login)
      keys.push(options.key)
      return {
        loginWithPassword: async () => {
          if (login.error != null) throw login.error
          return account
        },
        close: async () => {}
      } as any
    }
    const restored: string[] = []
    world.control = () => ({
      captureWorld: async () => ({
        couch: {
          'login-logins': [{ _id: 'AA==', _rev: '1-a' }],
          'login-key-boxes': [],
          sync_store: []
        }
      }),
      restoreWorld: async restoredName => {
        restored.push(restoredName)
        return {} as any
      }
    })
    const flags = ['--stack', UP_ID]
    const capture = ['world', 'capture', name, '--secret', ...flags]
    // A relative path starts where the command was typed:
    const code = await run([...capture, '--accounts', 'accounts.json'], {
      ...MASON_ENV,
      INIT_CWD: home
    })
    assert.equal(code, 0, lines.join('\n'))
    const blobs = s3.puts.filter(put => put.name.includes(`/worlds/${name}/`))
    assert.equal(blobs.length, 1)
    assert.equal(blobs[0].acl, 'private')
    assert.ok(existsSync(join(dir, 'pin.sha256')))
    assert.equal(await run(['world', 'verify', name, ...flags]), 0)
    assert.deepEqual(restored, [name])
    assert.equal(lines[lines.length - 1], `world ${name}: verified`)
    assert.equal(new Set(hosts).size, 1)
    // Every sign-in used the stack's own harness pair, from its handle:
    const record = JSON.parse(
      readFileSync(
        join(home, '.cache', 'edge-e2e', 'stacks', `${UP_ID}.json`),
        'utf8'
      )
    )
    assert.ok(keys.length > 0)
    for (const key of keys) assert.deepEqual(key, record.apiKeys.harness)

    // Each path starts there, and `--as` pins the other world alone:
    const pin = readFileSync(join(dir, 'pin.sha256'), 'utf8')
    const handle = join(
      ...[home, '.cache', 'edge-e2e', 'stacks', `${UP_ID}.json`]
    )
    cpSync(handle, join(home, 'handle.json'))
    const typed = { ...MASON_ENV, INIT_CWD: home }
    const files = ['--stack', './handle.json']
    assert.equal(
      await run(
        [
          ...['world', 'capture', name, '--secret', '--as', 'secret-other'],
          ...[...files, '--accounts', 'accounts.json']
        ],
        typed
      ),
      0,
      lines.join('\n')
    )
    assert.equal(readFileSync(join(dir, 'pin.sha256'), 'utf8'), pin)
    const other = join(dir, '..', 'secret-other', 'pin.sha256')
    assert.notEqual(readFileSync(other, 'utf8'), pin)
    assert.equal(
      await run(['world', 'verify', 'secret-other', ...files], typed),
      0
    )

    // A failed login is exit 1, and hides what core quotes:
    login.error = new Error(`no login with ${PASSWORD}`)
    assert.equal(await run(['world', 'verify', name, ...flags]), 1)
    assert.ok(lines.some(line => /^problem: .*<hidden>/.test(line)))
    assert.ok(lines.every(line => !line.includes(PASSWORD)))
  })
})

describe('lanes run', () => {
  it('makes the stack image once, and runs each lane as a command line of its own', async () => {
    const { run, lines, mason, deps } = await harness()
    const checkout = mkdtempSync(join(tmpdir(), 'edge-e2e-lanes-cli-'))
    mkdirSync(join(checkout, 'e2e'))
    // Stands in for e2e/cli.ts, saying what it was given:
    writeFileSync(
      join(checkout, 'e2e', 'cli.ts'),
      `console.log(JSON.stringify([process.argv.slice(2), process.env.MASON_URL, process.env.MASON_CONFIG, process.cwd()])); process.exitCode = 4`
    )
    symlinkSync(join(CHECKOUT, 'node_modules'), join(checkout, 'node_modules'))
    const name = mason.snapshots[0].name
    mason.snapshots.splice(0)
    const MASON_CONFIG = join(checkout, 'mine.json')
    const env = { ...process.env, ...MASON_ENV, MASON_CONFIG }
    const wired = { ...deps(), checkout }
    const made = lanesDepsOf(
      testConfig(),
      wiringOf(env, wired),
      wired,
      line => lines.push(line),
      env
    )
    assert.equal(await made.stackImage(), name)
    assert.equal(mason.machines.length, 1)
    // As while this process has a Mason client open, whose home is its own:
    env.MASON_CONFIG = join(checkout, 'mason-home', 'config.json')
    const said: string[] = []
    const args = ['lane', 'run', 'a', '--surface', 'ios-app']
    const stop = new AbortController()
    const line = (text: string): number => said.push(text)
    assert.equal(await made.laneProcess(args, line, stop.signal), 4)
    assert.deepEqual(
      said.map(text => JSON.parse(text)),
      [[args, TEST_MASON_URL, MASON_CONFIG, realpathSync(checkout)]]
    )
    // One still running when the lanes are interrupted is ended:
    writeFileSync(
      join(checkout, 'e2e', 'cli.ts'),
      `setInterval(() => {}, 1000); console.log('up')`
    )
    const onUp = (text: string): void => {
      said.push(text)
      stop.abort()
    }
    assert.equal(await made.laneProcess(args, onUp, stop.signal), 1)
    assert.deepEqual(said.slice(1), ['up', 'killed by SIGTERM'])

    // Through main, a lane the checkout lacks starts none:
    assert.equal(
      await run(['lanes', 'run', '--lanes', 'a,b', '--surface', 'ios-app']),
      2
    )
    assert.equal(lines[lines.length - 1], 'lanes: blocked')
    assert.ok(lines.some(line => line.includes('lanes.json has no lane b')))
  })

  it('take the switches of a lane with funds, through main', async () => {
    const { run, lines } = await harness()
    const lane = ['--surface', 'ios-app', '--release-candidate']
    for (const args of [
      ['lane', 'run', 'b', ...lane, '--leave-funds'],
      ['lanes', 'run', '--lanes', 'b', ...lane]
    ]) {
      lines.length = 0
      assert.equal(await run(args), 2)
      const said = lines.join('\n')
      assert.ok(said.includes('lanes.json has no lane b'), said)
      assert.ok(!said.includes('unknown flag'), said)
    }
    // Only a single lane leaves its folders to a caller:
    const refused = ['lanes', 'run', '--lanes', 'b', ...lane, '--leave-funds']
    assert.equal(await run(refused), 2)
    assert.match(lines.at(-1) ?? '', /unknown flag --leave-funds/)
  })
})

describe('escrow', () => {
  it('sweeps with the escrow secrets, and says what it did', async () => {
    const h = await harness()
    assert.equal(await h.run(['escrow', 'sweep', '--dry-run']), 0)
    assert.deepEqual(h.lines, ['No folder to sweep.'])
    h.s3.objects.set('fixture-escrow/open/notes.txt', Buffer.from('x'))
    assert.equal(await h.run(['escrow', 'sweep', '--since', 'soon']), 2)
    assert.match(h.lines.at(-1) ?? '', /^blocked: --since takes a UTC day/)
    assert.equal(await h.run(['escrow', 'sweep']), 0)
    assert.match(h.lines.at(-2) ?? '', /^open\/notes\.txt: passed over/)
    assert.equal(await h.run(['escrow', 'sweep', '--stuck', 'a']), 2)
  })

  it('sets the rule with the key of the caller alone', async () => {
    const h = await harness()
    assert.equal(await h.run(['escrow', 'setup']), 2)
    assert.match(h.lines.at(-1) ?? '', /EDGE_E2E_SPACES_KEY_ID is not set$/)
    const env = {
      ...MASON_ENV,
      EDGE_E2E_SPACES_KEY_ID: 'FULL-ACCESS-KEY-ID',
      EDGE_E2E_SPACES_SECRET: 'full-access-secret-1'
    }
    assert.equal(await h.run(['escrow', 'setup'], env), 0)
    assert.deepEqual(h.s3.lifecycles.get('fixture-escrow'), [
      { prefix: 'swept/', days: 30 }
    ])
    assert.ok(!h.lines.join().includes('full-access-secret-1'))
  })

  it('runs the selftest against the pool that the secrets name', async () => {
    const h = await harness()
    assert.equal(await h.run(['escrow', 'selftest']), 2)
    assert.match(
      h.lines.at(-1) ?? '',
      /^blocked: escrow selftest needs --stack/
    )
    without(h.mason, 'E2E_POOL_KEY')
    assert.equal(await h.run(['escrow', 'selftest', '--stack', 'p07']), 2)
    assert.match(
      h.lines.at(-1) ?? '',
      /^blocked: secret poolKey .*\(E2E_POOL_KEY\)$/
    )
  })

  it('refuses any other form', async () => {
    const h = await harness()
    for (const args of [
      [],
      ['selftest', 'x', '--stack', 'p07'],
      ['selftest', '--dry-run'],
      ['toString'],
      ['sweep', 'x'],
      ['setup', '--dry-run'],
      ['sweep', '--force']
    ]) {
      assert.equal(await h.run(['escrow', ...args]), 2, args.join(' '))
    }
  })
})

describe('argument parsing', () => {
  it('reads flags, inline values and repeated --with', () => {
    const parsed = parseArgs(
      ['--stack=/x', '--with', 'a=b', '--with', 'c=d', 'pos'],
      ['stack', 'with']
    )
    assert.deepEqual(parsed, {
      positional: ['pos'],
      flags: { stack: '/x' },
      withs: ['a=b', 'c=d'],
      lists: {}
    })
    assert.throws(() => parseArgs(['--stack'], ['stack']), /needs a value/)
    // A flag is never another flag's value; an inline one may start with --:
    assert.throws(
      () => parseArgs(['--stack', '--name', 'p03'], ['stack', 'name']),
      /--stack needs a value/
    )
    assert.equal(parseArgs(['--stack=--odd'], ['stack']).flags.stack, '--odd')
    // A switch is on, =true or =false, and refuses any other value:
    assert.equal(parseArgs(['--dry-run'], ['dry-run']).flags['dry-run'], 'true')
    for (const value of ['true', 'false'])
      assert.equal(
        parseArgs([`--dry-run=${value}`], ['dry-run']).flags['dry-run'],
        value
      )
    for (const value of ['1', 'yes', ''])
      assert.throws(() => parseArgs([`--dry-run=${value}`], ['dry-run']), {
        name: 'Blocked',
        message: '--dry-run takes no value, or =true or =false'
      })
  })

  it('reads --parallel: a whole number of lanes, 1 or more', () => {
    assert.equal(parallelOf(undefined), undefined)
    assert.equal(parallelOf('1'), 1)
    assert.equal(parallelOf('12'), 12)
    for (const bad of ['0', '-1', '1.5', 'two', ''])
      assert.throws(
        () => parallelOf(bad),
        /--parallel takes a whole number of lanes, 1 or more/
      )
  })

  it('maps server modules to servers', () => {
    assert.deepEqual(
      serverRefs(['edge-info-server=jon/x', 'edge-login-server=develop']),
      { info: 'jon/x', login: 'develop' }
    )
    assert.deepEqual(
      serverRefs([
        'edge-rates-server=jon/rates',
        'edge-push-server=jon/push',
        'edge-referral-server=jon/referral',
        'edge-logs-server=jon/logs'
      ]),
      {
        rates: 'jon/rates',
        push: 'jon/push',
        referral: 'jon/referral',
        logs: 'jon/logs'
      }
    )
    assert.throws(
      () => serverRefs(['edge-info-server']),
      /takes <module>=<ref>/
    )
    assert.throws(
      () => serverRefs(['edge-info-server=']),
      /takes <module>=<ref>/
    )
    assert.throws(
      () => serverRefs(['edge-core-js=x']),
      /stack up takes --with only for edge-login-server, edge-sync-server, edge-info-server, edge-change-server, edge-rates-server, edge-push-server, edge-referral-server, edge-logs-server, not edge-core-js$/
    )
  })
})

describe('e2e build and builds prune', () => {
  const world = moduleWorld()

  function buildHarness(): {
    run: (args: string[], env?: Record<string, string>) => Promise<number>
    /** `e2e run`'s build dep, wired as `main` wires it for a run. */
    runBuild: (
      withs: string[],
      options: { production?: boolean }
    ) => Promise<BuildAnswer>
    lines: string[]
    exec: ReturnType<typeof scriptedExec>
    mason: ReturnType<typeof fakeMason>
  } {
    const home = mkdtempSync(join(tmpdir(), 'edge-e2e-cli-build-'))
    const configFile = join(home, 'local.json')
    writeFileSync(configFile, JSON.stringify({ cacheDir: join(home, 'cache') }))
    const exec = scriptedExec()
    const mason = fakeMason()
    const dev = fakeSpaces()
    const lines: string[] = []
    const testing = fakeSpaces()
    const depsOf = (env: Record<string, string>): CliDeps => ({
      env: { HOME: home, EDGE_E2E_CONFIG: configFile, ...env },
      print: line => lines.push(line),
      // A checkout that is not there: a build with no --with for the GUI blocks on it.
      checkout: join(home, 'gui'),
      s3For: space => (space.key.accessKey === 'DEVACCESS' ? dev : testing),
      cache: {
        exec: exec.exec,
        remoteFor: module => world.origins[module]
      },
      openMaster: mason.open,
      build: {
        exec: exec.exec,
        env: { ...FIXTURE_GIT_ENV },
        platform: 'linux',
        fetchFn: fakeRegistry(world.registry, name =>
          dev.objects.get(`fixture-bucket/${name}`)
        ).fetchFn,
        pause: async () => undefined
      }
    })
    const run = async (
      args: string[],
      env: Record<string, string> = MASON_ENV
    ): Promise<number> => await main(args, depsOf(env))
    const runBuild = async (
      withs: string[],
      options: { production?: boolean }
    ): Promise<BuildAnswer> => {
      const deps = depsOf(MASON_ENV)
      const env = deps.env ?? {}
      return await runDepsOf(
        loadConfig(env),
        wiringOf(env, deps),
        deps,
        line => lines.push(line),
        env
      ).build(withs, join(home, 'gui'), options)
    }
    return { run, runBuild, lines, exec, mason }
  }

  it('prints the composition and the final build line, exit 0', async () => {
    const h = buildHarness()
    const code = await h.run([
      'build',
      '--with',
      'edge-react-gui=paul/e2eStackSwitch',
      '--with',
      'edge-core-js=jon/fixLogin',
      '--with',
      'edge-info-server=jon/x'
    ])
    assert.equal(code, 0, h.lines.join('\n'))
    assert.ok(
      h.lines.includes(
        `edge-react-gui paul/e2eStackSwitch owner paul ${world.commits.gui}`
      )
    )
    assert.ok(
      h.lines.some(line =>
        line.startsWith(
          `edge-core-js jon/fixLogin owner jon ${world.commits.coreFix} https://balls.edge.app/edge-core-js-2.56.0-`
        )
      )
    )
    assert.match(
      h.lines[h.lines.length - 1],
      /^build: e2e-build_jon_fixLogin_[0-9a-f]{8}_[1-9A-HJ-NP-Za-km-z]{4}@[0-9a-f]{8} run run-1 ios \d+ android \d+ \(built\)$/
    )
    // The module cache fetched with the runner's own git access, and no secret was printed or passed:
    const fetches = h.exec.calls.filter(
      call => call.file === 'git' && call.args[0] === 'fetch'
    )
    assert.ok(fetches.length > 0)
    // (its one config is maintenance.auto, never a header):
    for (const call of fetches) {
      assert.equal(call.env?.GIT_CONFIG_KEY_0, 'maintenance.auto')
      assert.equal(call.env?.GIT_CONFIG_VALUE_0, 'false')
    }
    for (const secret of [
      TEST_WORK_KEY,
      TEST_TESTER_KEY,
      TEST_SECRETS.DEV_SPACE,
      TEST_SECRETS.TESTING_SPACE
    ]) {
      for (const line of h.lines) assert.ok(!line.includes(secret), line)
      for (const call of h.exec.calls)
        assert.ok(!call.args.join(' ').includes(secret))
    }
    assert.ok(
      h.mason.requests
        .filter(request => request.path.startsWith('/api/v2/builds'))
        .every(request => request.authorization === `Bearer ${TEST_WORK_KEY}`)
    )

    const again = buildHarness()
    again.mason.builds.push(...h.mason.builds)
    assert.equal(
      await again.run([
        'build',
        '--with',
        'edge-react-gui=paul/e2eStackSwitch',
        '--with',
        'edge-core-js=jon/fixLogin'
      ]),
      0
    )
    assert.match(again.lines[again.lines.length - 1], /\(reused\)$/)
  })

  it('builds the production app with --production, the develop app without', async () => {
    world.pushGui('paul/devApp', { 'Masonfile.ts': DEVELOP_MASONFILE })
    for (const production of [false, true]) {
      const h = buildHarness()
      const code = await h.run([
        'build',
        '--with',
        'edge-react-gui=paul/devApp',
        ...(production ? ['--production'] : [])
      ])
      assert.equal(code, 0, h.lines.join('\n'))
      assert.ok(
        h.lines.includes(
          `e2e app ${production ? 'co.edgesecure.app' : 'app.edge.develop'}`
        )
      )
      const posts = h.mason.requests.filter(
        request => request.method === 'POST'
      )
      assert.deepEqual(
        posts.map(post => post.body.params),
        [{ e2e: true, production }]
      )
    }
    // A Masonfile from before the develop app has no production build:
    const old = buildHarness()
    assert.equal(
      await old.run([
        'build',
        '--with',
        'edge-react-gui=paul/e2eStackSwitch',
        '--production'
      ]),
      2
    )
    assert.ok(
      old.lines.some(line => line.includes('declares no production param')),
      old.lines.join('\n')
    )
  })

  it("hands run's --production to the build it requests, through runDepsOf", async () => {
    world.pushGui('paul/devApp', { 'Masonfile.ts': DEVELOP_MASONFILE })
    for (const production of [false, true]) {
      const h = buildHarness()
      const answer = await h.runBuild(['edge-react-gui=paul/devApp'], {
        production
      })
      assert.equal(answer.composition.production, production)
      assert.deepEqual(
        h.mason.requests
          .filter(request => request.method === 'POST')
          .map(post => post.body.params),
        [{ e2e: true, production }]
      )
    }
  })

  it('refuses --secrets-file on any command, before any request', async () => {
    const h = buildHarness()
    for (const args of [
      ['build', '--secrets-file', 'x'],
      ['run', 'x.e2e.ts', '--secrets-file', 'x'],
      ['secrets', 'check', '--secrets-file=x']
    ]) {
      assert.equal(await h.run(args), 2)
      assert.match(
        h.lines[h.lines.length - 1],
        /^blocked: there is no secrets file: /
      )
    }
    assert.equal(h.mason.requests.length, 0)
  })

  it('exits 2 when blocked and 3 on a harness error', async () => {
    const h = buildHarness()
    assert.equal(await h.run(['build', '--with', 'edge-react-gui=develop']), 2)
    assert.equal(
      h.lines[h.lines.length - 1],
      'blocked: develop has no e2e build variant: its Masonfile declares no e2e param'
    )
    assert.equal(await h.run(['build']), 2)
    assert.match(
      h.lines[h.lines.length - 1],
      /^blocked: the checkout .*gui does not exist$/
    )
    assert.equal(await h.run(['build', 'extra']), 2)
    assert.equal(
      await h.run(['build', '--with', 'edge-react-gui=master'], {}),
      2
    )
    assert.equal(h.lines[h.lines.length - 1], `blocked: ${NO_TARGET}`)
    h.mason.finishStatus = 'failed'
    h.mason.finishReason = 'ios archive failed'
    assert.equal(await h.run(['build', '--with', 'edge-react-gui=master']), 3)
    assert.match(
      h.lines[h.lines.length - 1],
      /^harness-error: build failed \(Mason run run-\d+\): ios archive failed https:\/\/mason\.example\.test\/runs\/run-\d+$/
    )
  })

  it('prunes build branches', async () => {
    const h = buildHarness()
    assert.equal(await h.run(['builds', 'prune']), 0)
    assert.match(
      h.lines[h.lines.length - 1],
      /^builds prune: deleted 0, kept \d+$/
    )
  })

  it('hands the stack commands module cache the SSH remotes, with no token', () => {
    const home = mkdtempSync(join(tmpdir(), 'edge-e2e-cli-cache-'))
    const cache = cacheOf(
      { ...testConfig(), cacheDir: join(home, 'cache') },
      {},
      () => undefined
    )
    assert.equal('token' in cache, false)
    assert.equal(cache.dir, join(home, 'cache'))
  })
})

describe('e2e secrets check', () => {
  async function check(
    env: Record<string, string> = MASON_ENV,
    setup: (mason: FakeMason) => void = () => undefined
  ): Promise<{ code: number; lines: string[]; mason: FakeMason }> {
    const mason = fakeMason()
    setup(mason)
    // Every check goes through Mason's library, to the served fake:
    const { origin, pin = '' } = await mason.target()
    const lines: string[] = []
    const home = mkdtempSync(join(tmpdir(), 'edge-e2e-cli-check-'))
    const code = await main(['secrets', 'check'], {
      env: { HOME: home, ...env, MASON_URL: origin, MASON_PIN: pin },
      print: line => lines.push(line)
    })
    return { code, lines, mason }
  }

  const noValues = (lines: string[]): void => {
    for (const value of [
      TEST_WORK_KEY,
      TEST_TESTER_KEY,
      ...Object.values(TEST_SECRETS)
    ])
      for (const line of lines) assert.ok(!line.includes(value), line)
  }

  it('prints each key, permission and name by state, with no value, exit 0', async () => {
    const { code, lines, mason } = await check()
    const { origin } = await mason.target()
    assert.equal(code, 0, lines.join('\n'))
    assert.equal(lines[0], `work key: MASON_API_KEY on ${origin}`)
    assert.ok(
      lines.some(line =>
        /^testDevices\.read: \d+ device\(s\) listed$/.test(line)
      )
    )
    assert.ok(lines.some(line => line.startsWith('testDevices.lease: present')))
    assert.ok(lines.includes('builds.read: ok'))
    assert.ok(lines.includes('testMachines.lease: ok, 0 machine(s) of yours'))
    assert.ok(
      lines.includes(
        "work key and fixture-project's secrets: refused (403), as it should be"
      )
    )
    assert.ok(lines.includes(`tester key: MASON_SECRETS_KEY on ${origin}`))
    for (const name of [
      'TESTING_SPACE',
      'DEV_SPACE',
      'IP_API',
      'PUSH_FIREBASE_ADMIN',
      'E2E_POOL_URL',
      'E2E_POOL_KEY',
      'E2E_ESCROW_SPACE'
    ])
      assert.ok(lines.includes(`${name}: present`), name)
    assert.ok(!lines.some(line => line.includes('DIGITALOCEAN')))
    assert.ok(!lines.some(line => line.startsWith('WARNING')))
    noValues(lines)
  })

  it("counts the work key's own live machines through machines.ts's list", async () => {
    const { code, lines, mason } = await check(MASON_ENV, fake => {
      fake.addMachine(TEST_WORK_KEY, { state: 'ready' })
      fake.addMachine(TEST_WORK_KEY, { state: 'destroyed' })
      fake.addMachine(TEST_WORK_KEY, { state: 'destroying' })
      fake.addMachine(TEST_TESTER_KEY, { state: 'ready' })
    })
    assert.equal(code, 0, lines.join('\n'))
    assert.ok(lines.includes('testMachines.lease: ok, 1 machine(s) of yours'))
    const asked = mason.requests.filter(request =>
      request.path.startsWith('/api/v2/test-machines')
    )
    assert.deepEqual(
      asked.map(request => request.path),
      ['/api/v2/test-machines']
    )
  })

  it('exits 2 when the work key lacks testMachines.lease', async () => {
    const { code, lines } = await check(MASON_ENV, fake => {
      const work = fake.principals.get(TEST_WORK_KEY)
      if (work == null) throw new Error('no work principal')
      work.permissions = work.permissions.filter(
        permission => permission !== 'testMachines.lease'
      )
    })
    assert.equal(code, 2)
    assert.ok(
      lines.includes(
        'testMachines.lease: 127.0.0.1 answered 403 to the test machine list: your work key (MASON_API_KEY) needs testMachines.lease (Forbidden)'
      ),
      lines.join('\n')
    )
  })

  it('exits 2 when the work key lacks builds.read, or the builds server is away, asking once', async () => {
    const refused = await check(MASON_ENV, fake => {
      const work = fake.principals.get(TEST_WORK_KEY)
      if (work == null) throw new Error('no work principal')
      work.permissions = work.permissions.filter(
        permission => permission !== 'builds.read'
      )
    })
    assert.equal(refused.code, 2)
    assert.ok(
      refused.lines.includes(
        'builds.read: 127.0.0.1 answered 403 to the build list: your work key (MASON_API_KEY) needs builds.read (Forbidden)'
      ),
      refused.lines.join('\n')
    )

    const started = Date.now()
    const away = await check(MASON_ENV, fake => {
      fake.fault = request =>
        request.url.pathname === '/api/v2/builds' ? 502 : undefined
    })
    assert.equal(away.code, 2)
    assert.ok(
      away.lines.some(line => /^builds\.read: .*502/.test(line)),
      away.lines.join('\n')
    )
    // The library's own tries take 3.5 s; a ride would take five minutes:
    assert.ok(Date.now() - started < 60_000)
    // The rest is still checked:
    assert.ok(away.lines.includes('IP_API: present'))
  })

  it('closes what it and `devices` open, with the environment as it was and no home left, even when a listing fails', async () => {
    const homes = (): string[] =>
      readdirSync(tmpdir()).filter(name => name.startsWith('edge-e2e-mason-'))
    // Another test's process may have one open, so only new ones that stay count:
    for (const args of [['devices'], ['secrets', 'check']])
      for (const failing of [false, true]) {
        const mason = fakeMason()
        if (failing)
          mason.devices.fail = ({ path }) =>
            path === 'devices'
              ? { status: 500, code: 'INTERNAL', message: 'no listing' }
              : undefined
        const { origin, pin = '' } = await mason.target()
        const before = homes()
        const variable = process.env.MASON_DAEMON_HOME
        let during: string | undefined
        const inner = mason.answer
        mason.answer = async request => {
          during = during ?? process.env.MASON_DAEMON_HOME
          return await inner(request)
        }
        const env = { ...MASON_ENV, MASON_URL: origin, MASON_PIN: pin }
        const code = await main(args, {
          env: { HOME: mkdtempSync(join(tmpdir(), 'edge-e2e-cli-')), ...env },
          print: () => undefined
        })
        assert.equal(code === 0, !failing, args.join(' '))
        assert.ok(during != null && !before.includes(basename(during)))
        assert.equal(existsSync(during), false, args.join(' '))
        assert.equal(process.env.MASON_DAEMON_HOME, variable)
      }
  })

  it('warns, still exit 0, when the work key can list and read the secrets', async () => {
    const { code, lines } = await check(MASON_ENV, mason => {
      const work = mason.principals.get(TEST_WORK_KEY)
      if (work == null) throw new Error('no work principal')
      work.permissions = [...work.permissions, 'secrets.read']
      work.projects = [...work.projects, 'fixture-project']
    })
    assert.equal(code, 0, lines.join('\n'))
    const warnings = lines.filter(line => line.startsWith('WARNING: '))
    assert.equal(warnings.length, 2)
    assert.match(warnings[0], /can list fixture-project's secret names$/)
    assert.match(
      warnings[1],
      /can read fixture-project's secrets; make a work key without secrets\.read/
    )
    noValues(lines)
  })

  it('exits 2 with a missing name, a missing target, no tester key or a refused one', async () => {
    const missing = await check(MASON_ENV, mason => {
      without(mason, 'IP_API')
    })
    assert.equal(missing.code, 2)
    assert.ok(missing.lines.includes('IP_API: missing'))

    const noFunds = await check(MASON_ENV, mason => {
      for (const name of ['E2E_POOL_URL', 'E2E_POOL_KEY', 'E2E_ESCROW_SPACE'])
        without(mason, name)
    })
    assert.equal(noFunds.code, 2)
    assert.deepEqual(
      noFunds.lines.filter(line => line.startsWith('E2E_')),
      [
        'E2E_POOL_URL: missing',
        'E2E_POOL_KEY: missing',
        'E2E_ESCROW_SPACE: missing'
      ]
    )

    const noTarget = await check({})
    assert.equal(noTarget.code, 2)
    assert.equal(
      noTarget.lines[noTarget.lines.length - 1],
      `blocked: ${NO_TARGET}`
    )
    assert.equal(noTarget.mason.requests.length, 0)

    const { MASON_SECRETS_KEY: _, ...noTester } = MASON_ENV
    const noKey = await check(noTester)
    assert.equal(noKey.code, 2)
    assert.match(
      noKey.lines[noKey.lines.length - 1],
      /^blocked: no tester key: set MASON_SECRETS_KEY/
    )

    // The work key as the tester key sees its own two projects:
    const refused = await check({
      ...MASON_ENV,
      MASON_SECRETS_KEY: TEST_WORK_KEY
    })
    assert.equal(refused.code, 2)
    assert.equal(
      refused.lines[refused.lines.length - 1],
      `blocked: ${oneProject(2)}`
    )
    noValues(refused.lines)

    const unknown = await check({ ...MASON_ENV, MASON_SECRETS_KEY: 'nobody' })
    assert.equal(unknown.code, 2)
    assert.equal(
      unknown.lines[unknown.lines.length - 1],
      'blocked: Mason refused your tester key (MASON_SECRETS_KEY) (401)'
    )
  })
})
