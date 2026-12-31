/**
 * @jest-environment node
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import baseX from 'base-x'
import type { EdgeContext } from 'edge-core-js'

import {
  type CliDeps,
  defaultDeps,
  main,
  parseArgs,
  RUNNER_COMMANDS
} from './cli'

const base58 = baseX(
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
)
const ROOT = Buffer.from('cli-root')
const pair = { apiKey: 'k', apiSecret: 'ab' }
/** A stack's record, as `stack up` writes it: its own pairs beside the handle. */
const stack = {
  version: 3,
  name: 'p01',
  hosts: {
    login: 'https://login.p01.example.com',
    sync: 'https://sync.p01.example.com',
    info: 'https://info.p01.example.com',
    control: 'https://control.p01.example.com'
  },
  control: { url: 'https://control.p01.example.com', token: 'tok' },
  commits: {},
  apiKeys: { harness: pair, cli: { apiKey: 'c', apiSecret: 'cd' } }
}

const fakeWallet = {
  id: 'w1',
  name: 'My Bitcoin',
  type: 'wallet:bitcoin',
  sync: async () => {},
  getAddresses: async () => [{ publicAddress: 'addr' }]
}

function fakeAccount(): any {
  return {
    rootLoginId: base58.encode(ROOT),
    allKeys: [{ id: 'w1', type: 'wallet:bitcoin', keys: {} }],
    currencyWallets: { w1: fakeWallet },
    currencyWalletErrors: {},
    waitForAllWallets: async () => {},
    getRawPrivateKey: async () => ({}),
    sync: async () => {},
    createCurrencyWallet: async () => fakeWallet,
    waitForCurrencyWallet: async () => ({ name: 'My Bitcoin' }),
    logout: async () => {}
  }
}

const fakeContext = {
  usernameAvailable: async () => true,
  createAccount: async () => fakeAccount(),
  loginWithPassword: async () => fakeAccount(),
  loginWithPIN: async () => fakeAccount(),
  close: async () => {}
} as unknown as EdgeContext

let dir: string
let lines: string[]
let deps: CliDeps
let paths: string[]
let forwarded: string[][]

