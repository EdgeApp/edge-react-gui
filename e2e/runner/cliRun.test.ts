import assert from 'node:assert/strict'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it, mock } from 'node:test'

import { BUILD_DOWNLOAD_MS } from './apps'
import {
  appIds,
  cacheOf,
  main,
  NO_CHECKOUT,
  parseArgs,
  readStackRef,
  runDepsOf,
  wiringOf
} from './cli'
import { STRAY_EVENTS } from './contain'
import { Blocked } from './errors'
import { execFile } from './exec'
import { CHECKOUT } from './load'
import { NO_TARGET } from './mason'
import { forgetAll } from './redact'
import { IPHONE, PINNED, startBench } from './test/fakeBench'
import { makeFakeControl } from './test/fakeControl'
import {
  type FakeMason,
  fakeMason,
  TEST_SECRETS,
  TEST_TESTER_KEY,
  TEST_WORK_KEY,
  without
} from './test/fakeMason'
import { BUILD, FIXTURE_SPEC, fixtureCheckout, STACK } from './test/fakeRun'
import { fakeSpaces, testConfig } from './test/fakes'
import { secretFiles, writeSecretWorld } from './test/fakeSecretWorld'

afterEach(() => {
  forgetAll()
})

/** No key, secret value or Space key reaches a printed line. */
function noSecrets(lines: string[]): void {
  for (const value of [
    TEST_WORK_KEY,
    TEST_TESTER_KEY,
    ...Object.values(TEST_SECRETS)
  ])
    for (const line of lines) assert.ok(!line.includes(value), line)
}

/** The fake Mason, served, and a runner environment that reaches it. */
interface Served {
  fake: FakeMason
  server: Awaited<ReturnType<FakeMason['serve']>>
  home: string
  lines: string[]
  env: Record<string, string>
  configFile: string
}

async function served(settings: object = {}): Promise<Served> {
  const fake = fakeMason()
  fake.devices.addPhone({ id: 'phone-1@lab', platform: 'ios' })
  fake.devices.addPhone({ id: 'phone-2@lab', platform: 'android' })
  fake.devices.addPhone({
    id: 'bare-3@lab',
    platform: 'android',
    capabilities: undefined
  })
  const server = await fake.serve()
  const home = mkdtempSync(join(tmpdir(), 'edge-e2e-cli-run-'))
  const configFile = join(home, 'local.json')
  writeFileSync(
    configFile,
    JSON.stringify({
      runsDir: join(home, 'runs'),
      buildsDir: join(home, 'builds'),
      stacksDir: join(home, 'stacks'),
      apps: { 'edge-ios': 'co.edgesecure.app' },
      ...settings
    })
  )
  const lines: string[] = []
  const env: Record<string, string> = {
    HOME: home,
    EDGE_E2E_CONFIG: configFile,
    MASON_URL: server.url,
    MASON_PIN: server.pin,
    MASON_API_KEY: TEST_WORK_KEY,
    MASON_SECRETS_KEY: TEST_TESTER_KEY
  }
  return { fake, server, home, lines, env, configFile }
}

