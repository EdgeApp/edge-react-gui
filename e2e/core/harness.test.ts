/**
 * @jest-environment node
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type DeviceAttachOptions, MasonError } from '@edge.app/mason'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import { launchCleared } from '../rigs/launch'
import { fakeServerLog, makeFakeControl } from '../test/fakeControl'
import {
  commandFailure,
  type FakeDevice,
  makeFakeDevice,
  stepResult
} from '../test/fakeDevice'
import { makeFakePushPhone } from '../test/fakePushPhone'
import { makeFakePushStack, PUSH_ACCOUNT } from '../test/fakePushStack'
import { INFO_HOST, makeHandoff, makeLive } from '../test/handoff'
import hello from '../tests/accounts/login/wallets.e2e'
import priceChange from '../tests/notifications/push/priceChange.e2e'
import largePhone from '../tests/platform/devices/largePhone.e2e'
import type { EdgeE2eContext } from './context'
import { type ControlClient, ControlError } from './control'
import { type EdgeDevice, type StepResult, WAIT_STEP_MS } from './device'
import type { DeviceRole } from './e2eSpec'
import {
  ControlError as HarnessControlError,
  deviceSpecProblem,
  type Handoff,
  handoffProblem,
  isProgrammingError,
  type Live,
  pickSurface,
  runScenario
} from './harness'
import { BlockedError, exitCodeFor, HarnessError } from './result'

const LOGIN_HOST = 'login.p01.example.com'
const WALLET_SCREEN = ['My Bitcoin', 'My Ethereum', 'Assets']

let dir: string
let device: FakeDevice
let accessLog: string
let control: ControlClient

function handoff(over: Partial<Handoff> = {}): Handoff {
  const base = makeHandoff(dir)
  return makeHandoff(dir, {
    stack: {
      ...base.stack,
      commits: { login: 'aaa', sync: 'bbb', info: 'ccc' }
    },
    composition: { 'edge-react-gui': 'ddd' },
    build: {
      masonRunId: 'run-1',
      buildId: 'build-1',
      branch: 'paul/e2eHarness'
    },
    ...over
  })
}

let attaches: DeviceAttachOptions[]
const live = (): Live => makeLive(device, attaches)

beforeEach(() => {
  jest.useRealTimers()
  dir = mkdtempSync(join(tmpdir(), 'harness-test-'))
  mkdirSync(join(dir, 'hello'))
  writeFileSync(
    join(dir, 'hello', 'accounts.json'),
    JSON.stringify({
      world: 'hello',
      accounts: [
        {
          role: 'user',
          username: 'fixture-user',
          password: 'fixture-pass',
          pin: '1111',
          ipValidation: 'bypass',
          loginId: 'eA==',
          loginIds: ['eA=='],
          repos: [],
          wallets: []
        }
      ]
    })
  )
  accessLog = '{"request":{"host":"stack-up.example.com"}}\n'
  // The app logs in only once it launches, after the harness took its offset:
  attaches = []
  device = makeFakeDevice({
    screen: [
      'Welcome to\nFinancial Freedom',
      'Already have an account? Sign in',
      'Username',
      'usernameFormField.textInput',
      'Password',
      'passwordFormField.textInput'
    ],
    foreground: 'test.edge.ios',
    labelsDoNotFocus: true
  })
  const launch = device.launchApp
  device.launchApp = async params => {
    const out = await launch(params)
    accessLog += `{"request":{"host":"${LOGIN_HOST}"}}\n`
    return out
  }
  const press = device.pressKey
  device.pressKey = async params => {
    const out = await press(params)
    device.screen.splice(0, device.screen.length, ...WALLET_SCREEN)
    return out
  }
  control = makeFakeControl({ serverLog: fakeServerLog(() => accessLog) })
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function readResult(): any {
  return JSON.parse(readFileSync(join(dir, 'run', 'result.json'), 'utf8'))
}

describe('the hello spec', () => {
  it('passes against a recording device, and records what it ran on', async () => {
    let clock = 1000
    const result = await runScenario(hello, 'hello', handoff(), live(), {
      control,
      now: () => (clock += 500)
    })
    expect(result.status).toBe('passed')
    expect(exitCodeFor(result.status)).toBe(0)
    expect(device.steps()).toEqual([
      'killApp test.edge.ios',
      'launchApp test.edge.ios',
      'assertVisible Welcome to\nFinancial Freedom',
      'tapOn Already have an account? Sign in',
      'tapOn usernameFormField.textInput',
      'inputText fixture-user',
      'tapOn passwordFormField.textInput',
      'inputText fixture-pass',
      'pressKey Enter',
      'tapOn Cancel',
      'tapOn Dismiss',
      'tapOn Not Now',
      'tapOn Assets',
      'waitForAnimationToEnd',
      'hierarchy',
      'foregroundApp',
      'assertVisible My Bitcoin',
      'assertVisible My Ethereum',
      'screenshot'
    ])
    expect(device.steps().some(step => step.startsWith('clearState'))).toBe(
      false
    )
    // Each field had focus when its text came:
    expect(device.inputs).toEqual([
      { field: 'usernameFormField.textInput', text: 'fixture-user' },
      { field: 'passwordFormField.textInput', text: 'fixture-pass' }
    ])

    const saved = readResult()
    expect(saved).toMatchObject({
      spec: 'accounts/login/wallets',
      scenario: 'hello',
      surface: 'ios-app',
      status: 'passed',
      durationMs: 500,
      devices: { phone: { id: 'device-1', deviceClass: 'ios-phone' } },
      composition: { 'edge-react-gui': 'ddd' },
      build: {
        masonRunId: 'run-1',
        buildId: 'build-1',
        branch: 'paul/e2eHarness'
      },
      stack: {
        name: 'p01',
        commits: { login: 'aaa', sync: 'bbb', info: 'ccc' }
      },
      checkpoints: [
        {
          id: 'wallets-listed',
          role: 'phone',
          status: 'passed',
          layers: { invariants: 'passed', expect: 'passed' },
          problems: [],
          screenshot: 'wallets-listed-phone.png'
        }
      ]
    })
    expect(existsSync(join(dir, 'run', 'wallets-listed-phone.png'))).toBe(true)
    expect(saved.media).toEqual([])
    expect(attaches).toEqual([
      {
        device: 'device-1',
        platform: 'ios',
        appId: 'test.edge.ios',
        noAppInstall: true,
        appFile: '/builds/edge.ipa',
        typingFrequency: 10
      }
    ])
  })

  it('runs on Android with the Android app', async () => {
    device.foreground = 'test.edge.android'
    const result = await runScenario(
      hello,
      'hello',
      handoff({
        devices: {
          phone: {
            id: 'device-2',
            deviceClass: 'android-phone',
            lease: 'lease-2',
            model: 'Pixel6Pro',
            os: 'android',
            osMajor: 16,
            attach: { appFile: '/builds/edge.apk' }
          }
        }
      }),
      live(),
      { control }
    )
    expect(result.status).toBe('passed')
    expect(result.surface).toBe('android-app')
    expect(device.steps()[0]).toBe('killApp test.edge.android')
    expect(attaches).toEqual([
      {
        device: 'device-2',
        platform: 'android',
        appId: 'test.edge.android',
        noAppInstall: true,
        appFile: '/builds/edge.apk'
      }
    ])
  })

  it('fails when a wallet is missing, with the checkpoint recorded', async () => {
    WALLET_SCREEN.splice(1, 1)
    try {
      const result = await runScenario(hello, 'hello', handoff(), live(), {
        control
      })
      expect(result.status).toBe('failed')
      expect(exitCodeFor(result.status)).toBe(1)
      expect(result.reason).toBe(
        'Checkpoint wallets-listed: not visible: {"text":"My Ethereum"}'
      )
      expect(readResult().checkpoints[0].status).toBe('failed')
    } finally {
      WALLET_SCREEN.splice(1, 0, 'My Ethereum')
    }
  })

  it('fails when the app never called the stack', async () => {
    device.launchApp = async params => {
      device.log.push({ command: 'launchApp', params })
      return stepResult('launchApp')
    }
    const result = await runScenario(hello, 'hello', handoff(), live(), {
      control
    })
    expect(result.status).toBe('failed')
    expect(result.reason).toContain(
      `the app sent no request to the stack (${LOGIN_HOST}, info.p01.example.com, sync.p01.example.com) since launch`
    )
  })

  it('fails when a step finds the app wrong', async () => {
    device.screen.splice(0, device.screen.length)
    const lines: string[] = []
    const result = await runScenario(hello, 'hello', handoff(), live(), {
      control,
      log: line => {
        lines.push(line)
      }
    })
    expect(result.status).toBe('failed')
    expect(result.reason).toBe(
      'Welcome to\nFinancial Freedom is not visible (COMMAND_FAILED)'
    )
    expect(lines).toEqual([
      'accounts/login/wallets#hello on ios-app',
      'failed: Welcome to\nFinancial Freedom is not visible (COMMAND_FAILED)'
    ])
  })
})

describe('runScenario attaches through the handed client', () => {
  it('attaches each role with its platform, its app id and its handoff, and calls nothing else', async () => {
    await runScenario(hello, 'hello', handoff(), live(), { control })
    expect(attaches).toEqual([
      {
        device: 'device-1',
        platform: 'ios',
        appId: 'test.edge.ios',
        noAppInstall: true,
        appFile: '/builds/edge.ipa',
        typingFrequency: 10
      }
    ])
  })
})

describe('runScenario checks the handoff first', () => {
  it('blocks a device of the wrong class for the chosen surface', async () => {
    const result = await runScenario(
      hello,
      'hello',
      handoff({ surface: 'android-app' }),
      live(),
      { control }
    )
    expect(result).toMatchObject({
      status: 'blocked',
      reason: 'Role phone needs class android-phone, not ios-phone'
    })
    expect(attaches).toEqual([])
  })

  it('blocks a missing secret the spec declares', async () => {
    const result = await runScenario(
      { ...hello, secrets: ['partner'] },
      'hello',
      handoff(),
      live(),
      { control }
    )
    expect(result).toMatchObject({
      status: 'blocked',
      reason: 'No secret partner'
    })
  })

  it('blocks a missing role, app or world, naming it', async () => {
    const noPhone = await runScenario(
      hello,
      'hello',
      handoff({ devices: {} }),
      live(),
      { control }
    )
    expect(noPhone.status).toBe('blocked')
    expect(exitCodeFor(noPhone.status)).toBe(2)
    expect(noPhone.reason).toBe('No device for role phone')

    const noApp = await runScenario(
      hello,
      'hello',
      handoff({ apps: {} }),
      live(),
      { control }
    )
    expect(noApp).toMatchObject({
      status: 'blocked',
      reason: 'No app id for edge-ios'
    })

    const noWorld = await runScenario(
      hello,
      'hello',
      handoff({ fixtures: {} }),
      live(),
      { control }
    )
    expect(noWorld).toMatchObject({
      status: 'blocked',
      reason: 'Fixture hello was not restored'
    })

    const unbuilt = await runScenario(
      hello,
      'hello',
      handoff({ fixtures: { hello: join(dir, 'nowhere') } }),
      live(),
      { control }
    )
    expect(unbuilt.status).toBe('blocked')
    expect(readResult().status).toBe('blocked')
  })

  it('is a harness error naming the world for an accounts.json it cannot read', async () => {
    const path = join(dir, 'hello', 'accounts.json')
    writeFileSync(path, '{')
    const malformed = await runScenario(hello, 'hello', handoff(), live(), {
      control
    })
    expect(malformed.status).toBe('harness-error')
    expect(malformed.reason).toMatch(
      new RegExp(`^World hello: ${path} is not JSON: SyntaxError`)
    )

    writeFileSync(path, '{"world":"hello"}')
    const shapeless = await runScenario(hello, 'hello', handoff(), live(), {
      control
    })
    expect(shapeless).toMatchObject({
      status: 'harness-error',
      reason: `World hello: ${path} has no accounts list`
    })
  })

  it('is a harness error on an unknown scenario or a failed attach', async () => {
    const unknown = await runScenario(hello, 'nope', handoff(), live(), {
      control
    })
    expect(unknown.reason).toBe('accounts/login/wallets has no scenario nope')
    expect(unknown.status).toBe('harness-error')

    const detached = await runScenario(
      hello,
      'hello',
      handoff(),
      {
        mason: {
          attach: async () => {
            throw new Error('lease gone')
          }
        },
        edgeDevice: () => device
      },
      { control }
    )
    expect(detached).toMatchObject({
      status: 'harness-error',
      reason: 'Attaching phone: Error: lease gone'
    })
    expect(readResult().status).toBe('harness-error')
  })

  it("is a harness error naming the role when its device's OS is missing or wrong", async () => {
    const phone = makeHandoff(dir).devices.phone
    const cases: Array<[Record<string, unknown>, string]> = [
      [
        { model: undefined },
        "Role phone: the handoff's device has no model of letters and digits"
      ],
      [
        { model: 'iPhone 15' },
        "Role phone: the handoff's device has no model of letters and digits"
      ],
      [{ os: undefined }, "Role phone: the handoff's device has no os"],
      [
        { osMajor: undefined },
        "Role phone: the handoff's device has no osMajor"
      ],
      [{ osMajor: 26.4 }, 'Role phone: osMajor 26.4 is not a positive integer'],
      [{ osMajor: '26' }, 'Role phone: osMajor "26" is not a positive integer'],
      [{ osMajor: 0 }, 'Role phone: osMajor 0 is not a positive integer'],
      [
        { os: 'android' },
        'Role phone: os "android" does not fit class ios-phone'
      ]
    ]
    for (const [over, reason] of cases) {
      const device = { ...phone, ...over } as unknown as typeof phone
      const result = await runScenario(
        hello,
        'hello',
        handoff({ devices: { phone: device } }),
        live(),
        { control }
      )
      expect([result.status, result.reason]).toEqual(['harness-error', reason])
      expect(readResult()).toMatchObject({ status: 'harness-error', reason })
    }
    // The runner's fault is found before any device is attached:
    expect(attaches).toEqual([])
  })

  it('passes blocked and harness errors from a scenario through', async () => {
    const spec = {
      ...hello,
      scenarios: {
        blocked: async () => {
          throw new BlockedError('needs a camera')
        },
        broken: async () => {
          throw new HarnessError('control server down')
        }
      }
    }
    expect(
      (await runScenario(spec, 'blocked', handoff(), live(), { control }))
        .status
    ).toBe('blocked')
    expect(
      (await runScenario(spec, 'broken', handoff(), live(), { control })).status
    ).toBe('harness-error')
  })

  it('takes the accounts of a secret world from the runner, and of any other from its file', async () => {
    const seen: string[] = []
    const spec = {
      ...hello,
      fixtures: ['secret-x', 'hello'],
      scenarios: {
        both: async (ctx: EdgeE2eContext) => {
          seen.push(ctx.account('keeper').username)
          seen.push(ctx.account('user').username)
          seen.push(ctx.account('keeper').password)
          expect(() => ctx.account('nobody')).toThrow(/role nobody/)
        }
      }
    }
    const { accounts } = JSON.parse(
      readFileSync(join(dir, 'hello', 'accounts.json'), 'utf8')
    )
    const keeper = {
      ...accounts[0],
      role: 'keeper',
      username: 'from memory',
      password: 'a "quoted" one'
    }
    // No such directory, so a read of it would block the run:
    const given = handoff({
      fixtures: { 'secret-x': join(dir, 'none'), hello: join(dir, 'hello') }
    })
    const withWorlds = { ...live(), worlds: { 'secret-x': [keeper] } }
    const result = await runScenario(spec, 'both', given, withWorlds, {
      control
    })
    expect(result.reason).toBeUndefined()
    expect(seen).toEqual(['from memory', 'fixture-user', 'a "quoted" one'])
    // Each role it got, once, and no credential:
    expect(readResult().accountRoles).toEqual(['keeper', 'user'])
  })

  it('hides what it is told to before it writes result.json', async () => {
    const spec = {
      ...hello,
      scenarios: {
        leaks: async (ctx: EdgeE2eContext) => {
          throw new Error(`typed ${ctx.account('user').password}`)
        }
      }
    }
    const hide = jest.fn((value: unknown) => {
      expect(existsSync(join(dir, 'run', 'result.json'))).toBe(false)
      return { hidden: (value as { reason: string }).reason.length }
    })
    await runScenario(
      spec,
      'leaks',
      handoff(),
      { ...live(), hide },
      { control }
    )
    expect(hide).toHaveBeenCalledTimes(1)
    expect(readResult()).toEqual({ hidden: 'typed fixture-pass'.length })
  })

  it("runs ctx.cli through the runner's CLI when the spec declares cli", async () => {
    const calls: string[][] = []
    const answers: unknown[] = []
    const spec = {
      ...hello,
      cli: true,
      scenarios: {
        cli: async (ctx: EdgeE2eContext) => {
          answers.push(
            (await ctx.cli(['account-info'], { env: { EDGE_CLI_PIN: '1' } }))
              .json
          )
        }
      }
    }
    const withCli: Live = {
      ...live(),
      cli: {
        run: async args => {
          calls.push(args)
          return { code: 0, stdout: '{"loggedIn":true}', stderr: '' }
        }
      }
    }
    const result = await runScenario(spec, 'cli', handoff(), withCli, {
      control
    })
    expect(result.status).toBe('passed')
    expect(calls).toEqual([['account-info']])
    expect(answers).toEqual([{ loggedIn: true }])
  })

  /** The CLI engine's request, as Caddy logs it: node-fetch's user agent. */
  const engineRequest = (host: string): string =>
    `{"request":{"host":"${host}","headers":{"User-Agent":["node-fetch/1.0 (+https://github.com/bitinn/node-fetch)"]}}}\n`
  /** A spec whose scenario runs `before`, then hello's. */
  const helloAfter = (
    before: (ctx: EdgeE2eContext) => Promise<void>
  ): typeof hello & { cli: boolean } => ({
    ...hello,
    cli: true,
    scenarios: {
      hello: async (ctx: EdgeE2eContext) => {
        await before(ctx)
        await hello.scenarios.hello(ctx)
      }
    }
  })

  it("does not let the CLI engine's requests stand in for the app's", async () => {
    // The app never calls the stack. The CLI signs in before launch, and its
    // engine keeps syncing that account after the call answers:
    device.launchApp = async params => {
      device.log.push({ command: 'launchApp', params })
      accessLog += engineRequest('sync.p01.example.com')
      return stepResult('launchApp')
    }
    const withCli: Live = {
      ...live(),
      cli: {
        run: async () => {
          accessLog += engineRequest(LOGIN_HOST)
          return { code: 0, stdout: '{}', stderr: '' }
        }
      }
    }
    const spec = helloAfter(async ctx => {
      await ctx.cli(['login-with-password', '--username=u'])
    })
    const result = await runScenario(spec, 'hello', handoff(), withCli, {
      control
    })
    expect(result.status).toBe('failed')
    expect(result.reason).toContain('the app sent no request to the stack')
  })

  it("counts the app's requests from before a CLI call made after launch", async () => {
    const calls: string[][] = []
    const withCli: Live = {
      ...live(),
      cli: {
        run: async args => {
          calls.push(args)
          accessLog += engineRequest(LOGIN_HOST)
          return { code: 0, stdout: '{}', stderr: '' }
        }
      }
    }
    // The app reaches the stack at launch; the CLI call comes after it, at
    // the sign-in's key press, and the app sends nothing more before the
    // first checkpoint:
    let scenarioCtx: EdgeE2eContext | undefined
    const press = device.pressKey
    device.pressKey = async params => {
      const out = await press(params)
      await scenarioCtx?.cli(['account-info'])
      return out
    }
    const spec = helloAfter(async ctx => {
      scenarioCtx = ctx
    })
    const result = await runScenario(spec, 'hello', handoff(), withCli, {
      control
    })
    expect(result.status).toBe('passed')
    // The call ran, after the app's own request at launch:
    expect(calls).toEqual([['account-info']])
    const appAt = accessLog.indexOf(`{"request":{"host":"${LOGIN_HOST}"}}`)
    const cliAt = accessLog.indexOf(engineRequest(LOGIN_HOST))
    expect(appAt).toBeGreaterThan(-1)
    expect(cliAt).toBeGreaterThan(appAt)
  })

  it('passes a scenario that seeds with the CLI before the app reaches the stack', async () => {
    const withCli: Live = {
      ...live(),
      cli: {
        run: async () => {
          accessLog += engineRequest(LOGIN_HOST)
          return { code: 0, stdout: '{}', stderr: '' }
        }
      }
    }
    const spec = helloAfter(async ctx => {
      await ctx.cli(['login-with-password', '--username=u'])
    })
    const result = await runScenario(spec, 'hello', handoff(), withCli, {
      control
    })
    expect(result.status).toBe('passed')
  })

  it('blocks a spec that declares cli when the runner gives none', async () => {
    const result = await runScenario(
      { ...hello, cli: true },
      'hello',
      handoff(),
      live(),
      { control }
    )
    expect(result).toMatchObject({
      status: 'blocked',
      reason: 'The spec declares cli: true, and the runner gave no CLI'
    })
  })

  it('is a harness error to call ctx.cli without declaring cli', async () => {
    const spec = {
      ...hello,
      scenarios: {
        cli: async (ctx: EdgeE2eContext) => {
          await ctx.cli(['account-info'])
        }
      }
    }
    const withCli: Live = {
      ...live(),
      cli: {
        run: async () => ({ code: 0, stdout: '', stderr: '' })
      }
    }
    const result = await runScenario(spec, 'cli', handoff(), withCli, {
      control
    })
    expect(result).toMatchObject({
      status: 'harness-error',
      reason: expect.stringContaining("ctx.cli needs the spec's cli: true")
    })
  })

  describe("the runner's account functions", () => {
    const credentials = { username: 'u', password: 'p', pin: '1' }
    const cli = {
      run: async () => ({ code: 0, stdout: '', stderr: '' })
    }
    /** Runs one scenario with the functions, unless `over` takes them out. */
    const runWith = async (
      scenario: (ctx: EdgeE2eContext) => Promise<void>,
      over: Partial<Live> = {},
      declared = true,
      showsKeys = false
    ): Promise<Awaited<ReturnType<typeof runScenario>>> =>
      await runScenario(
        {
          ...hello,
          ...(declared ? { cli: true } : {}),
          showsKeys,
          scenarios: { fresh: scenario }
        },
        'fresh',
        handoff(),
        {
          ...live(),
          cli,
          accounts: {
            freshAccount: async options => {
              if (options?.shared === true) {
                throw new HarnessError('Fresh account: logout exited 5')
              }
              return { ...credentials, loginId: 'eA==', sessionId: 'sess_1' }
            },
            newCredentials: () => credentials
          },
          ...over
        },
        { control }
      )

    it('reach a scenario', async () => {
      const seen: unknown[] = []
      const result = await runWith(async ctx => {
        seen.push(await ctx.freshAccount(), ctx.newCredentials())
      })
      expect(result.status).toBe('passed')
      expect(seen).toEqual([
        { ...credentials, loginId: 'eA==', sessionId: 'sess_1' },
        credentials
      ])
    })

    it('need cli: true for an account, and not for credentials', async () => {
      const result = await runWith(
        async ctx => {
          ctx.newCredentials()
          await ctx.freshAccount()
        },
        {},
        false
      )
      expect(result).toMatchObject({
        status: 'harness-error',
        reason: expect.stringContaining(
          "ctx.freshAccount needs the spec's cli: true"
        )
      })
    })

    it('are a harness error when they reject, or the runner gave none', async () => {
      const rejected = await runWith(async ctx => {
        await ctx.freshAccount({ shared: true })
      })
      expect(rejected).toMatchObject({
        status: 'harness-error',
        reason: expect.stringContaining('Fresh account: logout exited 5')
      })
      const none = await runWith(
        async ctx => {
          ctx.newCredentials()
        },
        { accounts: undefined }
      )
      expect(none).toMatchObject({
        status: 'harness-error',
        reason: expect.stringContaining('The runner gave no account functions')
      })
    })

    const importsSeed = async (ctx: EdgeE2eContext): Promise<void> => {
      await ctx.oneRunSeed('wallet:bitcoin')
    }

    it('answer a one-run seed for the wallet type asked for', async () => {
      const oneRunSeed = jest.fn(async () => 'a made seed')
      let seed: string | undefined
      const result = await runWith(
        async ctx => {
          seed = await ctx.oneRunSeed('wallet:bitcoin')
        },
        { oneRunSeed },
        true,
        true
      )
      expect(result.status).toBe('passed')
      expect(seed).toBe('a made seed')
      expect(oneRunSeed.mock.calls).toEqual([['wallet:bitcoin']])
    })

    it('need cli: true for a one-run seed', async () => {
      const oneRunSeed = jest.fn(async () => 'a made seed')
      const result = await runWith(importsSeed, { oneRunSeed }, false)
      expect(result).toMatchObject({
        status: 'harness-error',
        reason: expect.stringContaining(
          "ctx.oneRunSeed needs the spec's cli: true"
        )
      })
      expect(oneRunSeed).not.toHaveBeenCalled()
    })

    it('need showsKeys: true for a one-run seed', async () => {
      const oneRunSeed = jest.fn(async () => 'a made seed')
      expect(await runWith(importsSeed, { oneRunSeed })).toMatchObject({
        status: 'harness-error',
        reason: expect.stringContaining(
          "ctx.oneRunSeed needs the spec's showsKeys: true"
        )
      })
      expect(oneRunSeed).not.toHaveBeenCalled()
    })

    it('are a harness error when the runner gave no one-run seeds', async () => {
      expect(await runWith(importsSeed, {}, true, true)).toMatchObject({
        status: 'harness-error',
        reason: expect.stringContaining('The runner gave no one-run seeds')
      })
    })

    describe('ctx.oneRunPrivateKey', () => {
      const made = { key: 'k', importsInto: [], isAddress: () => true }
      const asks = async (ctx: EdgeE2eContext): Promise<void> => {
        expect(await ctx.oneRunPrivateKey('wallet:solana')).toBe(made)
      }

      it('answers a key for the wallet type asked for', async () => {
        const oneRunPrivateKey = jest.fn(async () => made)
        const result = await runWith(asks, { oneRunPrivateKey }, true, true)
        expect(result.reason).toBeUndefined()
        expect(oneRunPrivateKey.mock.calls).toEqual([['wallet:solana']])
      })

      it('needs cli: true, showsKeys: true, and a runner that makes them', async () => {
        const oneRunPrivateKey = jest.fn(async () => made)
        expect(await runWith(asks, { oneRunPrivateKey }, false)).toMatchObject({
          status: 'harness-error',
          reason: expect.stringContaining(
            "ctx.oneRunPrivateKey needs the spec's cli: true"
          )
        })
        expect(await runWith(asks, { oneRunPrivateKey })).toMatchObject({
          status: 'harness-error',
          reason: "ctx.oneRunPrivateKey needs the spec's showsKeys: true"
        })
        expect(oneRunPrivateKey).not.toHaveBeenCalled()
        expect(await runWith(asks, {}, true, true)).toMatchObject({
          status: 'harness-error',
          reason: expect.stringContaining(
            'The runner gave no one-run private keys'
          )
        })
      })
    })

    describe('ctx.build and ctx.installOver', () => {
      const old = { name: 'app', commit: 'a'.repeat(40), id: '1' }
      const newer = { name: 'upgrade', commit: 'b'.repeat(40), id: '2' }
      const runBuilds = async (
        scenario: (ctx: EdgeE2eContext) => Promise<void>,
        builds?: Live['builds'],
        extra: Partial<Live> = {}
      ): Promise<Awaited<ReturnType<typeof runScenario>>> =>
        await runScenario(
          {
            ...hello,
            builds: { app: 'run', upgrade: 'run' },
            scenarios: { upgrades: scenario }
          },
          'upgrades',
          handoff(),
          { ...live(), ...extra, builds },
          { control }
        )
      const makeBuilds = (): NonNullable<Live['builds']> => {
        let now = old
        return {
          current: () => now,
          over: async () => {
            now = newer
            return { build: now, attach: { appFile: '/builds/2.ipa' } }
          }
        }
      }

      it('attaches again with the new file, and the device it held drives that session', async () => {
        const second = makeFakeDevice({ screen: ['after'] })
        // The fake makes its commands as they are read; a real one lists them:
        const { assertVisible } = second
        second.assertVisible = assertVisible
        const sessions = [device, second]
        const result = await runBuilds(
          async ctx => {
            const held = ctx.device()
            expect(ctx.build()).toEqual(old)
            expect(await ctx.installOver('upgrade')).toEqual(newer)
            expect(ctx.build()).toEqual(newer)
            expect(ctx.device()).toBe(held)
            await held.assertVisible({ text: 'after' })
          },
          makeBuilds(),
          { edgeDevice: () => ({ ...sessions.shift()! }) }
        )
        expect(result.reason).toBeUndefined()
        expect(result.status).toBe('passed')
        expect(attaches).toHaveLength(2)
        expect(attaches[1]).toMatchObject({
          device: attaches[0].device,
          appFile: '/builds/2.ipa',
          noAppInstall: true
        })
        expect(second.log.map(({ command }) => command)).toEqual([
          'assertVisible'
        ])
      })

      it("installs on the phone of the role it names, and leaves the other's session", async () => {
        const role = (name: string): DeviceRole => ({
          role: name,
          needs: { class: 'ios-phone' },
          simulator: 'never'
        })
        const base = handoff()
        const phone = Object.values(base.devices)[0]
        const now: Record<string, typeof old> = { a: old, b: old }
        const asked: string[][] = []
        const sessions = ['a', 'b', 'b again'].map(text => {
          const session = makeFakeDevice({ screen: [text] })
          // As above:
          const { assertVisible } = session
          session.assertVisible = assertVisible
          return session
        })
        const left = [...sessions]
        const result = await runScenario(
          {
            ...hello,
            surfaces: { 'ios-app': { devices: [role('a'), role('b')] } },
            builds: { app: 'run', upgrade: 'run' },
            scenarios: {
              upgrades: async ctx => {
                const a = ctx.device('a')
                const b = ctx.device('b')
                expect(await ctx.installOver('upgrade', 'b')).toEqual(newer)
                expect(ctx.build('a')).toEqual(old)
                expect(ctx.build('b')).toEqual(newer)
                await a.assertVisible({ text: 'a' })
                await b.assertVisible({ text: 'b again' })
              }
            }
          },
          'upgrades',
          handoff({
            devices: {
              a: { ...phone, id: 'device-a' },
              b: { ...phone, id: 'device-b' }
            }
          }),
          {
            ...live(),
            edgeDevice: () => ({ ...left.shift()! }),
            builds: {
              current: name => now[name],
              over: async (name, build) => {
                asked.push([name, build])
                now[name] = newer
                return { build: newer, attach: { appFile: '/builds/2.ipa' } }
              }
            }
          },
          { control }
        )
        expect(result.reason).toBeUndefined()
        expect(result.status).toBe('passed')
        expect(asked).toEqual([['b', 'upgrade']])
        expect(attaches.map(({ device }) => device)).toEqual([
          'device-a',
          'device-b',
          'device-b'
        ])
        expect(sessions.map(({ log }) => log.length)).toEqual([1, 0, 1])
      })

      it('ends only once its installs have, and needs each awaited', async () => {
        const log: string[] = []
        const slow = (): Live['builds'] => ({
          ...makeBuilds(),
          over: async () => {
            await new Promise(resolve => setTimeout(resolve, 50))
            log.push('installed')
            return { build: newer, attach: { appFile: '/builds/2.ipa' } }
          }
        })
        const left = await runBuilds(async ctx => {
          ctx.installOver('upgrade').catch(() => {})
        }, slow())
        expect(log).toEqual(['installed'])
        expect(attaches).toHaveLength(2)
        expect(left).toMatchObject({
          status: 'harness-error',
          reason: 'the scenario ended before its ctx.installOver did: await it'
        })
        // A step that fails beside it stays the reason:
        const beside = await runBuilds(async ctx => {
          await Promise.all([
            ctx.installOver('upgrade'),
            Promise.reject(new Error('a step failed'))
          ])
        }, slow())
        expect(log).toEqual(['installed', 'installed'])
        expect(attaches).toHaveLength(4)
        expect(beside.reason).toBe('a step failed')
      })

      it('blocks on a build that does not fit, and passes any other fault on', async () => {
        const upgrade = async (ctx: EdgeE2eContext): Promise<void> => {
          await ctx.installOver('upgrade')
        }
        const failing = (name: string): Live['builds'] => ({
          ...makeBuilds(),
          over: async () => {
            throw Object.assign(new Error('it does not fit'), { name })
          }
        })
        for (const [name, status] of [
          ['Blocked', 'blocked'],
          ['HarnessFault', 'harness-error']
        ]) {
          expect(await runBuilds(upgrade, failing(name))).toMatchObject({
            status,
            reason: 'it does not fit'
          })
        }
      })

      it("needs a name of the spec's builds, and the runner's builds", async () => {
        expect(
          await runBuilds(async ctx => {
            await ctx.installOver('older')
          }, makeBuilds())
        ).toMatchObject({
          status: 'harness-error',
          reason: "The spec's builds has no older"
        })
        expect(
          await runBuilds(async ctx => {
            ctx.build()
          })
        ).toMatchObject({
          status: 'harness-error',
          reason: 'The runner gave no builds'
        })
      })
    })

    describe('ctx.photoLibrary', () => {
      const add = jest.fn(
        async (_role: string, _device: unknown, texts: object) =>
          Object.fromEntries(
            Object.keys(texts).map(name => [name, { name, mark: `^${name}$` }])
          )
      )
      const addsTwice = async (ctx: EdgeE2eContext): Promise<void> => {
        expect(await ctx.photoLibrary.add('login', 'text')).toEqual({
          name: 'login',
          mark: '^login$'
        })
        const both = await ctx.photoLibrary.addAll({ a: 'x', b: null })
        expect(Object.keys(both)).toEqual(['a', 'b'])
      }
      const runPhotos = async (
        photos: boolean,
        photoLibrary?: Live['photoLibrary']
      ): Promise<Awaited<ReturnType<typeof runScenario>>> =>
        await runScenario(
          { ...hello, photos, scenarios: { adds: addsTwice } },
          'adds',
          handoff(),
          { ...live(), photoLibrary },
          { control }
        )

      it("passes the images on with the role's device", async () => {
        const result = await runPhotos(true, { add })
        expect(result.reason).toBeUndefined()
        const [role] = hello.surfaces['ios-app']!.devices
        expect(add.mock.calls.map(([name, , texts]) => [name, texts])).toEqual([
          [role.role, { login: 'text' }],
          [role.role, { a: 'x', b: null }]
        ])
        expect(add.mock.calls[0][1]).toHaveProperty('hierarchy')
      })

      /** Runs one with `front` in front, and answers what was sent then. */
      const runOutside = async (
        front: string | undefined,
        step: (ctx: EdgeE2eContext) => Promise<unknown>,
        sleep: () => Promise<void> = async () => {}
      ): Promise<{ reason?: string; status: string; sent: string[] }> => {
        device.foreground = front
        const result = await runScenario(
          {
            ...hello,
            photos: true,
            scenarios: {
              reads: async ctx => {
                await step(ctx)
              }
            }
          },
          'reads',
          handoff(),
          { ...live(), photoLibrary: { add } },
          { control, sleep }
        )
        return {
          status: result.status,
          reason: result.reason,
          sent: device.log
            .map(({ command }) => command)
            .filter(command => command !== 'foregroundApp')
        }
      }

      it('reads, pictures and records no screen but the app’s', async () => {
        // The fake makes its commands as they are read; a real one lists them:
        const { startRecording } = device
        device.startRecording = startRecording
        const steps: Array<[string, (d: EdgeDevice) => Promise<unknown>]> = [
          ['hierarchy', async d => await d.hierarchy()],
          ['screenshot', async d => await d.screenshot()],
          ['startRecording', async d => await d.startRecording({ path: 'x' })],
          [
            'takeScreenshot',
            async d => await d.command('takeScreenshot', { path: 'x' })
          ],
          ['stream', async d => await d.media.stream({ seconds: 1 })],
          // Each of these takes a picture for Mason or a model to judge:
          ...[
            'assertNoDefectsWithAI',
            'assertScreenshot',
            'assertWithAI',
            'extractTextWithAI'
          ].map((name): [string, (d: EdgeDevice) => Promise<unknown>] => [
            name,
            async d => await d.command(name as 'assertWithAI', {} as any)
          ])
        ]
        for (const front of ['the home screen', undefined])
          for (const [what, step] of steps) {
            device.log.length = 0
            expect(
              await runOutside(front, async ctx => await step(ctx.device()))
            ).toEqual({
              status: 'failed',
              reason: `No app in front within 15 s: ${what} is not sent to a shared phone's other screens`,
              sent: []
            })
          }
        // A checkpoint is one such read:
        device.log.length = 0
        const checked = await runOutside('the home screen', async ctx => {
          await ctx.checkpoint('outside')
        })
        expect(checked).toMatchObject({ status: 'failed', sent: [] })
        // Any other command goes on, and so do they in the app:
        const { sent } = await runOutside('the home screen', async ctx => {
          await ctx.device().command('pressKey', { key: 'Home' })
        })
        expect(sent).toHaveLength(1)
        device.log.length = 0
        const app = handoff().apps['edge-ios']
        const inside = await runOutside(app, async ctx => {
          await ctx.device().hierarchy()
          await ctx.device().command('takeScreenshot', { path: 'x' })
        })
        expect(inside.status).toBe('passed')
        expect(inside.sent).toHaveLength(2)
      })

      describe('a long wait', () => {
        /** Runs a step, with a wait that fails its first `failures` times. */
        const waits = async (
          step: (d: EdgeDevice) => Promise<unknown>,
          failures: number,
          fail: () => Error = () => commandFailure('not yet')
        ): Promise<{ reason?: string; status: string; sent: unknown[] }> => {
          const sent: unknown[] = []
          const answer = async (
            params: any,
            ...rest: unknown[]
          ): Promise<StepResult> => {
            sent.push(rest.length === 0 ? params : [params, ...rest])
            if (sent.length <= failures) throw fail()
            return stepResult('assertVisible')
          }
          device.assertVisible = answer
          device.assertNotVisible = answer
          device.command = async (
            _name: string,
            params: any,
            ...rest: unknown[]
          ) => await answer(params, ...rest)
          device.scrollUntilVisible = answer
          device.extendedWaitUntil = answer
          const { status, reason } = await runOutside(
            handoff().apps['edge-ios'],
            async ctx => await step(ctx.device())
          )
          return { status, reason, sent }
        }
        const part = (timeout: number): object => ({ text: 'x', timeout })

        it('goes in steps of at most 15 s, until one passes', async () => {
          expect(WAIT_STEP_MS).toBe(15000)
          for (const step of [
            async (d: EdgeDevice) => await d.assertVisible(part(40000)),
            async (d: EdgeDevice) => await d.assertNotVisible(part(40000)),
            async (d: EdgeDevice) =>
              await d.command('assertVisible', part(40000) as any)
          ]) {
            const all = [part(15000), part(15000), part(10000)]
            expect(await waits(step, 1)).toMatchObject({
              status: 'passed',
              sent: all.slice(0, 2)
            })
            expect(await waits(step, 9)).toMatchObject({
              status: 'failed',
              reason: expect.stringContaining('not yet'),
              sent: all
            })
          }
        })

        it('is one step up to 15 s, and ends at an error that is no failed command', async () => {
          const short = await waits(
            async d => await d.assertVisible(part(15000)),
            9
          )
          expect(short.sent).toEqual([part(15000)])
          const gone = await waits(
            async d => await d.assertVisible(part(40000)),
            9,
            () => new Error('gone')
          )
          expect(gone.sent).toHaveLength(1)
          expect(gone.reason).toContain('gone')
        })

        it('keeps the options that follow the parameters', async () => {
          const opts = { cwd: 'x' }
          for (const step of [
            async (d: any) => await d.assertVisible(part(20000), opts),
            async (d: any) =>
              await d.command('assertVisible', part(20000), opts)
          ]) {
            const { sent } = await waits(step, 1)
            expect(sent).toEqual([
              [part(15000), opts],
              [part(5000), opts]
            ])
          }
        })

        it('gives a scroll or an extended wait that names no limit one of 15 s', async () => {
          for (const step of [
            async (d: any) => await d.scrollUntilVisible({ text: 'x' }),
            async (d: any) =>
              await d.command('scrollUntilVisible', { text: 'x' }),
            async (d: any) => await d.extendedWaitUntil({ text: 'x' })
          ])
            expect(await waits(step, 0)).toMatchObject({
              status: 'passed',
              sent: [part(15000)]
            })
          // Its own shorter one stays, and no other command is given any:
          const own = await waits(async d => {
            await d.scrollUntilVisible(part(9000) as any)
            await d.assertVisible({ text: 'x' })
          }, 0)
          expect(own.sent).toEqual([part(9000), { text: 'x' }])
        })

        it('is refused for a command that does more than look', async () => {
          const result = await waits(
            async d => await d.scrollUntilVisible(part(20000) as any),
            0
          )
          expect(result).toEqual({
            status: 'harness-error',
            reason: expect.stringContaining(
              'scrollUntilVisible waits 20000 ms in a spec with photos: true, where one step waits at most 15000 ms'
            ),
            sent: []
          })
        })
      })

      it('adds no image with the app not in front', async () => {
        add.mockClear()
        const { status, reason } = await runOutside(
          'the home screen',
          async ctx => await ctx.photoLibrary.add('login', 'text')
        )
        expect(status).toBe('failed')
        expect(reason).toBe(
          "No app in front within 15 s: ctx.photoLibrary is not sent to a shared phone's other screens"
        )
        expect(add).not.toHaveBeenCalled()
      })

      it('waits while a system prompt stands before the app', async () => {
        let waits = 0
        const { status, sent } = await runOutside(
          'the system',
          async ctx => await ctx.device().hierarchy(),
          async () => {
            if (++waits === 3) device.foreground = handoff().apps['edge-ios']
          }
        )
        expect(status).toBe('passed')
        expect(sent).toEqual(['hierarchy'])
        expect(waits).toBe(3)
      })

      it("needs the spec's photos: true, and a library of the runner's", async () => {
        add.mockClear()
        expect(await runPhotos(false, { add })).toMatchObject({
          status: 'harness-error',
          reason: "ctx.photoLibrary needs the spec's photos: true"
        })
        expect(add).not.toHaveBeenCalled()
        expect(await runPhotos(true)).toMatchObject({
          status: 'harness-error',
          reason: 'The runner gave no photo library'
        })
      })
    })

    const standing = {
      walletId: 'standing-1',
      name: 'Standing keys',
      transactions: 7
    }
    const takesStanding = async (ctx: EdgeE2eContext): Promise<void> => {
      await ctx.standingKeys('wallet:bitcoin')
    }

    it("answer a standing wallet for the type asked for, as the runner's member gives it", async () => {
      const standingKeys = jest.fn(async () => standing)
      let seen: unknown
      const result = await runWith(
        async ctx => {
          seen = await ctx.standingKeys('wallet:bitcoin')
        },
        { standingKeys }
      )
      expect(result.status).toBe('passed')
      expect(seen).toBe(standing)
      expect(standingKeys.mock.calls).toEqual([['wallet:bitcoin']])
    })

    it('need cli: true for a standing key', async () => {
      const standingKeys = jest.fn(async () => standing)
      const result = await runWith(takesStanding, { standingKeys }, false)
      expect(result).toMatchObject({
        status: 'harness-error',
        reason: expect.stringContaining(
          "ctx.standingKeys needs the spec's cli: true"
        )
      })
      expect(standingKeys).not.toHaveBeenCalled()
    })

    it('are a harness error when the runner gave no standing keys', async () => {
      expect(await runWith(takesStanding)).toMatchObject({
        status: 'harness-error',
        reason: expect.stringContaining('The runner gave no standing keys')
      })
    })

    it('refuse a spend through ctx.cli once a standing key is taken, before the runner runs it', async () => {
      const run = jest.fn(async () => ({ code: 0, stdout: '', stderr: '' }))
      const result = await runWith(
        async ctx => {
          await ctx.cli(['spend', '--wallet-id=w'])
          await ctx.standingKeys('wallet:bitcoin')
          await ctx.cli(['save-tx-metadata', '--wallet-id=w'])
          await ctx.cli(['spend', '--wallet-id=w'])
        },
        { cli: { run }, standingKeys: async () => standing }
      )
      expect(result).toMatchObject({
        status: 'harness-error',
        reason:
          'ctx.cli: spend spends, and nothing is sent from a standing wallet'
      })
      expect(run.mock.calls.map(call => (call as any[])[0][0])).toEqual([
        'spend',
        'save-tx-metadata'
      ])
    })
  })

  it("gives a scenario the run's composition", async () => {
    const seen: Array<Record<string, string>> = []
    const spec = {
      ...hello,
      scenarios: {
        look: async (ctx: EdgeE2eContext) => {
          seen.push(ctx.composition)
        }
      }
    }
    await runScenario(spec, 'look', handoff(), live(), { control })
    expect(seen).toEqual([{ 'edge-react-gui': 'ddd' }])
  })

  it('uses the handoff control server and the clock by default', async () => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('no network'))
    try {
      const result = await runScenario(hello, 'hello', handoff(), live())
      expect(result.status).toBe('harness-error')
      expect(result.reason).toBe('Control GET /server-log: Error: no network')
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://control.p01.example.com/server-log?unit=caddy&since=end',
        expect.anything()
      )
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe('a single-surface run', () => {
  it('needs only the app and roles of the chosen surface', async () => {
    const result = await runScenario(
      hello,
      'hello',
      handoff({ surface: 'ios-app', apps: { 'edge-ios': 'test.edge.ios' } }),
      live(),
      { control }
    )
    expect(result.status).toBe('passed')
    expect(result.surface).toBe('ios-app')
  })

  it('is blocked when the chosen surface lacks its app or device', async () => {
    const noApp = await runScenario(
      hello,
      'hello',
      handoff({
        surface: 'android-app',
        apps: { 'edge-ios': 'test.edge.ios' }
      }),
      live(),
      { control }
    )
    expect(noApp).toMatchObject({
      status: 'blocked',
      reason: 'Role phone needs class android-phone, not ios-phone'
    })
    const noAndroidApp = await runScenario(
      hello,
      'hello',
      handoff({
        surface: 'android-app',
        devices: {
          phone: {
            id: 'device-2',
            deviceClass: 'android-phone',
            lease: 'lease-2',
            model: 'Pixel6Pro',
            os: 'android',
            osMajor: 16,
            attach: {}
          }
        },
        apps: { 'edge-ios': 'test.edge.ios' }
      }),
      live(),
      { control }
    )
    expect(noAndroidApp).toMatchObject({
      status: 'blocked',
      reason: 'No app id for edge-android'
    })
    const noSurface = await runScenario(
      { ...hello, surfaces: { 'ios-app': hello.surfaces['ios-app'] } },
      'hello',
      handoff({ surface: 'android-app' }),
      live(),
      { control }
    )
    expect(noSurface.reason).toBe(
      'accounts/login/wallets has no surface android-app'
    )
  })
})

