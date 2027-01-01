// Test helpers for the run: a fixture GUI checkout holding a harness of its
// own, written into a temporary directory and loaded through this process's
// sucrase, which the runner already runs under; an in-memory goldens bucket;
// and a run's dependencies over the fake devices target.

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { HELLO_CLI_ANSWERS } from '../../test/fakeCli'
import type { BuildAnswer } from '../compositions/build/compose'
import type { MasonBuild } from '../compositions/build/mason'
import { devicesClient } from '../devices'
import type { GoldenStore } from '../goldens'
import type { HarnessModule, PushMode, StackHandle } from '../harness'
import type { RunDeps, StackUpOptions } from '../run'
import { makeFakeControl } from './fakeControl'
import type { FakeMason } from './fakeMason'
import { fakeSpaces, testConfig } from './fakes'

/** The testing Space's key in a run's dependencies. */
export const TESTING_KEY = {
  accessKey: 'test-access',
  secretKey: 'test-secret'
}

/** What the fake CLI answers, a fresh account's steps among them. */
const CLI_ANSWERS: Record<string, object> = {
  ...HELLO_CLI_ANSWERS,
  'create-account': { sessionId: 'sess_fresh' },
  // 32 bytes of 1, in base58:
  'account-info': { rootLoginId: '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi' }
}

/** The fixture harness: the harness's exports, recording each attach. */
export const FIXTURE_HARNESS = `
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const APP = { 'ios-app': 'edge-ios', 'android-app': 'edge-android' }
const PLATFORM = { 'ios-app': 'ios', 'android-app': 'android' }

export function normalizedNeeds(spec) {
  return {
    surfaces: Object.entries(spec.surfaces).map(([surface, entry]) => ({
      surface,
      roles: entry.devices.map(role => ({
        role: role.role,
        class: role.needs.class,
        features: role.needs.features ?? [],
        simulator: 'never'
      })),
      apps: [APP[surface]]
    })),
    fixtures: spec.fixtures ?? [],
    secrets: spec.secrets ?? [],
    cli: spec.cli === true,
    photos: spec.photos === true,
    showsKeys: spec.showsKeys === true,
    stack: 'isolated',
    stackOptions: { ...(spec.stackOptions ?? {}) },
    builds: { ...(spec.builds ?? {}) },
    minutes: Object.fromEntries(Object.keys(spec.scenarios).map(name => [name, spec.minutes ?? 5]))
  }
}

export function handoffProblem(spec, scenario, handoff) {
  const surface = spec.surfaces[handoff.surface]
  for (const role of surface.devices)
    if (handoff.devices[role.role] == null) return 'no device for ' + role.role
  for (const name of spec.secrets ?? [])
    if (handoff.secrets?.[name] == null) return 'no secret ' + name
  return undefined
}

export async function runScenario(spec, scenario, handoff, live, opts) {
  const devices = {}
  for (const role of spec.surfaces[handoff.surface].devices) {
    const device = handoff.devices[role.role]
    devices[role.role] = live.edgeDevice(
      await live.mason.attach({
        device: device.id,
        platform: PLATFORM[handoff.surface],
        appId: handoff.apps[APP[handoff.surface]],
        noAppInstall: true,
        ...device.attach
      })
    )
  }
  const installs = new Set()
  const installing = async (name, role) => {
    const { build, attach } = await live.builds.over(role, name)
    const attached = await live.mason.attach({
      device: handoff.devices[role].id,
      platform: PLATFORM[handoff.surface],
      appId: handoff.apps[APP[handoff.surface]],
      noAppInstall: true,
      ...attach
    })
    Object.assign(devices[role], live.edgeDevice(attached))
    return build
  }
  // As core/harness.ts does, a scenario ends only once its installs have:
  const installOver = async (name, role = 'phone') => {
    const install = installing(name, role)
    installs.add(install)
    try {
      return await install
    } finally {
      installs.delete(install)
    }
  }
  let status = 'passed'
  let reason
  const accountRoles = []
  const checkpoints = []
  // A golden checkpoint's candidate, saved and recorded:
  const capture = (key, bytes) => {
    const candidate = 'goldens/' + key + '.png'
    const file = join(handoff.runDir, candidate)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, bytes)
    checkpoints.push({
      id: key,
      status: 'passed',
      layers: { invariants: 'passed', expect: 'passed', golden: { key, verdict: 'passed', candidate } }
    })
  }
  try {
    const account = role => {
      accountRoles.push(role)
      return Object.values(live.worlds ?? {}).flat().find(row => row.role === role)
    }
    const answer = await spec.scenarios[scenario]({ device: role => devices[role], handoff, cli: live.cli, accounts: live.accounts, oneRunSeed: live.oneRunSeed, oneRunPrivateKey: live.oneRunPrivateKey, standingKeys: live.standingKeys, photoLibrary: { addAll: async (texts, role = 'phone') => await live.photoLibrary.add(role, devices[role], texts) }, build: (role = 'phone') => live.builds.current(role), installOver, log: opts?.log, account, capture })
    if (typeof answer === 'string') status = answer
  } catch (error) {
    status = error.status ?? 'failed'
    reason = error.message
  }
  await Promise.allSettled(installs)
  const result = {
    spec: spec.id,
    scenario,
    surface: handoff.surface,
    status,
    ...(reason == null ? {} : { reason }),
    devices: Object.fromEntries(Object.entries(handoff.devices).map(([role, d]) => [role, { id: d.id, deviceClass: d.deviceClass }])),
    composition: handoff.composition,
    build: handoff.build,
    stack: { name: handoff.stack.name, commits: handoff.stack.commits },
    ...(spec.keepsNoRoles === true ? {} : { accountRoles }),
    handoffStackKeys: Object.keys(handoff.stack).sort(),
    goldens: handoff.goldens,
    handoffDevices: handoff.devices,
    checkpoints
  }
  writeFileSync(join(handoff.runDir, 'result.json'), JSON.stringify(live.hide?.(result) ?? result, null, 2))
  return result
}
`