describe('the run, devices and goldens commands', () => {
  it('runs a scenario end to end against the served fake, and prints the result path', async () => {
    const s = await served()
    try {
      const { testFile, checkout, harness } = fixtureCheckout()
      const handle = join(s.home, 'handle.json')
      writeFileSync(handle, JSON.stringify(STACK))
      const code = await main(
        [
          'run',
          testFile,
          '--scenario',
          'hello',
          '--surface',
          'ios-app',
          '--stack',
          handle,
          '--app',
          'edge-ios=co.edgesecure.app'
        ],
        {
          env: s.env,
          print: line => s.lines.push(line),
          checkout,
          harness,
          run: {
            build: async () => ({
              ...BUILD,
              builds: {
                ios: s.fake.addBuild({
                  branch: 'b',
                  commit: 'c'.repeat(40),
                  platform: 'ios'
                }),
                android: s.fake.addBuild({
                  branch: 'b',
                  commit: 'c'.repeat(40),
                  platform: 'android'
                })
              }
            }),
            control: () => makeFakeControl(),
            sleep: async () => undefined
          }
        }
      )
      assert.equal(code, 0, s.lines.join('\n'))
      const resultLine = s.lines.find(line => line.startsWith('result: '))!
      const json = JSON.parse(
        readFileSync(resultLine.slice('result: '.length), 'utf8')
      )
      assert.equal(json.status, 'passed')
      assert.equal(json.runner.devices.phone.id, 'phone-1@lab')
      // The app id it installed, recorded and printed:
      assert.deepEqual(json.runner.apps, { 'edge-ios': 'co.edgesecure.app' })
      assert.ok(s.lines.includes('app edge-ios: co.edgesecure.app'))
      assert.equal(s.fake.devices.leases.size, 0)
      // The build came down from the fake builds server, with the key and pin:
      assert.ok(
        s.fake.requests.some(
          row =>
            row.path.endsWith('/api/v2/builds/100/download') &&
            row.authorization === `Bearer ${TEST_WORK_KEY}`
        )
      )
      noSecrets(s.lines)
    } finally {
      await s.server.close()
    }
  })

  it('runs a lane against the served fake, prints its lane.json, and answers its exit code', async () => {
    const s = await served()
    try {
      // A spec that lacks a field the lane rules read:
      const { checkout, harness } = fixtureCheckout({
        spec: FIXTURE_SPEC.replace("  world: 'fixture',\n", '')
      })
      writeFileSync(
        join(checkout, 'e2e', 'lanes.json'),
        JSON.stringify({
          lanes: [
            {
              id: 'LANE1',
              name: 'logins',
              world: 'fixture',
              funds: false,
              push: 'capture',
              scenarios: ['accounts/login/wallets#hello']
            }
          ]
        })
      )
      const deps = {
        env: s.env,
        print: (line: string) => s.lines.push(line),
        checkout,
        harness,
        run: {
          build: async () => {
            throw new Blocked('no build today')
          }
        }
      }
      const args = ['lane', 'run', 'logins', '--surface', 'ios-app']
      // It is refused, with no lane.json to print:
      assert.equal(await main(args, deps), 2)
      assert.match(
        s.lines[s.lines.length - 1],
        /accounts\/login\/wallets: world must be/
      )

      const valid = fixtureCheckout()
      const lanes = join('e2e', 'lanes.json')
      copyFileSync(join(checkout, lanes), join(valid.checkout, lanes))
      const runDir = join(s.home, 'my-lane')
      assert.equal(
        await main([...args, '--run-dir', runDir], {
          ...deps,
          checkout: valid.checkout,
          harness: valid.harness
        }),
        2
      )
      assert.equal(
        s.lines[s.lines.length - 1],
        `lane: ${join(runDir, 'lane.json')}`
      )
      const json = JSON.parse(readFileSync(join(runDir, 'lane.json'), 'utf8'))
      assert.equal(json.status, 'blocked')
      assert.equal(json.reason, 'no build today')
      noSecrets(s.lines)
    } finally {
      await s.server.close()
    }
  })

  it('runs lanes with --surface and --parallel as given, and answers the worst exit code', async () => {
    const s = await served()
    s.fake.devices.addPhone({ id: 'phone-4@lab', platform: 'android' })
    try {
      const { checkout, harness } = fixtureCheckout()
      const lane = {
        id: 'LANE1',
        name: 'a',
        world: 'fixture',
        funds: false,
        push: 'capture',
        scenarios: ['accounts/login/wallets#hello']
      }
      writeFileSync(
        join(checkout, 'e2e', 'lanes.json'),
        JSON.stringify({ lanes: [lane, { ...lane, id: 'LANE2', name: 'b' }] })
      )
      const given: string[][] = []
      let running = 0
      let most = 0
      /** How many listen for each interrupt and stray error on this process. */
      const listening = (): number[] =>
        ['SIGINT', 'SIGTERM', 'SIGHUP', ...STRAY_EVENTS].map(event =>
          process.listenerCount(event)
        )
      const before = listening()
      const run = async (...flags: string[]): Promise<number> => {
        given.length = 0
        most = 0
        const args = ['lanes', 'run', '--lanes', 'a,b']
        return await main([...args, '--surface', 'android-app', ...flags], {
          env: s.env,
          print: line => s.lines.push(line),
          checkout,
          harness,
          lanes: {
            stackImage: async () => undefined,
            laneProcess: async laneArgs => {
              given.push(laneArgs)
              assert.deepEqual(
                listening(),
                before.map(count => count + 1)
              )
              most = Math.max(most, ++running)
              await new Promise(resolve => setTimeout(resolve, 5))
              --running
              const dir = laneArgs[laneArgs.indexOf('--run-dir') + 1]
              const status = laneArgs[2] === 'a' ? 'failed' : 'passed'
              mkdirSync(dir, { recursive: true })
              writeFileSync(
                join(dir, 'lane.json'),
                JSON.stringify({ lane: laneArgs[2], status, minutes: 1 })
              )
              return 0
            }
          }
        })
      }
      assert.equal(await run('--parallel', '1'), 1, s.lines.join('\n'))
      assert.equal(most, 1)
      assert.deepEqual(
        given.map(args => args.slice(0, 6)),
        ['a', 'b'].map(name => [
          'lane',
          'run',
          name,
          '--surface',
          'android-app',
          '--run-dir'
        ])
      )
      // Without it, both free phones are used:
      assert.equal(await run(), 1)
      assert.equal(most, 2)
      assert.deepEqual(listening(), before)
      noSecrets(s.lines)
    } finally {
      await s.server.close()
    }
  })

  it("counts a run's stack that is already gone as down", async () => {
    const s = await served()
    try {
      const { stackDown } = runDepsOf(
        testConfig(),
        wiringOf(s.env, {}),
        {},
        line => s.lines.push(line),
        s.env
      )
      await stackDown('e2e-paul_addE2eTests1-20261204-120000')
      await assert.rejects(stackDown('nope'), /nope is not a stack id/)
    } finally {
      await s.server.close()
    }
  })

  it('exits 3, never 0, from a command that Node runs out of work for', async () => {
    const home = mkdtempSync(join(tmpdir(), 'edge-e2e-cli-run-'))
    const stub = join(home, 'stub.js')
    writeFileSync(
      stub,
      `const Module = require('node:module')
const load = Module._load
Module._load = (id, ...rest) => id === './lanes'
  ? { ...load(id, ...rest), runLane: async () => await new Promise(() => {}) }
  : load(id, ...rest)`
    )
    for (const entry of ['e2e/cli.ts', 'e2e/runner/cli.ts']) {
      const { code, stdout, stderr } = await execFile(
        process.execPath,
        ['-r', 'sucrase/register', '-r', stub, entry].concat([
          'lane',
          'run',
          'a',
          '--surface',
          'ios-app'
        ]),
        {
          cwd: CHECKOUT,
          env: {
            PATH: process.env.PATH,
            HOME: home,
            EDGE_E2E_CONFIG: join(home, 'none.json')
          }
        }
      )
      assert.deepEqual([code, stdout], [3, ''], `${entry}: ${stderr}`)
    }
  })

  it('hands --production to the build, and production: false without it', async () => {
    const s = await served()
    try {
      const { testFile, checkout, harness } = fixtureCheckout()
      const handle = join(s.home, 'handle.json')
      writeFileSync(handle, JSON.stringify(STACK))
      const buildOptions: unknown[] = []
      for (const extra of [[], ['--production']]) {
        const code = await main(
          [
            'run',
            testFile,
            '--scenario',
            'hello',
            '--surface',
            'ios-app',
            '--stack',
            handle,
            ...extra
          ],
          {
            env: s.env,
            print: line => s.lines.push(line),
            checkout,
            harness,
            run: {
              build: async (_withs, _checkout, options) => {
                buildOptions.push(options)
                return {
                  ...BUILD,
                  builds: {
                    ios: s.fake.addBuild({
                      branch: 'b',
                      commit: 'c'.repeat(40),
                      platform: 'ios'
                    }),
                    android: s.fake.addBuild({
                      branch: 'b',
                      commit: 'c'.repeat(40),
                      platform: 'android'
                    })
                  }
                }
              },
              control: () => makeFakeControl(),
              sleep: async () => undefined
            }
          }
        )
        assert.equal(code, 0, s.lines.join('\n'))
      }
      // The develop app's build, unless the run asks for production:
      assert.deepEqual(buildOptions, [
        { production: false },
        { production: true }
      ])
    } finally {
      await s.server.close()
    }
  })

  it('blocks an excluded-only run before any the builds server or stack call', async () => {
    const s = await served()
    try {
      const { testFile, checkout, harness } = fixtureCheckout()
      const code = await main(
        [
          'run',
          testFile,
          '--surface',
          'ios-app',
          '--exclude-devices',
          'phone-1@lab'
        ],
        {
          env: s.env,
          print: line => s.lines.push(line),
          checkout,
          harness
        }
      )
      assert.equal(code, 2)
      assert.ok(
        s.lines.includes(
          'blocked: no physical ios-phone that is not excluded (excluded: phone-1@lab)'
        )
      )
      // Only the tester key's project and its secrets were read:
      assert.deepEqual(
        s.fake.requests.filter(
          row =>
            row.path !== '/api/v2/projects' &&
            !row.path.startsWith('/api/v2/projects/fixture-project/secrets')
        ),
        []
      )
      assert.equal(s.fake.runs.length, 0)
    } finally {
      await s.server.close()
    }
  })

  it('exits 2 for a blocked run and on bad arguments', async () => {
    const s = await served()
    try {
      const { testFile, checkout, harness } = fixtureCheckout()
      const run = async (
        args: string[],
        env: Record<string, string> = s.env
      ): Promise<number> =>
        await main(args, {
          env,
          print: line => s.lines.push(line),
          checkout,
          harness
        })
      assert.equal(await run(['run']), 2)
      assert.equal(await run(['run', testFile, '--app', 'nope']), 2)
      assert.match(
        s.lines[s.lines.length - 1],
        /--app takes <kind>=<id>, not nope/
      )
      const { MASON_API_KEY: _, ...noWorkKey } = s.env
      assert.equal(await run(['run', testFile, '--stack', 'p07'], noWorkKey), 2)
      assert.ok(
        s.lines.some((line: string) => line.includes(NO_TARGET)),
        s.lines.join('\n')
      )
      assert.equal(await run(['run', testFile, '--secrets-file', 'x']), 2)
      assert.match(
        s.lines[s.lines.length - 1],
        /^blocked: there is no secrets file: the runner reads its testing secrets with your tester key \(MASON_SECRETS_KEY\), from the one Mason project it is scoped to$/
      )
    } finally {
      await s.server.close()
    }
  })

  it('blocks a test file from another checkout, before any device call', async () => {
    const s = await served()
    try {
      const { testFile } = fixtureCheckout()
      const code = await main(['run', testFile, '--stack', 'p07'], {
        env: s.env,
        print: line => s.lines.push(line)
      })
      assert.equal(code, 2)
      assert.ok(
        s.lines.includes(
          `blocked: ${testFile} is not in this checkout (${CHECKOUT}); the runner runs the checkout it is in, so run npm run e2e in the checkout that holds it`
        ),
        s.lines.join('\n')
      )
      assert.deepEqual(s.fake.devices.seen, [])
    } finally {
      await s.server.close()
    }
  })

  it('lists the devices with class, features, holder and exclusion', async () => {
    const s = await served({ excludeDevices: ['phone-2@lab'] })
    try {
      const run = async (args: string[]): Promise<number> =>
        await main(args, {
          env: s.env,
          print: line => s.lines.push(line)
        })
      s.fake.devices.leases.set('lease-9@lab', {
        id: 'lease-9@lab',
        device: 'phone-1@lab',
        holder: 'key:other',
        label: 'e8-busy',
        ttlSec: 60,
        state: 'active'
      })
      s.fake.devices.phones[0].lease = 'lease-9@lab'
      assert.equal(await run(['devices']), 0)
      assert.deepEqual(s.lines, [
        'phone-1@lab  ios-phone  []  leased by key:other (e8-busy)',
        'phone-2@lab  android-phone  []  free  excluded',
        'bare-3@lab  (no class)  []  free'
      ])
      s.fake.devices.phones.length = 0
      s.lines.length = 0
      assert.equal(await run(['devices']), 0)
      assert.deepEqual(s.lines, ['127.0.0.1 lists no device'])
      assert.equal(await run(['devices', 'extra']), 2)
    } finally {
      await s.server.close()
    }
    const unset = await served()
    await unset.server.close()
    const { MASON_URL: _, MASON_API_KEY: _key, ...noTarget } = unset.env
    assert.equal(
      await main(['devices'], {
        env: noTarget,
        print: line => unset.lines.push(line)
      }),
      2
    )
    assert.equal(unset.lines[0], `blocked: ${NO_TARGET}`)
  })

  it('checks the work key and the tester key over the pinned connection in secrets check', async () => {
    const s = await served()
    try {
      const run = async (): Promise<number> =>
        await main(['secrets', 'check'], {
          env: s.env,
          print: line => s.lines.push(line)
        })
      assert.equal(await run(), 0, s.lines.join('\n'))
      assert.ok(s.lines.includes('testDevices.read: 3 device(s) listed'))
      assert.ok(
        s.lines.includes(
          'testDevices.lease: present (the check leased nothing)'
        )
      )
      assert.ok(s.lines.includes('TESTING_SPACE: present'))
      noSecrets(s.lines)
      assert.equal(s.fake.devices.leases.size, 0)
      s.lines.length = 0
      s.fake.devices.permissions = ['testDevices.read']
      assert.equal(await run(), 2)
      assert.ok(
        s.lines.some((line: string) =>
          /^testDevices\.lease: .*answered 403 to the devices target lease: your work key \(MASON_API_KEY\) needs testDevices\.lease/.test(
            line
          )
        )
      )
    } finally {
      await s.server.close()
    }
  })

  it('merges and drops goldens stages', async () => {
    const s = await served()
    await s.server.close()
    const s3 = fakeSpaces()
    const key = {
      accessKey: 'TESTACCESS',
      secretKey: 'test-space-secret-0001'
    }
    await s3.putObject(
      key,
      'fixture-bucket',
      'goldens/paul_x/edge/a.11.png',
      Buffer.from('a')
    )
    const run = async (args: string[]): Promise<number> =>
      await main(args, {
        env: s.env,
        print: line => s.lines.push(line),
        openMaster: s.fake.open,
        s3For: () => s3
      })
    assert.equal(
      await run([
        'goldens',
        'merge',
        '--from',
        'paul_x',
        '--to',
        'develop',
        '--dry-run'
      ]),
      0
    )
    assert.match(s.lines[0], /^dry run: would copy 1 of 1/)
    assert.equal(await run(['goldens', 'drop', '--stage', 'paul_x']), 2)
    assert.match(
      s.lines[s.lines.length - 1],
      /^blocked: goldens\/paul_x\/ was never promoted/
    )
    assert.equal(
      await run(['goldens', 'merge', '--from', 'paul_x', '--to', 'develop']),
      0
    )
    assert.equal(await run(['goldens', 'drop', '--stage', 'paul_x']), 0)
    assert.equal(await run(['goldens', 'drop', '--stage', 'develop']), 2)
    assert.equal(await run(['goldens', 'merge', '--from', 'paul_x']), 2)
    assert.equal(await run(['goldens', 'drop']), 2)
    assert.equal(await run(['goldens', 'promote']), 2)
  })

  it("merges only onto a parent in the checkout's goldens.json, and refuses --checkout", async () => {
    const s = await served()
    await s.server.close()
    const s3 = fakeSpaces()
    const key = {
      accessKey: 'TESTACCESS',
      secretKey: 'test-space-secret-0001'
    }
    const gui = mkdtempSync(join(tmpdir(), 'edge-e2e-gui-suite-'))
    mkdirSync(join(gui, 'e2e', 'tests'), { recursive: true })
    writeFileSync(
      join(gui, 'e2e', 'goldens.json'),
      JSON.stringify({ directory: 'edge', parents: { '*': ['staging'] } })
    )
    await s3.putObject(
      key,
      'fixture-bucket',
      'goldens/paul_x/edge/a.11.png',
      Buffer.from('a')
    )
    const run = async (args: string[]): Promise<number> =>
      await main(args, {
        env: s.env,
        print: line => s.lines.push(line),
        openMaster: s.fake.open,
        s3For: () => s3,
        checkout: gui
      })
    assert.equal(
      await run(['goldens', 'merge', '--from', 'paul_x', '--to', 'develop']),
      2
    )
    assert.match(
      s.lines[s.lines.length - 1],
      /develop is not in paul_x > staging/
    )
    assert.equal(
      await run([
        'goldens',
        'merge',
        '--from',
        'paul_x',
        '--to',
        'staging',
        '--dry-run'
      ]),
      0
    )
    for (const args of [
      [
        'goldens',
        'merge',
        '--from',
        'paul_x',
        '--to',
        'staging',
        '--checkout',
        gui
      ],
      ['run', 'e2e/tests/x.e2e.ts', `--checkout=${gui}`],
      ['build', '--checkout', gui],
      ['stack', 'up', '--checkout', gui]
    ]) {
      assert.equal(await run(args), 2)
      assert.equal(s.lines[s.lines.length - 1], `blocked: ${NO_CHECKOUT}`)
    }
  })

  it('checks TESTING_SPACE up front on every run, IP_API with stack up, and nothing for DigitalOcean', async () => {
    const mason = fakeMason()
    const env = {
      MASON_URL: 'https://mason.example.test',
      MASON_API_KEY: TEST_WORK_KEY,
      MASON_SECRETS_KEY: TEST_TESTER_KEY
    }
    const depsFor = (): ReturnType<typeof runDepsOf> => {
      const deps = { openMaster: mason.open }
      return runDepsOf(
        testConfig(),
        wiringOf(env, deps),
        deps,
        () => undefined,
        env
      )
    }
    assert.ok(
      !mason.secrets['fixture-project'].some(
        variant => variant.name === 'DIGITALOCEAN'
      )
    )
    assert.deepEqual(
      await depsFor().checkKeys({
        goldens: false,
        stack: 'reuse',
        specSecrets: []
      }),
      {}
    )
    // A deliver scenario's own stack needs the Firebase key; one it takes does not:
    const firebaseReads = (): number =>
      mason.requests.filter(
        request =>
          request.path.includes('/secrets/') &&
          mason.secrets['fixture-project'].some(
            variant =>
              variant.name === 'PUSH_FIREBASE_ADMIN' &&
              request.path.endsWith(`/${variant.id}`)
          )
      ).length
    await depsFor().checkKeys({
      goldens: false,
      stack: 'reuse',
      specSecrets: [],
      push: 'deliver'
    })
    await depsFor().checkKeys({ goldens: false, stack: 'up', specSecrets: [] })
    assert.equal(firebaseReads(), 0)
    await depsFor().checkKeys({
      goldens: false,
      stack: 'up',
      specSecrets: [],
      push: 'deliver'
    })
    assert.equal(firebaseReads(), 1)
    // A value that is no service account blocks here, before any build:
    without(mason, 'PUSH_FIREBASE_ADMIN')
    mason.addSecret('PUSH_FIREBASE_ADMIN', 'not-a-service-account-0001')
    await assert.rejects(
      depsFor().checkKeys({
        goldens: false,
        stack: 'up',
        specSecrets: [],
        push: 'deliver'
      }),
      (error: Error) =>
        error.name === 'Blocked' &&
        error.message ===
          "secret PUSH_FIREBASE_ADMIN is not a Firebase service account's JSON key: it is not JSON"
    )
    without(mason, 'IP_API')
    await assert.rejects(
      depsFor().checkKeys({ goldens: false, stack: 'up', specSecrets: [] }),
      /secret ipApi is not among Mason's fixture-project secrets \(IP_API\)/
    )
    assert.deepEqual(
      await depsFor().checkKeys({
        goldens: false,
        stack: 'reuse',
        specSecrets: []
      }),
      {}
    )
    without(mason, 'TESTING_SPACE')
    await assert.rejects(
      depsFor().checkKeys({ goldens: false, stack: 'reuse', specSecrets: [] }),
      /secret testingSpace is not among Mason's fixture-project secrets \(TESTING_SPACE\)/
    )
  })

  it("fetches the pool's and the escrow's secrets for funds alone, and blocks on a missing or malformed one", async () => {
    const mason = fakeMason()
    const env = {
      MASON_URL: 'https://mason.example.test',
      MASON_API_KEY: TEST_WORK_KEY,
      MASON_SECRETS_KEY: TEST_TESTER_KEY
    }
    const depsFor = (): ReturnType<typeof runDepsOf> => {
      const deps = { openMaster: mason.open, s3For: () => fakeSpaces() }
      return runDepsOf(
        testConfig(),
        wiringOf(env, deps),
        deps,
        () => undefined,
        env
      )
    }
    const reads = (): number =>
      mason.requests.filter(({ path }) => path.includes('/secrets/')).length
    const needs = { goldens: false, stack: 'reuse' as const, specSecrets: [] }
    await depsFor().checkKeys(needs)
    assert.equal(reads(), 1)
    await depsFor().checkKeys({ ...needs, funds: true })
    assert.equal(reads(), 5)
    const { pool, escrow } = await depsFor().funds()
    assert.equal(typeof pool.budget, 'function')
    assert.deepEqual(await escrow.list('open'), { folders: [], strays: [] })

    without(mason, 'E2E_POOL_URL')
    await assert.rejects(depsFor().checkKeys({ ...needs, funds: true }), {
      name: 'Blocked'
    })
    await depsFor().checkKeys(needs)
    mason.addSecret('E2E_POOL_URL', '{"url":"http://pool.example.test"}')
    await assert.rejects(depsFor().funds(), (error: Error) => {
      assert.equal(error.name, 'Blocked')
      assert.ok(!error.message.includes('pool.example.test'))
      return true
    })
  })

  it('takes --release-candidate and --leave-funds as switches', () => {
    const { positional, flags } = parseArgs(
      ['--release-candidate', 'swaps', '--leave-funds'],
      ['release-candidate', 'leave-funds']
    )
    assert.deepEqual(positional, ['swaps'])
    assert.deepEqual(flags, {
      ...{ 'release-candidate': 'true', 'leave-funds': 'true' }
    })
  })

  it('refuses server flags as unknown, and ignores EDGE_E2E_* server variables', async () => {
    const s = await served()
    const other = await served()
    try {
      const run = async (
        args: string[],
        env: Record<string, string>
      ): Promise<number> =>
        await main(args, { env, print: line => s.lines.push(line) })
      const { testFile } = fixtureCheckout()
      for (const flag of [
        '--mason-url',
        '--mason-pin',
        '--devices-url',
        '--devices-pin'
      ]) {
        assert.equal(await run(['run', testFile, flag, 'x'], s.env), 2)
        assert.match(
          s.lines[s.lines.length - 1],
          new RegExp(`^blocked: unknown flag ${flag}\n`)
        )
      }
      // Variables naming another server reach nothing; the work target decides:
      const { MASON_URL: _, MASON_API_KEY: _key, ...noTarget } = s.env
      const named = {
        EDGE_E2E_MASON_URL: other.server.url,
        EDGE_E2E_MASON_PIN: other.server.pin,
        EDGE_E2E_DEVICES_URL: other.server.url,
        EDGE_E2E_DEVICES_PIN: other.server.pin
      }
      assert.equal(await run(['devices'], { ...noTarget, ...named }), 2)
      assert.equal(s.lines[s.lines.length - 1], `blocked: ${NO_TARGET}`)
      assert.equal(await run(['devices'], { ...s.env, ...named }), 0)
      assert.deepEqual(other.fake.requests, [])
      assert.deepEqual(other.fake.devices.seen, [])
    } finally {
      await s.server.close()
      await other.server.close()
    }
  })

  it('parses run flags: repeated --app, comma lists, and a greedy --accept-goldens', () => {
    const known = [
      'app',
      'exclude-devices',
      'accept-goldens',
      'scenario',
      'dry-run'
    ]
    const parsed = parseArgs(
      [
        '--accept-goldens',
        'wallets-listed',
        'settings-scrolled',
        'x/tour.e2e.ts',
        '--app',
        'edge-ios=a',
        '--app=edge-android=b',
        '--exclude-devices',
        'p1@lab,p2@lab',
        '--exclude-devices=p3@lab',
        '--dry-run',
        '--scenario',
        'tour'
      ],
      known
    )
    assert.deepEqual(parsed.positional, ['x/tour.e2e.ts'])
    assert.deepEqual(parsed.lists, {
      'accept-goldens': ['wallets-listed', 'settings-scrolled'],
      app: ['edge-ios=a', 'edge-android=b'],
      'exclude-devices': ['p1@lab', 'p2@lab', 'p3@lab']
    })
    assert.deepEqual(parsed.flags, { 'dry-run': 'true', scenario: 'tour' })
    assert.deepEqual(parseArgs(['--accept-goldens=a,b'], known).lists, {
      'accept-goldens': ['a', 'b']
    })
    assert.throws(
      () => parseArgs(['--accept-goldens', '--scenario', 'x'], known),
      /--accept-goldens needs a value/
    )
    assert.deepEqual(appIds(['edge-ios=co.edgesecure.app']), {
      'edge-ios': 'co.edgesecure.app'
    })
    assert.throws(() => appIds(['edge-ios=']), /--app takes <kind>=<id>/)
  })

  it('fetches a module from moduleRemotes when the settings name one', () => {
    const config = {
      ...testConfig(),
      moduleRemotes: { 'edge-react-gui': '/repos/gui.git' }
    }
    const cache = cacheOf(config, {}, () => undefined)
    assert.equal(cache.remoteFor?.('edge-react-gui'), '/repos/gui.git')
    assert.match(
      cache.remoteFor?.('edge-core-js') ?? '',
      /github\.com.*edge-core-js\.git$/
    )
    assert.equal(
      cacheOf(testConfig(), {}, () => undefined).remoteFor,
      undefined
    )
  })

  it("reads a stack from a handle file, keeping the handle's fields only", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-ref-'))
    const ctx = {
      stacksDir: dir,
      source: 'MASON_API_KEY' as const,
      machines: undefined as any,
      relayFor: undefined as any
    }
    const handle = join(dir, 'handle.json')
    // A full record, as `stack up` writes it, secrets and machine included:
    writeFileSync(
      handle,
      JSON.stringify({
        version: 2,
        id: 'e2e-paul_x-20261204-120000',
        machine: 'tm-aaaaaaaaaa',
        couch: { port: 5984, user: 'admin', password: 'test-couch-0001' },
        ...STACK
      })
    )
    const read = await readStackRef(ctx, handle)
    assert.deepEqual(Object.keys(read).sort(), [
      'commits',
      'control',
      'hosts',
      'name'
    ])
    assert.deepEqual(read, STACK)
    // A delivering stack's record keeps its push mode:
    writeFileSync(
      handle,
      JSON.stringify({
        version: 2,
        id: 'e2e-paul_x-20261204-120000',
        machine: 'tm-aaaaaaaaaa',
        couch: { port: 5984, user: 'admin', password: 'test-couch-0001' },
        ...STACK,
        push: 'deliver'
      })
    )
    assert.deepEqual(await readStackRef(ctx, handle), {
      ...STACK,
      push: 'deliver'
    })
    const { commits, ...noCommits } = STACK
    writeFileSync(handle, JSON.stringify(noCommits))
    assert.deepEqual(await readStackRef(ctx, handle), {
      ...noCommits,
      commits: {}
    })
    writeFileSync(handle, JSON.stringify({ name: 'p01' }))
    await assert.rejects(readStackRef(ctx, handle), /holds no stack handle/)
    writeFileSync(handle, '{ nope')
    await assert.rejects(readStackRef(ctx, handle), /is not a JSON handle file/)
    await assert.rejects(
      readStackRef(ctx, 'p01'),
      /--stack takes a stack id or a handle file, not p01/
    )
    assert.equal(commits != null, true)
  })

  it('downloads a build whole, on the work key, within BUILD_DOWNLOAD_MS', async t => {
    const s = await served()
    try {
      const config = JSON.parse(readFileSync(s.configFile, 'utf8'))
      const wiring = wiringOf(s.env, {})
      const deps = runDepsOf(
        { ...testConfig(), ...config },
        wiring,
        {},
        line => s.lines.push(line),
        s.env
      )
      const build = s.fake.addBuild({
        branch: 'b',
        commit: 'c'.repeat(40),
        platform: 'ios'
      })
      const dir = join(s.home, 'builds')
      mkdirSync(dir)
      const file = join(dir, 'edge.ipa')
      const timers = t.mock.method(globalThis, 'setTimeout')
      await deps.download(build.id, file)
      // The lock on the build's download names its end BUILD_DOWNLOAD_MS
      // after it is taken, and its waiters trust the download to end by then:
      const limits = timers.mock.calls.filter(
        call => call.arguments[1] === BUILD_DOWNLOAD_MS
      )
      assert.equal(limits.length, 1)
      assert.ok(readFileSync(file).equals(s.fake.buildBytes(build.id)))
      assert.deepEqual(readdirSync(dir), ['edge.ipa'])
      wiring.close()
    } finally {
      await s.server.close()
    }
  })

  it('wires the real run dependencies', async () => {
    const s = await served()
    try {
      const config = JSON.parse(readFileSync(s.configFile, 'utf8'))
      const full = { ...testConfig(), ...config }
      const deps = runDepsOf(
        full,
        wiringOf(s.env, {}),
        {},
        line => s.lines.push(line),
        s.env
      )
      assert.deepEqual(
        await deps.checkKeys({
          goldens: true,
          stack: 'reuse',
          specSecrets: []
        }),
        {}
      )
      const devices = deps.devices(join(s.home, 'a-run'))
      assert.equal((await devices.list()).length, 3)
      assert.ok(existsSync(join(s.home, 'a-run', 'mason-home')))
      await devices.close()
      const build = s.fake.addBuild({
        branch: 'b',
        commit: 'c'.repeat(40),
        platform: 'ios'
      })
      const file = join(s.home, 'edge.ipa')
      await deps.download(build.id, file)
      assert.ok(readFileSync(file).equals(s.fake.buildBytes(build.id)))
      assert.equal(typeof (await deps.goldens()).get, 'function')
      assert.equal(typeof deps.control(STACK).restoreWorld, 'function')
      // A pin of the checkout, whose blob the Space does not hold:
      const { checkout } = fixtureCheckout()
      writeSecretWorld(checkout, secretFiles('secret-wired'))
      const withSpace = runDepsOf(
        full,
        wiringOf(s.env, {}),
        { s3For: () => fakeSpaces() },
        () => undefined,
        s.env
      )
      await assert.rejects(withSpace.secretWorld(checkout, 'secret-wired'), {
        name: 'Blocked',
        message: `the testing Space has no blob ${'a'.repeat(
          64
        )} of world secret-wired`
      })
      assert.equal(typeof withSpace.nonces().nonce, 'function')
      // The check's terms reach the real nonce client: a server whose newest
      // block is stamped before `after` is waited for with the given sleep,
      // and the count is read at the block stamped after it.
      const after = Date.now() - 5000
      const blocks = [
        { number: '0x10', timestamp: after - 15_000 },
        { number: '0x11', timestamp: after + 1000 }
      ]
      const countedAt: unknown[] = []
      const fetched = mock.method(
        globalThis,
        'fetch',
        async (url: string, init: RequestInit) => {
          const { id, method, params } = JSON.parse(init.body as string)
          const result =
            method === 'eth_chainId'
              ? '0x1'
              : method === 'eth_getBlockByNumber'
              ? {
                  number: blocks[0].number,
                  timestamp: `0x${Math.floor(
                    blocks[0].timestamp / 1000
                  ).toString(16)}`
                }
              : (countedAt.push(params[1]), '0x5')
          return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }))
        }
      )
      try {
        const slept: number[] = []
        const terms = {
          after,
          sleep: async (ms: number) => {
            slept.push(ms)
            blocks.shift()
          }
        }
        const rpc = runDepsOf(
          { ...full, evmRpcServers: { ethereum: ['https://rpc.example'] } },
          wiringOf(s.env, {}),
          {},
          () => undefined,
          s.env
        ).nonces(terms)
        assert.equal(await rpc.nonce('ethereum', `0x${'ab'.repeat(20)}`), 5)
        assert.equal(slept.length, 1)
        assert.deepEqual(countedAt, ['0x11'])
      } finally {
        fetched.mock.restore()
      }
      await deps.sleep(1)
      assert.ok(deps.now() instanceof Date)
      const bare = { HOME: s.home }
      const noUrl = runDepsOf(
        full,
        wiringOf(bare, {}),
        {},
        () => undefined,
        bare
      )
      await assert.rejects(noUrl.download(1, file), (error: Error) => {
        assert.equal(error.message, NO_TARGET)
        return true
      })
      assert.equal(
        deps.load(join(CHECKOUT, 'e2e/tests/accounts/login/wallets.e2e.ts'))
          .spec.id,
        'accounts/login/wallets'
      )
    } finally {
      await s.server.close()
    }
  })
})

