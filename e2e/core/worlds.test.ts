/**
 * @jest-environment node
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

import { readWorld } from '../stack/world'
import { makeFakeControl } from '../test/fakeControl'
import { type FakeCouch, makeFakeCouch } from '../test/fakeCouch'
import type { ControlClient } from './control'
import {
  buildWorld,
  loginIdToBase64,
  type OpenContextOptions,
  pluginIdsFor,
  readStackHarnessKey,
  verifyWorld,
  type WorldDeps,
  type WorldSpec,
  writeWorld
} from './worlds'

const base58 = baseX(
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
)
const ROOT = Buffer.from('root-login')
const ROOT_B64 = ROOT.toString('base64')
/** Sorts before ROOT_B64, so the dump lists it first. */
const CHILD_B64 = Buffer.from('child-login').toString('base64')
const SYNC_KEY = Buffer.from([0xab, 0xcd])
/** edge-sync-client's syncKeyToRepoId, worked independently: base58(sha256(sha256(key))). */
const repoId = (key: Buffer): string =>
  base58.encode(
    createHash('sha256')
      .update(createHash('sha256').update(key).digest())
      .digest()
  )
const ACCOUNT_REPO = repoId(SYNC_KEY)
const WALLET_REPO = repoId(Buffer.from([1]))
const hosts = {
  login: 'https://login.p01.example.com',
  sync: 'https://sync.p01.example.com',
  info: 'https://info.p01.example.com',
  control: 'https://control.p01.example.com'
}
const key = { apiKey: 'harnessKey', apiSecret: '0011' }

const spec: WorldSpec = {
  accounts: [
    {
      role: 'user',
      username: 'fixture-user',
      password: 'fixture-pass',
      pin: '1111',
      ipValidation: 'bypass',
      wallets: [
        { type: 'wallet:bitcoin', name: 'My Bitcoin' },
        { type: 'wallet:ethereum', name: 'My Ethereum' }
      ]
    }
  ]
}

interface FakeOptions {
  /** Wallet types whose address read fails. */
  noAddress?: string[]
  /** Wallet types that never finish creating. */
  hang?: string[]
  /** Wallet id → the name a login sees. */
  names?: Record<string, string>
  badPassword?: boolean
  /** The world's username already exists on the stack. */
  taken?: boolean
  /** An extra key whose getRawPrivateKey refuses. */
  lockedKey?: boolean
  /** Password logins meet the IP challenge, as from an unknown machine. */
  ipChallenge?: boolean
  badPin?: boolean
  /** What each createAccount is asked for. */
  asked?: object[]
  otherLogin?: boolean
}

/** A context that behaves like edge-core-js for what worlds.ts touches. */
let walletCount = 0
/** The wallets every fake context has created, as the sync server would keep them. */
let created: Record<string, { name: string; type: string }> = {}

