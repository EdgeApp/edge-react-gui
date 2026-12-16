// Test helpers for the run: a fixture GUI checkout holding a harness of its
// own, written into a temporary directory and loaded through this process's
// sucrase, which the runner already runs under; an in-memory goldens bucket;
// and a run's dependencies over the fake devices target.

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import type { BuildAnswer } from '../compositions/build/compose'
import type { MasonBuild } from '../compositions/build/mason'
import { devicesClient } from '../devices'
import type { GoldenStore } from '../goldens'
import type { HarnessModule, StackHandle } from '../harness'
import type { RunDeps } from '../run'
import { type FakeMason, testTarget } from './fakeMason'
import { testConfig } from './fakes'

/** The fixture harness: the harness's exports, recording each attach. */
export const FIXTURE_HARNESS = `
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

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
    stack: 'isolated',
    stackOptions: { ...(spec.stackOptions ?? {}) },
    minutes: spec.minutes ?? 5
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

export async function runScenario(spec, scenario, handoff, live) {
  const devices = {}
  for (const role of spec.surfaces[handoff.surface].devices) {
    devices[role.role] = await live.mason.attach(handoff.devices[role.role].id, {
      platform: PLATFORM[handoff.surface],
      appId: handoff.apps[APP[handoff.surface]]
    })
  }
  let status = 'passed'
  let reason
  try {
    const answer = await spec.scenarios[scenario]({ device: role => devices[role], handoff, cli: live.cli })
    if (typeof answer === 'string') status = answer
  } catch (error) {
    status = error.status ?? 'failed'
    reason = error.message
  }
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
    handoffStackKeys: Object.keys(handoff.stack).sort(),
    goldens: handoff.goldens,
    handoffDevices: handoff.devices,
    checkpoints: []
  }
  writeFileSync(join(handoff.runDir, 'result.json'), JSON.stringify(result, null, 2))
  return result
}
`

/** The fake CLI's answers on the hello world, by command; `{ ok: true }` for others. */
const CLI_ANSWERS: Record<string, object> = {
  'wait-for-all-wallets': { unloadedWallets: [] },
  'currency-wallets': {
    currencyWallets: [{ name: 'My Bitcoin' }, { name: 'My Ethereum' }]
  }
}

/** A hello-shaped spec for the fixture checkout. */
export const FIXTURE_SPEC = `
export default {
  id: 'accounts/login/wallets',
  title: 'hello',
  kind: 'e2e',
  covers: [],
  stack: 'isolated',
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

/** A fixture GUI checkout: its harness, a test file and `node_modules/sucrase`. */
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
  const pair = (n: number): object => ({
    apiKey: `fixture-key-${n}`,
    apiSecret: `${n}`.repeat(64)
  })
  write(
    'e2e/fixtures/stack/apiKeys.json',
    JSON.stringify({ app: pair(1), harness: pair(2), cli: pair(3) })
  )
  write('e2e/tests/accounts/login/wallets.e2e.ts', options.spec ?? FIXTURE_SPEC)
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
} {
  const config = { ...testConfig(), apps: { 'edge-ios': 'co.edgesecure.app' } }
  const lines: string[] = []
  const events: string[] = []
  const store = memoryStore()
  let clock = 0
  const deps = {
    config,
    lines,
    events,
    store,
    say: (line: string) => lines.push(line),
    now: () => new Date(Date.UTC(2026, 11, 4, 12, 0, 0) + clock),
    clock: () => clock,
    sleep: async (ms: number) => {
      clock += ms
    },
    timers: { setInterval: () => 0, clearInterval: () => undefined },
    load: () => {
      throw new Error('no loader')
    },
    checkKeys: async () => ({}),
    devices: () =>
      devicesClient({
        target: testTarget({ key: fake.devices.key }),
        transport: fake.transport,
        sleep: async () => undefined
      }),
    build: async () => {
      events.push('build')
      return BUILD
    },
    stackUp: async () => {
      events.push('stack up')
      return { id: 'e2e-paul_e2eHarness-20261204-120000', handle: STACK }
    },
    stackDown: async (id: string) => {
      events.push(`stack down ${id}`)
    },
    readStack: async () => STACK,
    control: () => ({
      health: async () => ({ active: true, units: {} }),
      registerKey: async () => ({}),
      restoreWorld: async (world: string) => {
        events.push(`restore ${world}`)
        return {}
      }
    }),
    goldens: async () => store,
    download: async (buildId: number, path: string) => {
      events.push(`download ${buildId}`)
      writeFileSync(path, fake.buildBytes(buildId))
    },
    edgeCli: async (checkout: string) => {
      events.push('cli build')
      return {
        bundle: `${checkout}/lib/edgeCli.js`,
        appConfig: {},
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
            }
          }
        }
      }
    },
    ...overrides
  }
  return deps
}