describe('the larger iPhone', () => {
  const plus = (
    over: Partial<Handoff['devices'][string]> = {}
  ): Handoff['devices'] => ({
    phone: {
      id: 'device-3',
      deviceClass: 'ios-phone-plus',
      lease: 'lease-3',
      model: 'iPhone15Plus',
      os: 'ios',
      osMajor: 26,
      attach: {},
      ...over
    }
  })

  it("runs largePhone's role on a Plus, as iOS with the iOS app", async () => {
    const devices = plus()
    expect(
      handoffProblem(largePhone, 'walletList', handoff({ devices }))
    ).toBeUndefined()
    expect(deviceSpecProblem(largePhone, 'ios-app', devices)).toBeUndefined()
    // The context reads the platform and app from the Plus's class:
    let seen: string[] = []
    const probe = {
      ...largePhone,
      scenarios: {
        async probe(ctx: EdgeE2eContext) {
          await launchCleared(ctx, 'phone')
          seen = [ctx.platform('phone'), ctx.app('phone')]
        }
      }
    }
    const result = await runScenario(
      probe,
      'probe',
      handoff({ devices }),
      live(),
      { control }
    )
    expect([result.status, result.surface]).toEqual(['passed', 'ios-app'])
    expect(seen).toEqual(['ios', 'test.edge.ios'])
    expect(attaches).toEqual([
      {
        device: 'device-3',
        platform: 'ios',
        appId: 'test.edge.ios',
        noAppInstall: true
      }
    ])
  })

  it('refuses an iPhone 15 for its role, and a Plus that is not on iOS', async () => {
    const reason = 'Role phone needs class ios-phone-plus, not ios-phone'
    expect(handoffProblem(largePhone, 'walletList', handoff())).toBe(reason)
    expect(
      deviceSpecProblem(largePhone, 'ios-app', plus({ os: 'android' }))
    ).toBe('Role phone: os "android" does not fit class ios-phone-plus')
    const result = await runScenario(
      largePhone,
      'walletList',
      handoff(),
      live(),
      { control }
    )
    expect(result).toMatchObject({ status: 'blocked', reason })
    expect(attaches).toEqual([])
  })
})