beforeEach(() => {
  jest.useRealTimers()
  dir = mkdtempSync(join(tmpdir(), 'cli-test-'))
  lines = []
  paths = []
  forwarded = []
  mkdirSync(join(dir, 'worlds', 'tiny'), { recursive: true })
  writeFileSync(join(dir, 'stack.json'), JSON.stringify(stack))
  const fakeFetch = (async (url: any) => {
    const body = String(url).endsWith('/couch/find')
      ? { docs: [] }
      : { restored: {} }
    return new Response(JSON.stringify(body), { status: 200 })
  }) as typeof fetch
  deps = {
    log: line => {
      lines.push(line)
    },
    worldsDir: join(dir, 'worlds'),
    openContext: async opts => {
      // Every world command signs with the stack's own harness pair:
      expect(opts.key).toEqual(pair)
      paths.push(opts.path)
      return fakeContext
    },
    fetch: fakeFetch,
    loadSpec: () => ({
      accounts: [
        {
          role: 'user',
          username: 'fixture-user',
          password: 'fixture-pass',
          pin: '1111',
          ipValidation: 'bypass',
          wallets: [{ type: 'wallet:bitcoin', name: 'My Bitcoin' }]
        }
      ]
    }),
    e2eDir: join(dir, 'e2e'),
    loaders: {
      spec: () => ({
        id: 'cat/feature/thing',
        title: 'A thing',
        kind: 'e2e',
        covers: ['src/thing/**'],
        surfaces: {
          'ios-app': {
            devices: [
              {
                role: 'phone',
                needs: { class: 'ios-phone' },
                simulator: 'never'
              }
            ]
          },
          'android-app': {
            devices: [
              {
                role: 'phone',
                needs: { class: 'android-phone' },
                simulator: 'never'
              }
            ]
          }
        },
        stack: 'isolated',
        world: 'fixture',
        apps: ['edge-ios', 'edge-android'],
        minutes: { one: 1, two: 2 },
        scenarios: { one: async () => {}, two: async () => {} }
      }),
      world: () => ({ accounts: [] })
    },
    changedSince: ref => (ref === 'origin/develop' ? ['src/thing/a.ts'] : []),
    cwd: dir,
    runner: async argv => {
      forwarded.push(argv)
      return 4
    }
  }
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('list and validate', () => {
  const lane = {
    id: 'LANE5',
    name: 'things',
    world: 'fixture',
    funds: false,
    push: 'capture',
    scenarios: ['cat/feature/thing#one']
  }
  const other = {
    ...lane,
    id: 'LANE6',
    name: 'others',
    scenarios: ['cat/feature/thing#two']
  }
  const writeLanes = (...lanes: unknown[]): void => {
    writeFileSync(join(dir, 'e2e', 'lanes.json'), JSON.stringify({ lanes }))
  }
  const SELECTED = [
    'cat/feature/thing#one  things (LANE5)',
    'cat/feature/thing#two  others (LANE6)'
  ]

  beforeEach(() => {
    mkdirSync(join(dir, 'e2e', 'tests', 'cat', 'feature'), { recursive: true })
    writeFileSync(
      join(dir, 'e2e', 'tests', 'cat', 'feature', 'thing.e2e.ts'),
      ''
    )
    writeLanes(lane, other)
  })

  it('lists each scenario with its surfaces and fixtures', async () => {
    expect(await main(['list'], deps)).toBe(0)
    expect(lines).toEqual([
      'cat/feature/thing#one  ios-app,android-app  fixtures: -',
      'cat/feature/thing#two  ios-app,android-app  fixtures: -'
    ])
    lines = []
    expect(await main(['list', '--json'], deps)).toBe(0)
    const row = {
      kind: 'e2e',
      surfaces: ['ios-app', 'android-app'],
      fixtures: []
    }
    expect(JSON.parse(lines[0])).toEqual([
      { id: 'cat/feature/thing#one', ...row, minutes: 1 },
      { id: 'cat/feature/thing#two', ...row, minutes: 2 }
    ])
    lines = []
    expect(await main(['list', '--surface', 'web'], deps)).toBe(0)
    expect(lines).toEqual([])
  })

  it('prints needs, writes the manifest and selects by change', async () => {
    expect(await main(['needs', 'cat/feature/thing', '--json'], deps)).toBe(0)
    expect(JSON.parse(lines.join('\n')).surfaces[1]).toEqual({
      surface: 'android-app',
      roles: [
        {
          role: 'phone',
          class: 'android-phone',
          features: [],
          simulator: 'never'
        }
      ],
      apps: ['edge-android']
    })
    const byId = lines.join('\n')
    lines = []
    const file = join(dir, 'e2e', 'tests', 'cat', 'feature', 'thing.e2e.ts')
    expect(await main(['needs', file, '--json'], deps)).toBe(0)
    expect(lines.join('\n')).toBe(byId)
    expect(await main(['needs', 'cat/none', '--json'], deps)).toBe(2)
    expect(await main(['needs', 'cat/feature/thing'], deps)).toBe(2)

    lines = []
    expect(await main(['manifest'], deps)).toBe(0)
    expect(lines).toEqual([`${join(dir, 'e2e', 'manifest.json')}: 1 specs`])
    expect(
      JSON.parse(
        readFileSync(join(dir, 'e2e', 'manifest.json'), 'utf8')
      ).scenarios.map((s: { id: string }) => s.id)
    ).toEqual(['cat/feature/thing#one', 'cat/feature/thing#two'])

    lines = []
    expect(
      await main(['select', '--changed', 'README.md', 'src/thing/b.ts'], deps)
    ).toBe(0)
    expect(lines).toEqual([
      'warning: README.md names no file',
      'warning: src/thing/b.ts names no file',
      ...SELECTED
    ])
    lines = []
    expect(await main(['select', '--base', 'origin/develop'], deps)).toBe(0)
    expect(lines).toHaveLength(2)
    lines = []
    expect(await main(['select', '--base', 'origin/master'], deps)).toBe(0)
    expect(lines).toEqual([])
    expect(await main(['select'], deps)).toBe(2)

    deps.loaders = { ...deps.loaders, spec: () => null }
    lines = []
    expect(await main(['manifest'], deps)).toBe(1)
    expect(await main(['select', '--changed', 'x'], deps)).toBe(1)
  })

  it('reads a needs file from where the caller typed it', async () => {
    deps.cwd = join(dir, 'e2e', 'tests')
    expect(
      await main(['needs', 'cat/feature/thing.e2e.ts', '--json'], deps)
    ).toBe(0)
    expect(JSON.parse(lines.join('\n')).surfaces[0].surface).toBe('ios-app')
  })

  it('says why needs finds no valid spec', async () => {
    const valid = deps.loaders.spec
    deps.loaders = {
      ...deps.loaders,
      spec: path => ({ ...(valid(path) as object), minutes: 0 })
    }
    const file = join(dir, 'e2e', 'tests', 'cat', 'feature', 'thing.e2e.ts')
    for (const target of ['cat/feature/thing', file]) {
      lines = []
      expect(await main(['needs', target, '--json'], deps)).toBe(2)
      expect(lines).toEqual([
        'problem: tests/cat/feature/thing.e2e.ts: minutes must be positive',
        `No valid spec ${target}`
      ])
    }
  })

  it('selects a root-relative --changed path typed from a subfolder', async () => {
    mkdirSync(join(dir, 'src', 'thing'), { recursive: true })
    writeFileSync(join(dir, 'src', 'thing', 'b.ts'), '')
    deps.cwd = join(dir, 'e2e')
    expect(await main(['select', '--changed', 'src/thing/b.ts'], deps)).toBe(0)
    expect(lines).toEqual(SELECTED)

    // Relative to the subfolder wins when it names a file there:
    lines = []
    deps.cwd = join(dir, 'src')
    expect(await main(['select', '--changed', 'thing/b.ts'], deps)).toBe(0)
    expect(lines).toEqual(SELECTED)

    lines = []
    expect(await main(['select', '--changed', 'thing/gone.ts'], deps)).toBe(0)
    expect(lines).toEqual(['warning: thing/gone.ts names no file', ...SELECTED])
  })

  it('selects a scenario in no lane, and fails on an unreadable lanes.json', async () => {
    const argv = ['select', '--base', 'origin/develop']
    writeLanes(lane)
    expect(await main(argv, deps)).toBe(0)
    expect(lines).toEqual([SELECTED[0], 'cat/feature/thing#two  (no lane)'])

    rmSync(join(dir, 'e2e', 'lanes.json'))
    lines = []
    expect(await main(argv, deps)).toBe(1)
    expect(lines).toEqual([
      'problem: lanes.json: does not exist',
      'cat/feature/thing#one  (no lane)',
      'cat/feature/thing#two  (no lane)'
    ])
  })

  it('fails validate on a lane problem, but not list, needs or manifest', async () => {
    writeLanes(lane)
    for (const argv of [['validate'], ['validate', '--strict']]) {
      await main(['manifest'], deps)
      lines = []
      expect(await main(argv, deps)).toBe(1)
      expect(lines[0]).toBe('lanes.json: cat/feature/thing#two is in no lane')
      expect(lines[1]).toMatch(/^1 specs, 1 problems/)
    }
    expect(await main(['list'], deps)).toBe(0)
    expect(await main(['needs', 'cat/feature/thing', '--json'], deps)).toBe(0)
    expect(await main(['manifest'], deps)).toBe(0)
  })

  it('validates, and fails on a problem or a lint hit with --strict', async () => {
    expect(await main(['validate'], deps)).toBe(0)
    expect(lines).toEqual(['1 specs, 0 problems'])
    mkdirSync(join(dir, 'e2e', 'rigs'))
    writeFileSync(join(dir, 'e2e', 'rigs', 'bad.ts'), 'process.env.X\n')
    lines = []
    expect(await main(['validate', '--strict'], deps)).toBe(1)
    expect(lines).toEqual([
      'rigs/bad.ts:1: process-env: process.env',
      'manifest.json is stale: run npm run -s e2e -- manifest',
      '1 specs, 2 problems (strict)'
    ])
    deps.loaders = { ...deps.loaders, spec: () => null }
    lines = []
    expect(await main(['list'], deps)).toBe(1)
    expect(lines).toEqual([
      'problem: tests/cat/feature/thing.e2e.ts: has no default export spec'
    ])
  })
})

describe('parseArgs', () => {
  it('splits flags from positionals', () => {
    expect(parseArgs(['world', 'build', 'x', '--stack', 'f'])).toEqual({
      args: ['world', 'build', 'x'],
      flags: { stack: 'f' }
    })
    expect(parseArgs(['validate', '--strict', '--json'])).toEqual({
      args: ['validate'],
      flags: { strict: 'true', json: 'true' }
    })
    expect(() => parseArgs(['--stack'])).toThrow('--stack needs a value')
    expect(() => parseArgs(['--stack', '--other'])).toThrow(
      '--stack needs a value'
    )
  })
})

describe('main', () => {
  it('hands a capture and a secret world to the runner as typed, and builds neither', async () => {
    const capture = [
      ...['world', 'capture', 'secret-x', '--stack', 'p01', '--secret'],
      ...['--accounts', 'a.json', '--as', 'secret-y']
    ]
    const verify = ['world', 'verify', 'secret-x', '--stack', 'p01']
    await main(capture, deps)
    await main(verify, deps)
    expect(forwarded).toEqual([capture, verify])
    const build = ['world', 'build', 'secret-x', '--stack', 'p01']
    expect(await main(build, deps)).toBe(2)
    expect(lines.at(-1)).toMatch(/captured and never built/)
    expect(forwarded).toHaveLength(2)
    expect(readdirSync(join(dir, 'worlds'))).toEqual(['tiny'])
  })

  it('builds a world into its directory, then verifies it', async () => {
    const stackFlag = ['--stack', join(dir, 'stack.json')]
    expect(await main(['world', 'build', 'tiny', ...stackFlag], deps)).toBe(0)
    expect(existsSync(join(dir, 'worlds', 'tiny', 'accounts.json'))).toBe(true)
    expect(lines.at(-1)).toMatch(
      /^world tiny: written to .* \(login-logins 0, login-key-boxes 0, sync_store 0\)$/
    )

    lines = []
    expect(await main(['world', 'verify', 'tiny', ...stackFlag], deps)).toBe(0)
    expect(lines.at(-1)).toBe('world tiny: verified')
    // Each command's edge-core-js disk is gone afterwards:
    expect(paths.every(path => !existsSync(path))).toBe(true)
  })

  it("refuses a handle that holds no harness pair of the stack's own", async () => {
    const { apiKeys: _keys, ...old } = stack
    writeFileSync(join(dir, 'old.json'), JSON.stringify({ ...old, version: 2 }))
    expect(
      await main(
        ['world', 'build', 'tiny', '--stack', join(dir, 'old.json')],
        deps
      )
    ).toBe(3)
    expect(lines.at(-1)).toMatch(/^error: .*old\.json holds no harness key/)
  })

  it('fails verify with the problems listed', async () => {
    const stackFlag = ['--stack', join(dir, 'stack.json')]
    await main(['world', 'build', 'tiny', ...stackFlag], deps)
    deps.openContext = async () =>
      ({
        ...fakeContext,
        loginWithPIN: async () => {
          throw new Error('bad pin')
        }
      } as unknown as EdgeContext)
    lines = []
    expect(await main(['world', 'verify', 'tiny', ...stackFlag], deps)).toBe(1)
    expect(lines).toEqual([
      'world tiny: restored',
      'world tiny: checked user',
      'problem: tiny/user: PIN login failed: Error: bad pin',
      'world tiny: FAILED'
    ])
  })

  it('answers usage errors with 2 and other errors with 3', async () => {
    expect(await main([], deps)).toBe(2)
    expect(await main(['world', 'dance'], deps)).toBe(2)
    expect(await main(['world', 'build'], deps)).toBe(2)
    expect(await main(['world', 'build', 'tiny'], deps)).toBe(2)
    expect(lines.at(-1)).toContain('--stack is required')
    expect(
      await main(
        ['world', 'build', 'tiny', '--stack', join(dir, 'none.json')],
        deps
      )
    ).toBe(3)
    expect(lines.at(-1)).toMatch(/^error: ENOENT/)
  })

  it("hands the runner's commands to the runner as typed, with its exit code", async () => {
    expect(RUNNER_COMMANDS).toEqual([
      'run',
      'lane',
      'lanes',
      'stack',
      'build',
      'builds',
      'devices',
      'goldens',
      'escrow',
      'secrets'
    ])
    for (const command of RUNNER_COMMANDS) {
      const argv = [command, 'x', '--with', 'a=b', '--', 'uname', '-a']
      expect(await main(argv, deps)).toBe(4)
      expect(forwarded.at(-1)).toEqual(argv)
    }
    // The authoring commands stay here, and the usage names the runner's:
    expect(await main(['list'], deps)).toBe(0)
    expect(await main(['nope'], deps)).toBe(2)
    expect(lines.at(-1)).toMatch(
      /npm run -s e2e -- run\|lane\|lanes\|stack\|build\|builds\|devices\|goldens\|escrow\|secrets … +\(the runner: e2e\/runner\/README\.md\)$/
    )
    expect(forwarded).toHaveLength(RUNNER_COMMANDS.length)
  })

  it('defaults to the fixtures beside the CLI', () => {
    expect(defaultDeps.worldsDir).toBe(join(__dirname, 'fixtures', 'worlds'))
  })
})