/** A hello-shaped spec for the fixture checkout. */
export const FIXTURE_SPEC = `
export default {
  id: 'accounts/login/wallets',
  title: 'hello',
  kind: 'e2e',
  covers: [],
  stack: 'isolated',
  world: 'fixture',
  fixtures: ['hello'],
  apps: ['edge-ios', 'edge-android'],
  minutes: 5,
  surfaces: {
    'ios-app': { devices: [{ role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }] },
    'android-app': { devices: [{ role: 'phone', needs: { class: 'android-phone' }, simulator: 'never' }] }
  },
  scenarios: {
    hello: async ctx => {
      await ctx.device('phone').tapOn({ text: 'Sign in' })
      await ctx.device('phone').assertVisible({ text: 'My Bitcoin' })
    }
  }
}
`

/** A fixture GUI checkout: its harness, a test file and the world it restores. */
export function fixtureCheckout(options: { spec?: string } = {}): {
  checkout: string
  testFile: string
  harness: HarnessModule
} {
  const checkout = mkdtempSync(join(tmpdir(), 'edge-e2e-gui-'))
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(checkout, path)), { recursive: true })
    writeFileSync(join(checkout, path), text)
  }
  write('package.json', '{ "name": "edge-react-gui-fixture" }\n')
  write('e2e/core/harness.ts', FIXTURE_HARNESS)
  write('e2e/tests/accounts/login/wallets.e2e.ts', options.spec ?? FIXTURE_SPEC)
  write(
    'e2e/fixtures/worlds/hello/world.ts',
    'export const world = { accounts: [{}] }'
  )
  write('e2e/fixtures/worlds/hello/accounts.json', '{}')
  return {
    checkout,
    testFile: join(checkout, 'e2e/tests/accounts/login/wallets.e2e.ts'),

    harness: require(join(checkout, 'e2e', 'core', 'harness.ts'))
  }
}

/** An in-memory goldens bucket. */
export function memoryStore(): GoldenStore & { objects: Map<string, Buffer> } {
  const objects = new Map<string, Buffer>()
  return {
    objects,
    get: async key => objects.get(key),
    put: async (key, bytes) => {
      objects.set(key, Buffer.from(bytes))
    },
    list: async prefix =>
      [...objects.keys()].filter(key => key.startsWith(prefix)).sort(),
    remove: async key => {
      objects.delete(key)
    }
  }
}

export const STACK: StackHandle = {
  name: 'p07',
  hosts: {
    login: 'https://login.p07.stack.example.test',
    sync: 'https://sync.p07.stack.example.test',
    info: 'https://info.p07.stack.example.test',
    change: 'https://change.p07.stack.example.test',
    control: 'https://control.p07.stack.example.test'
  },
  control: {
    url: 'https://control.p07.stack.example.test',
    token: 'test-control-token-0001'
  },
  commits: { 'edge-login-server': 'a'.repeat(40) }
}

/** The fake stack's own key pairs, as its record holds them. */
export const STACK_KEYS = {
  harness: { apiKey: 'stack-harness-key', apiSecret: '2'.repeat(64) },
  cli: { apiKey: 'stack-cli-key', apiSecret: '3'.repeat(64) }
}