function makeFakeContext(
  couch: FakeCouch,
  opts: FakeOptions = {}
): EdgeContext {
  function makeAccount(loginId: Buffer): any {
    return {
      rootLoginId: base58.encode(loginId),
      // Like edge-core-js, allKeys hides keys; getRawPrivateKey shows them:
      allKeys: [
        { id: 'repo', type: 'account-repo:co.airbitz.wallet', keys: {} },
        { id: 'w0', type: 'wallet:bitcoin', keys: {} },
        { id: 'legacy', type: 'wallet:old', keys: {} },
        ...(opts.lockedKey === true
          ? [{ id: 'locked', type: 'wallet:locked', keys: {} }]
          : [])
      ],
      async getRawPrivateKey(id: string) {
        if (id === 'locked') throw new Error('Not allowed')
        if (id === 'repo') return { syncKey: SYNC_KEY.toString('base64') }
        if (id === 'w0') return { syncKey: Buffer.from([1]).toString('base64') }
        return {}
      },
      async createCurrencyWallet(type: string, { name }: { name: string }) {
        if (opts.hang?.includes(type) === true)
          return await new Promise(() => {})
        const id = `wallet${++walletCount}`
        created[id] = { name, type }
        return {
          id,
          name,
          async sync() {},
          async getAddresses() {
            if (opts.noAddress?.includes(type) === true) return []
            return [
              { addressType: 'publicAddress', publicAddress: `${type}-addr` }
            ]
          }
        }
      },
      async sync() {},
      async waitForCurrencyWallet(id: string) {
        return { id, name: opts.names?.[id] ?? created[id]?.name }
      },
      async logout() {}
    }
  }

  return {
    async usernameAvailable() {
      return opts.taken !== true
    },
    async createAccount(options: object) {
      opts.asked?.push(options)
      couch.seed('login-logins', { _id: ROOT_B64, _rev: '1-a' })
      couch.seed('login-logins', {
        _id: CHILD_B64,
        _rev: '1-c',
        parentId: ROOT_B64
      })
      couch.seed('login-key-boxes', { _id: `${ROOT_B64}:2026`, _rev: '1-b' })
      couch.seed('sync_store', {
        _id: `${ACCOUNT_REPO}:Wallets.json`,
        _rev: '1-c'
      })
      couch.seed('sync_store', { _id: `${WALLET_REPO}:Name.json`, _rev: '1-d' })
      couch.seed('login-lobbies', { _id: 'lobby', _rev: '1-e' })
      return makeAccount(ROOT)
    },
    async loginWithPassword() {
      if (opts.badPassword === true) throw new Error('bad password')
      if (opts.ipChallenge === true) {
        throw Object.assign(new Error('IP challenge'), {
          name: 'OtpError',
          reason: 'ip'
        })
      }
      return makeAccount(opts.otherLogin === true ? Buffer.from('other') : ROOT)
    },
    async loginWithPIN() {
      if (opts.badPin === true) throw new Error('bad pin')
      return makeAccount(ROOT)
    },
    async close() {}
  } as unknown as EdgeContext
}

function makeWorldControl(
  couch: FakeCouch
): ControlClient & { restored: any[] } {
  const restored: any[] = []
  return {
    ...makeFakeControl({
      find: async (db, selector) => await couch.find(db, selector),
      restoreWorld: async (world, files) => {
        restored.push({ world, files })
        return { restored: {} }
      }
    }),
    restored
  }
}

let dir: string
let couch: FakeCouch
let lines: string[]
let opened: OpenContextOptions[]

function deps(
  opts: FakeOptions = {}
): WorldDeps & { control: ReturnType<typeof makeWorldControl> } {
  return {
    control: makeWorldControl(couch),
    openContext: async options => {
      opened.push(options)
      return makeFakeContext(couch, opts)
    },
    log: line => {
      lines.push(line)
    },
    scratchDir: dir,
    walletTimeoutMs: 50
  }
}