describe('the fake bench', () => {
  it('serves a whole run, and scripts its failures', async () => {
    const out = mkdtempSync(join(tmpdir(), 'edge-e2e-bench-'))
    const { checkout, testFile, harness } = fixtureCheckout()
    const bench = await startBench({ out, pinInto: checkout })
    const runOnce = async (
      extra: string[] = [],
      env: Record<string, string> = {
        EDGE_E2E_CONFIG: join(out, 'config.json'),
        ...bench.servers
      }
    ): Promise<{ code: number; lines: string[] }> => {
      const lines: string[] = []
      const code = await main(
        [
          'run',
          testFile,
          '--scenario',
          'hello',
          '--surface',
          'ios-app',
          '--stack',
          join(out, 'stack.json'),
          '--app',
          'edge-ios=co.edgesecure.app',
          ...extra
        ],
        {
          env: { HOME: out, ...env },
          print: line => lines.push(line),
          checkout,
          harness,
          s3For: bench.s3For,
          run: {
            build: async () => ({
              ...BUILD,
              builds: {
                ios: bench.fake.addBuild({
                  branch: 'b',
                  commit: 'c'.repeat(40),
                  platform: 'ios'
                }),
                android: bench.fake.addBuild({
                  branch: 'b',
                  commit: 'c'.repeat(40),
                  platform: 'android'
                })
              }
            })
          }
        }
      )
      return { code, lines }
    }
    try {
      const first = await runOnce()
      assert.equal(first.code, 0, first.lines.join('\n'))
      assert.ok(
        existsSync(
          join(checkout, 'e2e', 'goldens', 'edge', `${PINNED[0]}.sha256`)
        )
      )
      // servers.env holds the runner environment for the fake:
      const env = readFileSync(join(out, 'servers.env'), 'utf8')
      assert.deepEqual(
        Object.fromEntries(
          env
            .trim()
            .split('\n')
            .map(line => line.split(/=(.*)/s, 2))
        ),
        bench.servers
      )
      // Without them, the run blocks before any request:
      const bare = await runOnce([], {
        EDGE_E2E_CONFIG: join(out, 'config.json')
      })
      assert.equal(bare.code, 2)
      assert.ok(bare.lines.includes(`blocked: ${NO_TARGET}`))
      const excluded = await runOnce(['--exclude-devices', IPHONE])
      assert.equal(excluded.code, 2)
      assert.ok(
        excluded.lines.some(
          line =>
            line ===
            `blocked: no physical ios-phone that is not excluded (excluded: ${IPHONE})`
        )
      )
    } finally {
      await bench.close()
    }
    const stepOut = mkdtempSync(join(tmpdir(), 'edge-e2e-bench-'))
    const stepBench = await startBench({
      out: stepOut,
      fail: 'step-outage'
    })
    try {
      const lines: string[] = []
      const code = await main(
        [
          'run',
          testFile,
          '--surface',
          'ios-app',
          '--stack',
          join(stepOut, 'stack.json')
        ],
        {
          checkout,
          harness,
          env: {
            HOME: stepOut,
            EDGE_E2E_CONFIG: join(stepOut, 'config.json'),
            ...stepBench.servers
          },
          print: line => lines.push(line),
          s3For: stepBench.s3For,
          run: {
            build: async () => ({
              ...BUILD,
              builds: {
                ios: stepBench.fake.addBuild({
                  branch: 'b',
                  commit: 'c'.repeat(40),
                  platform: 'ios'
                }),
                android: stepBench.fake.addBuild({
                  branch: 'b',
                  commit: 'c'.repeat(40),
                  platform: 'android'
                })
              }
            })
          }
        }
      )
      assert.equal(code, 3, lines.join('\n'))
      const resultLine = lines.find(line => line.startsWith('result: '))!
      const json = JSON.parse(
        readFileSync(resultLine.slice('result: '.length), 'utf8')
      )
      assert.deepEqual(
        json.runner.masonOutage,
        {
          code: 'PEER_UNAVAILABLE',
          call: `${IPHONE} tapOn`,
          during: 'scenario'
        },
        lines.join('\n')
      )
    } finally {
      await stepBench.close()
    }
  })

  it('starts benches at once on ports the OS assigns, and hands those out', async () => {
    const outs = [0, 1].map(() =>
      mkdtempSync(join(tmpdir(), 'edge-e2e-bench-'))
    )
    const started = await Promise.allSettled(
      outs.map(async out => await startBench({ out }))
    )
    const benches = started.flatMap(result =>
      result.status === 'fulfilled' ? [result.value] : []
    )
    try {
      for (const result of started)
        if (result.status === 'rejected') throw result.reason
      const urls: string[] = []
      for (const [index, bench] of benches.entries()) {
        const out = outs[index]
        const stack = JSON.parse(readFileSync(join(out, 'stack.json'), 'utf8'))
        // The stack handle's control URL reaches this bench's control server:
        const health = await fetch(`${stack.control.url}/health`, {
          headers: { authorization: `Bearer ${stack.control.token}` }
        })
        assert.deepEqual(await health.json(), { active: true, units: {} })
        // The S3 client reaches this bench's bucket, which holds the pin's image:
        const sha = readFileSync(
          join(out, 'pins', 'edge', `${PINNED[0]}.sha256`),
          'utf8'
        ).trim()
        assert.equal(
          await bench
            .s3For()
            .objectExists(
              { accessKey: 'fixture-access', secretKey: 'fixture-secret' },
              'fixture-bucket',
              `goldens/develop/edge/${PINNED[0]}.${sha}.png`
            ),
          true
        )
        // servers.env names the bound Mason URL:
        assert.ok(
          readFileSync(join(out, 'servers.env'), 'utf8')
            .split('\n')
            .includes(`MASON_URL=${bench.servers.MASON_URL}`)
        )
        urls.push(bench.servers.MASON_URL, stack.control.url)
      }
      for (const url of urls) assert.match(url, /^https?:\/\/127\.0\.0\.1:\d+$/)
      assert.equal(new Set(urls).size, 4)
    } finally {
      for (const bench of benches) await bench.close()
    }
  })
})