describe('what is not the app', () => {
  it('fails a checkpoint on another app in front, without checking its expect', async () => {
    device.foregroundApp = async () => 'test.launcher'
    const result = await runScenario(hello, 'hello', handoff(), live(), {
      control
    })
    expect(result.status).toBe('failed')
    expect(result.reason).toBe(
      'Checkpoint wallets-listed: the app is not in front (test.launcher is)'
    )
    expect(
      device.steps().filter(step => step.startsWith('assertVisible My'))
    ).toEqual([])
  })

  it('passes with the app in front', async () => {
    device.foregroundApp = async () => 'test.edge.ios'
    const result = await runScenario(hello, 'hello', handoff(), live(), {
      control
    })
    expect(result.status).toBe('passed')
  })

  describe('a system screen', () => {
    const shadeSpec = (
      text: string,
      screen = ['Bitcoin is up 5%']
    ): typeof hello => ({
      ...hello,
      scenarios: {
        shade: async (ctx: EdgeE2eContext) => {
          await launchCleared(ctx, 'phone')
          device.foregroundApp = async () => 'test.launcher'
          device.screen.splice(0, device.screen.length, ...screen)
          await ctx.checkpoint('shade', {
            systemScreen: true,
            expect: [{ text }]
          })
        }
      }
    })

    it('checks its expect and saves its screenshot with another app in front', async () => {
      const result = await runScenario(
        shadeSpec('Bitcoin is up 5%'),
        'shade',
        handoff(),
        live(),
        { control }
      )
      expect(result.status).toBe('passed')
      expect(device.steps()).toContain('assertVisible Bitcoin is up 5%')
      expect(existsSync(join(dir, 'run', 'shade-phone.png'))).toBe(true)
    })

    it("passes beside another app's notification with an error text", async () => {
      const result = await runScenario(
        shadeSpec('Bitcoin is up 5%', [
          'Backup Error: the upload failed',
          'Bitcoin is up 5%'
        ]),
        'shade',
        handoff(),
        live(),
        { control }
      )
      expect(result.status).toBe('passed')
    })

    it('fails when its expect is not on the screen', async () => {
      const result = await runScenario(
        shadeSpec('Ethereum is up 5%'),
        'shade',
        handoff(),
        live(),
        { control }
      )
      expect(result.status).toBe('failed')
      expect(result.reason).toBe(
        'Checkpoint shade: not visible: {"text":"Ethereum is up 5%"}'
      )
    })
  })

  describe('a checkpoint that takes no screenshot', () => {
    const blindSpec = (
      opts: Parameters<EdgeE2eContext['checkpoint']>[1]
    ): typeof hello => ({
      ...hello,
      scenarios: {
        blind: async (ctx: EdgeE2eContext) => {
          await launchCleared(ctx, 'phone')
          device.screen.splice(0, device.screen.length, 'Phone note')
          await ctx.checkpoint('blind', opts)
        }
      }
    })

    it('runs its other layers and saves no image', async () => {
      const result = await runScenario(
        blindSpec({ screenshot: false, expect: [{ text: 'Phone note' }] }),
        'blind',
        handoff(),
        live(),
        { control }
      )
      expect(result.status).toBe('passed')
      expect(device.steps()).toContain('assertVisible Phone note')
      expect(device.steps()).not.toContain('screenshot')
      expect(existsSync(join(dir, 'run', 'blind-phone.png'))).toBe(false)
      const [checkpoint] = readResult().checkpoints
      expect(checkpoint).toMatchObject({ id: 'blind', status: 'passed' })
      expect(checkpoint).not.toHaveProperty('screenshot')
    })

    it('still fails on what it expects, with no image', async () => {
      const result = await runScenario(
        blindSpec({ screenshot: false, expect: [{ text: 'Peer note' }] }),
        'blind',
        handoff(),
        live(),
        { control }
      )
      expect(result.reason).toBe(
        'Checkpoint blind: not visible: {"text":"Peer note"}'
      )
      expect(existsSync(join(dir, 'run', 'blind-phone.png'))).toBe(false)
    })

    it('is a harness error with a golden, which needs one', async () => {
      const result = await runScenario(
        blindSpec({ screenshot: false, golden: {} }),
        'blind',
        handoff(),
        live(),
        { control }
      )
      expect([result.status, result.reason]).toEqual([
        'harness-error',
        'Checkpoint blind: a golden or an AI check needs a screenshot'
      ])
    })
  })

  it("matches a MasonError by name and code, as from the runner's copy of the library", async () => {
    class OtherMasonError extends Error {
      name = 'MasonError'
      code: string
      constructor(code: string) {
        super(`${code} elsewhere`)
        this.code = code
      }
    }
    const failWith = async (code: string): Promise<unknown> => {
      device.tapOn = async () => {
        throw new OtherMasonError(code)
      }
      return await runScenario(hello, 'hello', handoff(), live(), { control })
    }
    expect(await failWith('DAEMON_UNAVAILABLE')).toMatchObject({
      status: 'harness-error',
      reason: 'DAEMON_UNAVAILABLE elsewhere'
    })
    expect(await failWith('COMMAND_FAILED')).toMatchObject({
      status: 'failed',
      reason: 'COMMAND_FAILED elsewhere'
    })
    expect(new HarnessControlError('x').name).toBe('ControlError')
  })

  it('is a harness error when the adapter throws a TypeError in a checkpoint', async () => {
    device.assertVisible = async () => {
      throw new TypeError('fetch failed')
    }
    const result = await runScenario(hello, 'hello', handoff(), live(), {
      control
    })
    expect(result).toMatchObject({
      status: 'harness-error',
      reason: 'fetch failed'
    })
  })

  it('is a harness error when the device fails, not an app failure', async () => {
    device.assertVisible = async () => {
      throw MasonError.of('LEASE_EXPIRED', 'lease lost')
    }
    const result = await runScenario(hello, 'hello', handoff(), live(), {
      control
    })
    expect(result).toMatchObject({
      status: 'harness-error',
      reason: 'lease lost (LEASE_EXPIRED)'
    })
  })

  it('is a harness error when a two-phone checkpoint names no role', async () => {
    const twoPhones = {
      ...hello,
      surfaces: {
        'ios-app': {
          devices: [
            {
              role: 'a',
              needs: { class: 'ios-phone' as const },
              simulator: 'never' as const
            },
            {
              role: 'b',
              needs: { class: 'ios-phone' as const },
              simulator: 'never' as const
            }
          ]
        }
      },
      scenarios: {
        bare: async (ctx: EdgeE2eContext) => {
          await ctx.checkpoint('somewhere')
        }
      }
    }
    const result = await runScenario(
      twoPhones,
      'bare',
      handoff({
        devices: {
          a: {
            id: 'device-1',
            deviceClass: 'ios-phone',
            lease: 'lease-1',
            model: 'iPhone15',
            os: 'ios',
            osMajor: 26,
            attach: {}
          },
          b: {
            id: 'device-3',
            deviceClass: 'ios-phone',
            lease: 'lease-1',
            model: 'iPhone15',
            os: 'ios',
            osMajor: 26,
            attach: {}
          }
        }
      }),
      live(),
      { control }
    )
    expect(result).toMatchObject({
      status: 'harness-error',
      reason: "Name the checkpoint's role: this scenario has a, b"
    })
  })

  it('blocks a surface whose app the spec forgot to list', async () => {
    const result = await runScenario(
      { ...hello, apps: ['edge-android'] },
      'hello',
      handoff({ apps: { 'edge-android': 'test.edge.android' } }),
      live(),
      { control }
    )
    expect(result).toMatchObject({
      status: 'blocked',
      reason: 'No app id for edge-ios'
    })
  })
})