beforeEach(() => {
  jest.useRealTimers()
  dir = mkdtempSync(join(tmpdir(), 'worlds-test-'))
  couch = makeFakeCouch()
  lines = []
  opened = []
  walletCount = 0
  created = {}
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('helpers', () => {
  it('derives plugin ids and login ids', () => {
    expect(pluginIdsFor(spec.accounts)).toEqual(['bitcoin', 'ethereum'])
    expect(loginIdToBase64(base58.encode(ROOT))).toBe(ROOT_B64)
  })

  it("reads the harness pair from a stack's handle and checks its shape", () => {
    const path = join(dir, 'stack.json')
    const pair = { apiKey: 'k', apiSecret: 'ab01' }
    const cli = { apiKey: 'c', apiSecret: 'cd' }
    writeFileSync(
      path,
      JSON.stringify({ version: 3, apiKeys: { harness: pair, cli } })
    )
    expect(readStackHarnessKey(path)).toEqual(pair)
    // A handle from before stacks made their own pairs:
    writeFileSync(path, JSON.stringify({ version: 2, name: 'p01' }))
    expect(() => readStackHarnessKey(path)).toThrow(
      `${path} holds no harness key`
    )
    writeFileSync(
      path,
      JSON.stringify({ apiKeys: { harness: { apiSecret: 'ab' } } })
    )
    expect(() => readStackHarnessKey(path)).toThrow(
      'apiKeys.harness.apiKey is missing'
    )
    writeFileSync(
      path,
      JSON.stringify({ apiKeys: { harness: { apiKey: 'k', apiSecret: 'AB' } } })
    )
    expect(() => readStackHarnessKey(path)).toThrow(
      'apiKeys.harness.apiSecret must be lowercase hex'
    )
  })
})

describe('buildWorld', () => {
  it('creates the accounts and dumps only what they own', async () => {
    const files = await buildWorld('tiny', spec, key, hosts, deps())
    expect(opened).toEqual([
      {
        hosts,
        key,
        pluginIds: ['bitcoin', 'ethereum'],
        path: join(dir, 'build-tiny'),
        log: expect.any(Function)
      }
    ])
    const [account] = files.accounts.accounts
    expect(account).toEqual({
      role: 'user',
      username: 'fixture-user',
      password: 'fixture-pass',
      pin: '1111',
      ipValidation: 'bypass',
      loginId: ROOT_B64,
      loginIds: [ROOT_B64, CHILD_B64],
      repos: [ACCOUNT_REPO, WALLET_REPO].sort(),
      wallets: [
        {
          name: 'My Bitcoin',
          type: 'wallet:bitcoin',
          id: 'wallet1',
          receiveAddress: 'wallet:bitcoin-addr'
        },
        {
          name: 'My Ethereum',
          type: 'wallet:ethereum',
          id: 'wallet2',
          receiveAddress: 'wallet:ethereum-addr'
        }
      ]
    })
    expect(Object.keys(files.couch)).toEqual([
      'login-logins',
      'login-key-boxes',
      'sync_store'
    ])
    expect(files.couch.sync_store.map(doc => doc._id)).toEqual([
      ...[`${ACCOUNT_REPO}:Wallets.json`, `${WALLET_REPO}:Name.json`].sort()
    ])

    writeWorld(join(dir, 'tiny'), files)
    expect(readWorld(dir, 'tiny')).toEqual(files)
    expect(
      readFileSync(join(dir, 'tiny', 'couch', 'login-logins.jsonl'), 'utf8')
    ).toBe(
      `{"_id":"${CHILD_B64}","_rev":"1-c","parentId":"${ROOT_B64}"}\n` +
        `{"_id":"${ROOT_B64}","_rev":"1-a"}\n`
    )
  })

  it('keeps a wallet whose address cannot be read, and says so', async () => {
    const files = await buildWorld(
      'tiny',
      spec,
      key,
      hosts,
      deps({ noAddress: ['wallet:ethereum'] })
    )
    const eth = files.accounts.accounts[0].wallets[1]
    expect(eth).toEqual({
      name: 'My Ethereum',
      type: 'wallet:ethereum',
      id: 'wallet2'
    })
    expect(
      lines.some(line => line.includes('My Ethereum has no receive address'))
    ).toBe(true)
  })

  it('fails the build when a key cannot be read', async () => {
    await expect(
      buildWorld('tiny', spec, key, hosts, deps({ lockedKey: true }))
    ).rejects.toThrow(
      'Reading the keys of wallet:locked locked: Error: Not allowed'
    )
  })

  it('refuses to build over an account the stack already has', async () => {
    await expect(
      buildWorld('tiny', spec, key, hosts, deps({ taken: true }))
    ).rejects.toThrow(
      'world tiny: fixture-user already exists on this stack; build on a fresh stack'
    )
  })

  it('gives up on a wallet that never appears', async () => {
    await expect(
      buildWorld('tiny', spec, key, hosts, deps({ hang: ['wallet:ethereum'] }))
    ).rejects.toThrow('Creating wallet:ethereum took longer than 0.05s')
  })
})

describe('verifyWorld', () => {
  async function built(): Promise<ReturnType<typeof readWorld>> {
    return await buildWorld('tiny', spec, key, hosts, deps())
  }

  it('restores inline and passes a world as built', async () => {
    const files = await built()
    const d = deps()
    const report = await verifyWorld('tiny', files, key, hosts, d)
    expect(report).toEqual({ world: 'tiny', ok: true, problems: [] })
    expect(d.control.restored).toEqual([{ world: 'tiny', files }])
    expect(opened[1].path).toBe(join(dir, 'verify-tiny'))
  })

  it('builds and verifies an account with no PIN by its password alone', async () => {
    const { pin, ...noPin } = spec.accounts[0]
    const asked: object[] = []
    const files = await buildWorld(
      'tiny',
      { accounts: [noPin] },
      key,
      hosts,
      deps({ asked })
    )
    expect(asked).toEqual([
      { username: 'fixture-user', password: 'fixture-pass' }
    ])
    expect(files.accounts.accounts[0]).not.toHaveProperty('pin')
    // A PIN login would fail, and is not tried:
    const report = await verifyWorld(
      'tiny',
      files,
      key,
      hosts,
      deps({ badPin: true })
    )
    expect(report).toEqual({ world: 'tiny', ok: true, problems: [] })
  })

  it('reports a renamed wallet, another login, and a bad PIN', async () => {
    const files = await built()
    const report = await verifyWorld(
      'tiny',
      files,
      key,
      hosts,
      deps({ names: { wallet1: 'Renamed' }, otherLogin: true, badPin: true })
    )
    expect(report.ok).toBe(false)
    expect(report.problems).toEqual([
      'tiny/user: signed in to another login id',
      'tiny/user: wallet wallet1 is named Renamed',
      'tiny/user: PIN login failed: Error: bad pin'
    ])
  })

  it('passes an enforce account that meets the IP challenge, and only that', async () => {
    const files = await built()
    const enforcing = {
      ...files,
      accounts: {
        ...files.accounts,
        accounts: files.accounts.accounts.map(a => ({
          ...a,
          ipValidation: 'enforce' as const
        }))
      }
    }
    const report = await verifyWorld(
      'tiny',
      enforcing,
      key,
      hosts,
      deps({ ipChallenge: true })
    )
    expect(report).toEqual({ world: 'tiny', ok: true, problems: [] })
    expect(lines).toContain(
      'world tiny: user met the IP challenge, as enforce asks'
    )
    // A bypass account must not meet it:
    const bypassing = await verifyWorld(
      'tiny',
      files,
      key,
      hosts,
      deps({ ipChallenge: true })
    )
    expect(bypassing.problems).toEqual([
      'tiny/user: password login failed: OtpError: IP challenge'
    ])
  })

  it('reports a failed password login and a wallet that will not load', async () => {
    const files = await built()
    const failed = await verifyWorld(
      'tiny',
      files,
      key,
      hosts,
      deps({ badPassword: true })
    )
    expect(failed.problems).toEqual([
      'tiny/user: password login failed: Error: bad password'
    ])

    const d = deps()
    const context = makeFakeContext(couch)
    const slow = context.loginWithPassword
    d.openContext = async () =>
      ({
        ...context,
        loginWithPassword: async (...args: any[]) => ({
          ...(await (slow as any)(...args)),
          waitForCurrencyWallet: async () => await new Promise(() => {})
        })
      } as unknown as EdgeContext)
    const hung = await verifyWorld('tiny', files, key, hosts, d)
    expect(hung.problems[0]).toBe(
      'tiny/user: Error: Loading My Bitcoin took longer than 0.05s'
    )
  })
})
