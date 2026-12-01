/**
 * @jest-environment node
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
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

import { type CliDeps, defaultDeps, main, parseArgs } from './cli'

const base58 = baseX(
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
)
const ROOT = Buffer.from('cli-root')
const pair = { apiKey: 'k', apiSecret: 'ab' }
const stack = {
  name: 'p01',
  hosts: {
    login: 'https://login.p01.example.com',
    sync: 'https://sync.p01.example.com',
    info: 'https://info.p01.example.com',
    control: 'https://control.p01.example.com'
  },
  control: { url: 'https://control.p01.example.com', token: 'tok' },
  commits: {}
}

function fakeAccount(): any {
  return {
    rootLoginId: base58.encode(ROOT),
    allKeys: [],
    getRawPrivateKey: async () => ({}),
    sync: async () => {},
    createCurrencyWallet: async (type: string, { name }: { name: string }) => ({
      id: 'w1',
      name,
      sync: async () => {},
      getAddresses: async () => [{ publicAddress: 'addr' }]
    }),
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

beforeEach(() => {
  jest.useRealTimers()
  dir = mkdtempSync(join(tmpdir(), 'cli-test-'))
  lines = []
  paths = []
  mkdirSync(join(dir, 'worlds', 'tiny'), { recursive: true })
  writeFileSync(join(dir, 'stack.json'), JSON.stringify(stack))
  writeFileSync(
    join(dir, 'apiKeys.json'),
    JSON.stringify({ app: pair, harness: pair, cli: pair })
  )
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
    apiKeysPath: join(dir, 'apiKeys.json'),
    openContext: async opts => {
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
    })
  }
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('parseArgs', () => {
  it('splits flags from positionals', () => {
    expect(parseArgs(['world', 'build', 'x', '--stack', 'f'])).toEqual({
      args: ['world', 'build', 'x'],
      flags: { stack: 'f' }
    })
    expect(() => parseArgs(['--stack'])).toThrow('--stack needs a value')
    expect(() => parseArgs(['--stack', '--other'])).toThrow(
      '--stack needs a value'
    )
  })
})

describe('main', () => {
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

  it('defaults to the fixtures beside the CLI', () => {
    expect(defaultDeps.worldsDir).toBe(join(__dirname, 'fixtures', 'worlds'))
    expect(defaultDeps.apiKeysPath).toBe(
      join(__dirname, 'fixtures', 'stack', 'apiKeys.json')
    )
  })
})