describe('faults that are not the app', () => {
  it('is a harness error when the control server fails mid-scenario', async () => {
    let calls = 0
    const serverLog = control.serverLog
    control.serverLog = async (unit, since) => {
      if (++calls > 1) throw new ControlError('Control GET /server-log: 502')
      return await serverLog(unit, since)
    }
    const result = await runScenario(hello, 'hello', handoff(), live(), {
      control
    })
    expect(result).toMatchObject({
      status: 'harness-error',
      reason: 'Control GET /server-log: 502'
    })
  })

  it('is a harness error when the spec itself breaks', async () => {
    const broken = {
      ...hello,
      scenarios: {
        go: async (ctx: EdgeE2eContext) => {
          const wallets = ctx.account('user').wallets as Array<{ name: string }>
          ctx.log(wallets[2].name)
        }
      }
    }
    const result = await runScenario(broken, 'go', handoff(), live(), {
      control
    })
    expect(result.status).toBe('harness-error')
    expect(result.reason).toMatch(/^Cannot read properties of undefined/)
    expect(isProgrammingError(new RangeError('x'))).toBe(true)
    expect(isProgrammingError(new Error('x'))).toBe(false)
    expect(isProgrammingError(null)).toBe(false)
  })

  it('is a harness error for a bad or reused checkpoint id', async () => {
    const spec = (ids: string[]): typeof hello => ({
      ...hello,
      scenarios: {
        go: async (ctx: EdgeE2eContext) => {
          await ctx.device().launchApp({ appId: ctx.app() })
          for (const id of ids) await ctx.checkpoint(id)
        }
      }
    })
    const slash = await runScenario(spec(['a/b']), 'go', handoff(), live(), {
      control
    })
    expect(slash).toMatchObject({
      status: 'harness-error',
      reason: 'Checkpoint id "a/b" must be letters, digits, _ or -'
    })
    const twice = await runScenario(
      spec(['one', 'one']),
      'go',
      handoff(),
      live(),
      {
        control,
        log: () => {}
      }
    )
    expect(twice.reason).toBe('Checkpoint one is used twice in this scenario')
  })

  it('is a harness error when the screenshot cannot be saved', async () => {
    // A directory where the screenshot should be:
    mkdirSync(join(dir, 'run', 'wallets-listed-phone.png'), { recursive: true })
    const result = await runScenario(hello, 'hello', handoff(), live(), {
      control
    })
    expect(result.status).toBe('harness-error')
    expect(result.reason).toMatch(/^Saving wallets-listed-phone\.png: /)
  })
})