const build = (id: number, platform: string): MasonBuild => ({
  id,
  platform,
  variant: 'e2e',
  branch: 'paul/e2eHarness',
  commit: 'c'.repeat(40),
  bundleId: 'co.edgesecure.app',
  publishedAt: id,
  run: 'run-9'
})

export const BUILD: BuildAnswer = {
  composition: {
    gui: {
      ref: 'paul/e2eHarness',
      identifier: 'paul_e2eHarness',
      owner: 'paul',
      commit: 'c'.repeat(40)
    },
    modules: [],
    production: false,
    servers: []
  },
  branch: 'paul/e2eHarness',
  commit: 'c'.repeat(40),
  run: 'run-9',
  builds: { ios: build(41, 'ios'), android: build(42, 'android') },
  reused: true
}

/** A run's dependencies over the fake devices target, recording what they do. */
export function runDeps(
  fake: FakeMason,
  overrides: Partial<RunDeps> = {}
): RunDeps & {
  lines: string[]
  events: string[]
  store: ReturnType<typeof memoryStore>
  /** The testing Space's objects, empty until a test puts some. */
  spaces: ReturnType<typeof fakeSpaces>
} {
  const config = { ...testConfig(), apps: { 'edge-ios': 'co.edgesecure.app' } }
  const lines: string[] = []
  const events: string[] = []
  const store = memoryStore()
  const spaces = fakeSpaces()
  let clock = 0
  const deps = {
    config,
    lines,
    events,
    store,
    spaces,
    say: (line: string) => lines.push(line),
    now: () => new Date(Date.UTC(2026, 11, 4, 12, 0, 0) + clock),
    // Milliseconds, as `Date.now` gives them:
    clock: () => Date.UTC(2026, 11, 4, 12, 0, 0) + clock,
    sleep: async (ms: number) => {
      clock += ms
    },
    timers: { setTimeout: () => 0, clearTimeout: () => undefined },
    load: () => {
      throw new Error('no loader')
    },
    checkKeys: async () => ({}),
    devices: (runDir: string) => {
      // The test awaited `fake.target()`, since this cannot wait:
      if (fake.served == null) throw new Error('the fake Mason is not served')
      return devicesClient({ target: fake.served, runDir })
    },
    build: async () => {
      events.push('build')
      return BUILD
    },
    compose: async () => {
      events.push('compose')
      return BUILD.composition
    },
    findBuild: async (commit: string, platform: string) => {
      throw new Error(`no build of ${commit} for ${platform}`)
    },
    stackUp: async (
      _checkout: string,
      _withs: string[],
      _push?: PushMode,
      options: StackUpOptions = {}
    ) => {
      events.push('stack up')
      options.onId?.('e2e-paul_e2eHarness-20261204-120000')
      return {
        id: 'e2e-paul_e2eHarness-20261204-120000',
        handle: STACK,
        apiKeys: STACK_KEYS
      }
    },
    stackDown: async (id: string) => {
      events.push(`stack down ${id}`)
    },
    readStack: async () => ({ ...STACK, apiKeys: STACK_KEYS }),
    control: ({ name }: Pick<StackHandle, 'name'>) =>
      makeFakeControl({
        restoreWorld: async world => {
          events.push(`restore ${world}`)
          return {}
        },
        ipValidation: async (_loginId, mode) => {
          events.push(`ip validation ${mode} on ${name}`)
          return {}
        }
      }),
    goldens: async () => store,
    testingStore: async () => ({
      s3: spaces,
      space: { key: TESTING_KEY, bucket: 'fixture-bucket' }
    }),
    secretWorld: async (_checkout: string, world: string) => {
      throw new Error(`no secret world ${world}`)
    },
    nonces: () => {
      throw new Error('no RPC servers')
    },
    download: async (buildId: number, path: string) => {
      events.push(`download ${buildId}`)
      writeFileSync(path, fake.buildBytes(buildId))
    },
    edgeCli: async (checkout: string) => {
      events.push('cli build')
      return {
        open: ({
          stackName,
          key
        }: {
          stackName: string
          key: { apiKey: string }
        }) => {
          events.push(`cli open ${stackName} ${key.apiKey}`)
          return {
            run: async (args: string[]) => {
              events.push(`cli ${args.join(' ')}`)
              const answer = CLI_ANSWERS[args[0]] ?? { ok: true }
              return { code: 0, stdout: JSON.stringify(answer), stderr: '' }
            },
            close: async () => {
              events.push('cli close')
            },
            abort: () => {
              events.push('cli abort')
            },
            withholdAnswers: () => {
              events.push('cli withhold')
            }
          }
        }
      }
    },
    ...overrides
  }
  return deps
}
