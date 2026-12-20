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

import { restoreWorld } from '../stack/routes'
import { asWorldFiles, readWorld } from '../stack/world'
import { makeFakeControl } from '../test/fakeControl'
import { type FakeCouch, makeFakeCouch } from '../test/fakeCouch'
import { settingsFixture } from '../test/settingsFixture'
import type { ControlClient } from './control'
import {
  buildWorld,
  loginIdToBase64,
  type OpenContextOptions,
  pluginIdsFor,
  readStackHarnessKey,
  verifyWorld,
  withoutCredentials,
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
  /** Wallet type → what its address read throws. */
  addressError?: Record<string, Error>
  /** Wallet types that never finish creating. */
  hang?: string[]
  /** Wallet id → the name a login sees. */
  names?: Record<string, string>
  /** Wallet id → what its key says of it. */
  states?: Record<string, { archived?: boolean; deleted?: boolean }>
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
  /** Logouts and the context's close never answer. */
  hangEnd?: boolean
}

/** A context that behaves like edge-core-js for what worlds.ts touches. */
let walletCount = 0
/** The wallets every fake context has created, as the sync server would keep them. */
let created: Record<string, { name: string; type: string }> = {}

function makeFakeContext(
  couch: FakeCouch,
  opts: FakeOptions = {}
): EdgeContext {
  const walletKeys = (): any[] =>
    Object.entries(created).map(([id, { type }]) => ({
      id,
      type,
      keys: {},
      ...opts.states?.[id]
    }))

  function makeWallet(id: string): any {
    const { name, type } = created[id]
    return {
      id,
      name: opts.names?.[id] ?? name,
      type,
      async sync() {},
      async getAddresses() {
        const error = opts.addressError?.[type]
        if (error != null) throw error
        if (opts.noAddress?.includes(type) === true) return []
        return [{ addressType: 'publicAddress', publicAddress: `${type}-addr` }]
      }
    }
  }

  function makeAccount(loginId: Buffer): any {
    return {
      rootLoginId: base58.encode(loginId),
      // Like edge-core-js, allKeys hides keys; getRawPrivateKey shows them:
      get allKeys() {
        return [
          { id: 'repo', type: 'account-repo:co.airbitz.wallet', keys: {} },
          { id: 'legacy', type: 'repo:old', keys: {} },
          ...(opts.lockedKey === true
            ? [{ id: 'locked', type: 'repo:locked', keys: {} }]
            : []),
          ...walletKeys()
        ]
      },
      get currencyWallets() {
        return Object.fromEntries(
          walletKeys().map(({ id }) => [id, makeWallet(id)])
        )
      },
      currencyWalletErrors: {},
      async waitForAllWallets() {},
      async getRawPrivateKey(id: string) {
        if (id === 'locked') throw new Error('Not allowed')
        if (id === 'repo') return { syncKey: SYNC_KEY.toString('base64') }
        if (id === 'legacy') return {}
        return { syncKey: Buffer.from([1]).toString('base64') }
      },
      async createCurrencyWallet(type: string, { name }: { name: string }) {
        if (opts.hang?.includes(type) === true)
          return await new Promise(() => {})
        const id = `wallet${++walletCount}`
        created[id] = { name, type }
        return makeWallet(id)
      },
      async sync() {},
      async waitForCurrencyWallet(id: string) {
        return { id, name: opts.names?.[id] ?? created[id]?.name }
      },
      async logout() {
        if (opts.hangEnd === true) await new Promise(() => {})
      }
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
    async close() {
      if (opts.hangEnd === true) await new Promise(() => {})
    }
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

  it('says so and goes on when the logout or the close never answers', async () => {
    const files = await buildWorld(
      'tiny',
      spec,
      key,
      hosts,
      deps({ hangEnd: true })
    )
    expect(files.accounts.accounts).toHaveLength(1)
    expect(lines).toEqual(
      expect.arrayContaining([
        "world tiny: user's sign-out took longer than 0.05s",
        'world tiny: closing edge-core-js took longer than 0.05s'
      ])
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

  it("says why an address cannot be read by the error's kind and code, never its text", async () => {
    const address = '0x00000000000000000000000000000000000000B2'
    const cases: Array<[Error, string]> = [
      [new Error(`no balance at ${address}`), 'Error'],
      [
        Object.assign(new Error(`getaddrinfo ENOTFOUND ${address}`), {
          code: 'ENOTFOUND'
        }),
        'Error (ENOTFOUND)'
      ],
      [
        Object.assign(new TypeError(`fetch failed for ${address}`), {
          cause: { code: 'ECONNRESET' }
        }),
        'TypeError (ECONNRESET)'
      ],
      // A code that is not a code alone may quote anything:
      [Object.assign(new Error('bad'), { code: address }), 'Error']
    ]
    for (const [error, kind] of cases) {
      // A stack of its own for each:
      couch = makeFakeCouch()
      created = {}
      walletCount = 0
      lines = []
      await buildWorld(
        'tiny',
        spec,
        key,
        hosts,
        deps({ addressError: { 'wallet:ethereum': error } })
      )
      const said = lines.filter(line => line.includes('has no receive address'))
      expect(said).toEqual([
        `world tiny: My Ethereum has no receive address: ${kind}`
      ])
      expect(lines.join('\n')).not.toContain(address)
    }
  })

  it('fails the build when a key cannot be read', async () => {
    await expect(
      buildWorld('tiny', spec, key, hosts, deps({ lockedKey: true }))
    ).rejects.toThrow(
      'Reading the keys of repo:locked locked: Error: Not allowed'
    )
  })

  it('refuses to build over an account the stack already has', async () => {
    await expect(
      buildWorld('tiny', spec, key, hosts, deps({ taken: true }))
    ).rejects.toThrow(
      'world tiny: fixture-user already exists on this stack; build on a fresh stack'
    )
  })

  it('refuses a stack account with an archived wallet or one no world declares', async () => {
    await expect(
      buildWorld(
        'tiny',
        spec,
        key,
        hosts,
        deps({ states: { wallet1: { archived: true } } })
      )
    ).rejects.toThrow(
      'user has an archived wallet:bitcoin wallet, which the app can restore'
    )
    created = { old: { name: 'Private name', type: 'wallet:dogecoin' } }
    const refused = buildWorld('tiny', spec, key, hosts, deps())
    await expect(refused).rejects.toMatchObject({ name: 'WorldRefusal' })
    await expect(refused).rejects.toThrow(/active wallet:dogecoin$/)
    await expect(refused).rejects.not.toThrow(/Private name/)
  })

  it('tells its caller of each wallet, and hands core its log', async () => {
    const seen: string[] = []
    const onLog = (): void => {}
    await buildWorld('tiny', spec, key, hosts, {
      ...deps(),
      onLog,
      onWallet: wallet => {
        seen.push(wallet.id)
      }
    })
    expect(seen).toEqual(['wallet1', 'wallet2'])
    expect(opened[0].onLog).toBe(onLog)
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

  it('says so and goes on when a logout or the close never answers', async () => {
    const files = await built()
    const report = await verifyWorld(
      'tiny',
      files,
      key,
      hosts,
      deps({ hangEnd: true })
    )
    expect(report).toEqual({ world: 'tiny', ok: true, problems: [] })
    expect(lines).toEqual(
      expect.arrayContaining([
        "world tiny: user's sign-out took longer than 0.05s",
        "world tiny: user's PIN sign-out took longer than 0.05s",
        'world tiny: closing edge-core-js took longer than 0.05s'
      ])
    )
  })

  it('restores inline and passes a world as built', async () => {
    const files = await built()
    const d = deps()
    const report = await verifyWorld('tiny', files, key, hosts, d)
    expect(report).toEqual({ world: 'tiny', ok: true, problems: [] })
    expect(d.control.restored).toEqual([{ world: 'tiny', files }])

    // A secret world's credentials are not for the stack:
    const secret = {
      ...files,
      accounts: { ...files.accounts, world: 'secret-tiny' }
    }
    const quiet = deps()
    expect(
      (await verifyWorld('secret-tiny', secret, key, hosts, quiet)).ok
    ).toBe(true)
    const sent = JSON.stringify(quiet.control.restored)
    expect(sent).toContain(ROOT_B64)
    expect(sent).not.toMatch(/fixture-user|fixture-pass|1111|-addr/)
    expect(opened[1].path).toBe(join(dir, 'verify-tiny'))
  })

  it('leaves the stack all it needs to restore the documents', async () => {
    const files = await built()
    const { accounts } = files.accounts
    const held = { ...accounts[0].wallets[0], nonce: 123456 }
    const secret = {
      ...files,
      accounts: {
        world: 'secret-tiny',
        capturedAt: '2026-12-20T10:00:00.000Z',
        accounts: [{ ...accounts[0], wallets: [held] }]
      }
    }
    const bare = withoutCredentials(secret)
    expect(asWorldFiles(bare, 'secret-tiny')).toEqual(bare)
    expect(bare.accounts.accounts[0].wallets).toEqual([])
    expect(JSON.stringify(bare)).not.toMatch(
      /fixture-user|fixture-pass|1111|-addr|123456/
    )

    const other = makeFakeCouch()
    other.seed('login-settings', { ...settingsFixture(), _rev: '1-first' })
    const body = { world: 'secret-tiny', files: bare }
    const answer = await restoreWorld({ couch: other } as any, body)
    expect(answer.status).toBe(200)
    for (const [db, docs] of Object.entries(files.couch)) {
      const revs = async (fake: FakeCouch): Promise<unknown> =>
        (await fake.find(db, {})).map(({ _id, _rev }) => [_id, _rev])
      const before = makeFakeCouch()
      for (const doc of docs) before.seed(db, doc)
      expect(await revs(other)).toEqual(await revs(before))
    }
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