describe('a checkpoint before sign-in', () => {
  it('passes on the welcome screen when the app has only reached the info server', async () => {
    const welcome = {
      ...hello,
      scenarios: {
        welcome: async (ctx: EdgeE2eContext) => {
          await launchCleared(ctx, 'phone')
          await ctx.checkpoint('welcome', {
            expect: [{ text: 'Welcome to\nFinancial Freedom' }]
          })
        }
      }
    }
    // Boot traffic only: the keys warm-up and infoRollup.
    device.launchApp = async params => {
      device.log.push({ command: 'launchApp', params })
      accessLog += '{"request":{"host":"info.p01.example.com"}}\n'
      return stepResult('launchApp')
    }
    const result = await runScenario(welcome, 'welcome', handoff(), live(), {
      control
    })
    expect(result.status).toBe('passed')
  })
})

describe('pickSurface', () => {
  it('takes the first surface the devices meet', () => {
    expect(
      pickSurface(hello, {
        phone: {
          id: 'x',
          deviceClass: 'android-phone',
          lease: 'lease-2',
          model: 'Pixel6Pro',
          os: 'android',
          osMajor: 16,
          attach: {}
        }
      })
    ).toBe('android-app')
  })
})

describe('the price push spec', () => {
  it('ends failed, not harness-error, when the modal lacks a button', async () => {
    const phone = makeFakePushPhone({
      buttons: ['Buy', 'Exchange'],
      foreground: 'test.edge.ios'
    })
    const stack = makeFakePushStack(phone)
    const accounts = join(dir, 'hello', 'accounts.json')
    writeFileSync(
      accounts,
      readFileSync(accounts, 'utf8').replace(/eA==/g, PUSH_ACCOUNT.loginId)
    )
    accessLog += `{"request":{"host":"${INFO_HOST}"}}\n`
    const access = control.serverLog
    jest.useFakeTimers()
    const done = runScenario(
      priceChange,
      'tapOpensPriceModal',
      handoff(),
      makeLive(phone),
      {
        control: {
          ...control,
          ...stack.control,
          // The harness reads where the access log ends before the launch, so
          // the app's request is past an offset of 0:
          serverLog: async (unit, since) =>
            unit !== 'caddy'
              ? await stack.control.serverLog(unit, since)
              : since === 'end'
              ? { unit, from: 0, to: 0, text: '' }
              : await access(unit, since)
        }
      }
    )
    // The wait for the push's banner to leave:
    await jest.advanceTimersByTimeAsync(8000)
    expect(await done).toMatchObject({
      status: 'failed',
      reason:
        'The Price Notification modal has no Sell button under its message',
      checkpoints: [{ id: 'price-modal', status: 'passed' }]
    })
  })
})
