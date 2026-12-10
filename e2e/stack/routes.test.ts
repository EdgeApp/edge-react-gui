/**
 * @jest-environment node
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

import { type FakeCouch, makeFakeCouch } from '../test/fakeCouch'
import type { StackConfig } from './config'
import type { CouchDoc } from './couch'
import {
  type ControlDeps,
  couchFind,
  createApiKey,
  deleteApiKey,
  health,
  restoreWorld,
  serverLog,
  UnitsNotReady
} from './routes'
import { stringifyJsonl, type WorldAccounts } from './world'

const LOGIN_ID = 'bG9naW4taWQtb25l'
const CHILD_ID = 'Y2hpbGQtbG9naW4='
const REPO = 'aa11bb22'

const accounts: WorldAccounts = {
  world: 'tiny',
  accounts: [
    {
      role: 'user',
      username: 'fixture-user',
      password: 'fixture-pass',
      pin: '1111',
      ipValidation: 'bypass',
      loginId: LOGIN_ID,
      loginIds: [LOGIN_ID],
      repos: [REPO],
      wallets: [{ name: 'My Bitcoin', type: 'wallet:bitcoin', id: 'w1' }]
    },
    {
      role: 'strict',
      username: 'fixture-strict',
      password: 'fixture-pass',
      pin: '2222',
      ipValidation: 'enforce',
      loginId: 'c3RyaWN0',
      loginIds: ['c3RyaWN0'],
      repos: [],
      wallets: []
    }
  ]
}

const committed: Record<string, CouchDoc[]> = {
  'login-logins': [
    { _id: LOGIN_ID, _rev: '1-aaa', appId: '', username: { userId: 'u' } }
  ],
  'login-key-boxes': [
    { _id: `${LOGIN_ID}:2026-01-01`, _rev: '1-bbb', box: 'committed' }
  ],
  sync_store: [{ _id: `${REPO}:Wallets/w1.json`, _rev: '1-ccc', box: 'w1' }]
}

let dir: string
let couch: FakeCouch
let deps: ControlDeps
let restarted: string[]

function writeWorldDir(name: string, couchFiles = committed): void {
  const worldDir = join(dir, 'worlds', name)
  mkdirSync(join(worldDir, 'couch'), { recursive: true })
  writeFileSync(join(worldDir, 'accounts.json'), JSON.stringify(accounts))
  for (const [db, docs] of Object.entries(couchFiles)) {
    writeFileSync(join(worldDir, 'couch', `${db}.jsonl`), stringifyJsonl(docs))
  }
}

beforeEach(() => {
  jest.useRealTimers()
  dir = mkdtempSync(join(tmpdir(), 'routes-test-'))
  couch = makeFakeCouch()
  restarted = []
  const config: StackConfig = {
    port: 8090,
    token: 'test-token',
    couchUrl: 'http://127.0.0.1:5984',
    worldsDir: join(dir, 'worlds'),
    units: [
      {
        name: 'login',
        unit: 'edge-login',
        port: 8010,
        logFile: join(dir, 'login.log'),
        commitFile: join(dir, 'login.commit')
      },
      { name: 'sync', unit: 'edge-sync', logFile: join(dir, 'sync.log') },
      { name: 'info', unit: 'edge-info', logFile: join(dir, 'info.log') }
    ],
    accessLog: join(dir, 'access.log')
  }
  deps = {
    config,
    couch,
    unitState: async unit => (unit === 'edge-sync' ? 'failed' : 'active'),
    restartUnit: async unit => {
      restarted.push(unit)
    },
    probe: async () => true,
    sleep: async () => {}
  }
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('health', () => {
  it('reports each unit with its commit', async () => {
    writeFileSync(join(dir, 'login.commit'), 'abc123\n')
    const reply = await health(deps)
    expect(reply.status).toBe(200)
    expect(reply.body).toEqual({
      active: false,
      units: {
        login: {
          unit: 'edge-login',
          state: 'active',
          ready: true,
          commit: 'abc123'
        },
        sync: {
          unit: 'edge-sync',
          state: 'failed',
          ready: false,
          commit: undefined
        },
        info: {
          unit: 'edge-info',
          state: 'active',
          ready: true,
          commit: undefined
        }
      }
    })
  })

  it('is active when every unit is, and survives a failed lookup', async () => {
    deps.unitState = async unit => {
      if (unit === 'edge-info') throw new Error('no systemd')
      return 'active'
    }
    const body = (await health(deps)).body as { active: boolean; units: any }
    expect(body.units.info.state).toBe('unknown')
    deps.unitState = async () => 'active'
    expect(((await health(deps)).body as { active: boolean }).active).toBe(true)
  })

  it('is not ready while an active unit does not answer on its port', async () => {
    deps.unitState = async () => 'active'
    const probed: number[] = []
    deps.probe = async port => {
      probed.push(port)
      return false
    }
    const body = (await health(deps)).body as { active: boolean; units: any }
    expect(body.active).toBe(false)
    expect(body.units.login).toMatchObject({ state: 'active', ready: false })
    expect(body.units.info.ready).toBe(true)
    expect(probed).toEqual([8010])
    deps.probe = async () => {
      throw new Error('refused')
    }
    expect(((await health(deps)).body as any).units.login.ready).toBe(false)
  })
})

describe('restarts wait for the servers to answer', () => {
  const pair = { apiKey: 'e2eKeyTwo', apiSecret: '0a0b' }

  it('replies once a restarted unit answers again', async () => {
    deps.unitState = async () => 'active'
    let tries = 0
    deps.probe = async () => ++tries > 3
    await createApiKey(deps, pair)
    tries = 0
    const reply = await deleteApiKey(deps, 'e2eKeyTwo')
    expect(reply.status).toBe(200)
    expect(tries).toBe(4)
  })

  it('throws UnitsNotReady when one never answers', async () => {
    deps.unitState = async () => 'active'
    deps.probe = async () => false
    deps.readyTimeoutMs = 0
    await createApiKey(deps, pair)
    await expect(deleteApiKey(deps, 'e2eKeyTwo')).rejects.toThrow(
      new UnitsNotReady('login did not answer within 0s of a restart')
    )
  })

  it('waits with real timers when no sleep is given', async () => {
    deps.unitState = async () => 'active'
    let tries = 0
    deps.probe = async () => ++tries > 1
    deps.sleep = undefined
    await createApiKey(deps, pair)
    expect((await deleteApiKey(deps, 'e2eKeyTwo')).status).toBe(200)
  })
})

describe('restoreWorld', () => {
  it('refuses a bad or missing world', async () => {
    expect((await restoreWorld(deps, { world: '../etc' })).status).toBe(400)
    expect((await restoreWorld(deps, {})).status).toBe(400)
    expect((await restoreWorld(deps, { world: 'absent' })).status).toBe(400)
  })

  it('leaves the world exactly as committed', async () => {
    writeWorldDir('tiny')
    // The world as a scenario left it: edited, conflicted, and grown.
    couch.seed('login-logins', { _id: LOGIN_ID, _rev: '3-new', appId: 'x' })
    couch.seed('login-logins', {
      _id: LOGIN_ID,
      _rev: '2-conflict',
      appId: 'y'
    })
    couch.seed('login-logins', {
      _id: CHILD_ID,
      _rev: '1-child',
      parentId: LOGIN_ID
    })
    couch.seed('login-key-boxes', {
      _id: `${LOGIN_ID}:2026-02-02`,
      _rev: '1-x'
    })
    couch.seed('sync_store', { _id: `${REPO}:Wallets/new.json`, _rev: '1-y' })
    couch.seed('sync_store', { _id: 'ff00:Other.json', _rev: '1-z' })

    const reply = await restoreWorld(deps, { world: 'tiny' })
    expect(reply.status).toBe(200)
    expect(reply.body).toEqual({
      world: 'tiny',
      restored: { 'login-logins': 1, 'login-key-boxes': 1, sync_store: 1 },
      ipValidationBypass: [LOGIN_ID]
    })

    expect(couch.dbs.get('login-logins')?.get(LOGIN_ID)).toEqual([
      committed['login-logins'][0]
    ])
    expect(couch.winner('login-logins', CHILD_ID)).toBeUndefined()
    expect(couch.winner('login-key-boxes', `${LOGIN_ID}:2026-02-02`)).toBe(
      undefined
    )
    expect(couch.winner('sync_store', `${REPO}:Wallets/new.json`)).toBe(
      undefined
    )
    // Another account's repository is not the world's to touch:
    expect(couch.winner('sync_store', 'ff00:Other.json')).toBeDefined()
    expect(couch.purged).toContain(`login-logins/${LOGIN_ID}@2-conflict`)
  })

  it('merges bypass ids into the live settings, once', async () => {
    writeWorldDir('tiny')
    couch.seed('login-settings', {
      _id: 'settings',
      _rev: '1-s',
      ipApiKey: 'kept',
      ipValidationBypass: ['b3RoZXI= # someone else']
    })
    await restoreWorld(deps, { world: 'tiny' })
    await restoreWorld(deps, { world: 'tiny' })
    const settings = couch.winner('login-settings', 'settings')
    expect(settings?.ipApiKey).toBe('kept')
    expect(settings?.ipValidationBypass).toEqual([
      'b3RoZXI= # someone else',
      `${LOGIN_ID} # e2e tiny/user`
    ])
  })

  it('creates the settings document when the stack has none', async () => {
    writeWorldDir('tiny', {})
    await restoreWorld(deps, { world: 'tiny' })
    expect(
      couch.winner('login-settings', 'settings')?.ipValidationBypass
    ).toEqual([`${LOGIN_ID} # e2e tiny/user`])
  })

  it('restores inline files and refuses a database no world may write', async () => {
    const files = { accounts, couch: committed }
    const reply = await restoreWorld(deps, { world: 'inline', files })
    expect(reply.status).toBe(200)
    expect(couch.winner('sync_store', `${REPO}:Wallets/w1.json`)?._rev).toBe(
      '1-ccc'
    )

    const bad = await restoreWorld(deps, {
      world: 'inline',
      files: { accounts, couch: { 'login-settings': [] } }
    })
    expect(bad).toEqual({
      status: 400,
      body: { error: 'World inline writes login-settings, which no world may' }
    })
  })

  it('purges more than CouchDB takes in one request', async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({
      _id: `${REPO}:Files/${String(i).padStart(3, '0')}.json`,
      _rev: '1-many'
    }))
    for (let i = 0; i < 120; ++i) {
      couch.seed('sync_store', {
        _id: `${REPO}:Later/${String(i).padStart(3, '0')}.json`,
        _rev: '1-later'
      })
    }
    const files = { accounts, couch: { ...committed, sync_store: many } }
    await restoreWorld(deps, { world: 'big', files })
    // Twice, so every committed document is purged as well:
    const reply = await restoreWorld(deps, { world: 'big', files })
    expect(reply.status).toBe(200)
    const left = await couch.find('sync_store', {})
    expect(left.map(doc => doc._rev)).toEqual(many.map(() => '1-many'))
  })

  it('takes an enforce account off the bypass list an earlier restore left', async () => {
    couch.seed('login-settings', {
      _id: 'settings',
      _rev: '1-s',
      ipValidationBypass: [`${LOGIN_ID} # e2e tiny/user`, 'b3RoZXI=']
    })
    const user = { ...accounts.accounts[0], ipValidation: 'enforce' as const }
    await restoreWorld(deps, {
      world: 'strict',
      files: { accounts: { world: 'strict', accounts: [user] } }
    })
    expect(
      couch.winner('login-settings', 'settings')?.ipValidationBypass
    ).toEqual(['b3RoZXI='])
  })

  it('purges the login an earlier build made for the same username', async () => {
    writeWorldDir('tiny')
    couch.seed('login-logins', {
      _id: 'b2xkLWxvZ2lu',
      _rev: '1-old',
      username: { userId: 'u' }
    })
    couch.seed('login-key-boxes', { _id: 'b2xkLWxvZ2lu:2026', _rev: '1-old' })
    couch.seed('login-logins', {
      _id: 'c29tZW9uZQ==',
      _rev: '1-other',
      username: { userId: 'v' }
    })
    await restoreWorld(deps, { world: 'tiny' })
    expect(couch.winner('login-logins', 'b2xkLWxvZ2lu')).toBeUndefined()
    expect(couch.winner('login-key-boxes', 'b2xkLWxvZ2lu:2026')).toBeUndefined()
    expect(couch.winner('login-logins', 'c29tZW9uZQ==')).toBeDefined()
    expect(couch.winner('login-logins', LOGIN_ID)?._rev).toBe('1-aaa')
  })

  it('refuses a document with no _rev before purging anything', async () => {
    couch.seed('sync_store', { _id: `${REPO}:Wallets/w1.json`, _rev: '5-live' })
    const reply = await restoreWorld(deps, {
      world: 'norev',
      files: {
        accounts,
        couch: { sync_store: [{ _id: `${REPO}:Wallets/w1.json` }] }
      }
    })
    expect(reply.status).toBe(400)
    expect(couch.winner('sync_store', `${REPO}:Wallets/w1.json`)?._rev).toBe(
      '5-live'
    )
  })

  it('names the field of a malformed inline account', async () => {
    const bad = { ...accounts.accounts[0], repos: 'aa' }
    const reply = await restoreWorld(deps, {
      world: 'bad',
      files: { accounts: { world: 'bad', accounts: [bad] } }
    })
    expect(reply).toEqual({
      status: 400,
      body: { error: 'World bad accounts[0].repos must list strings' }
    })
    const noRole = { ...accounts.accounts[0], role: '' }
    expect(
      (
        await restoreWorld(deps, {
          world: 'bad',
          files: { accounts: { world: 'bad', accounts: [noRole] } }
        })
      ).body
    ).toEqual({
      error: 'World bad accounts[0].role must be a non-empty string'
    })
    const noWallets = { ...accounts.accounts[0], wallets: [{ name: 'x' }] }
    expect(
      (
        await restoreWorld(deps, {
          world: 'bad',
          files: { accounts: { world: 'bad', accounts: [noWallets] } }
        })
      ).body
    ).toEqual({
      error: 'World bad accounts[0].wallets must list { name, type, id }'
    })
    const odd = { ...accounts.accounts[0], ipValidation: 'sometimes' }
    expect(
      (
        await restoreWorld(deps, {
          world: 'bad',
          files: { accounts: { world: 'bad', accounts: [odd] } }
        })
      ).body
    ).toEqual({
      error: 'World bad accounts[0].ipValidation must be bypass or enforce'
    })
  })

  it('skips the settings when no account bypasses', async () => {
    const strict = { ...accounts, accounts: [accounts.accounts[1]] }
    await restoreWorld(deps, { world: 'strict', files: { accounts: strict } })
    expect(couch.winner('login-settings', 'settings')).toBeUndefined()
  })
})

describe('couchFind', () => {
  it('checks its body', async () => {
    expect((await couchFind(deps, { selector: {} })).status).toBe(400)
    expect((await couchFind(deps, { db: 'x' })).status).toBe(400)
    expect(
      (await couchFind(deps, { db: 'x', selector: {}, fields: [1] })).status
    ).toBe(400)
  })

  it('returns every match', async () => {
    couch.seed('sync_store', { _id: 'a:1', _rev: '1-a' })
    couch.seed('sync_store', { _id: 'b:1', _rev: '1-b' })
    const reply = await couchFind(deps, {
      db: 'sync_store',
      selector: { _id: { $gt: 'a:', $lt: 'a:\ufff0' } },
      fields: ['_id']
    })
    expect(reply).toEqual({ status: 200, body: { docs: [{ _id: 'a:1' }] } })
  })
})

describe('API keys', () => {
  const pair = { apiKey: 'e2eKeyOne', apiSecret: '00ff10' }

  it('checks the pair', async () => {
    expect((await createApiKey(deps, { apiSecret: '00' })).status).toBe(400)
    expect(
      (await createApiKey(deps, { apiKey: 'has space', apiSecret: '00' }))
        .status
    ).toBe(400)
    expect(
      (await createApiKey(deps, { apiKey: 'k', apiSecret: 'ABC' })).status
    ).toBe(400)
    expect(
      (await createApiKey(deps, { apiKey: 'k', apiSecret: '00'.repeat(33) }))
        .status
    ).toBe(400)
    expect((await createApiKey(deps, { ...pair, appId: '' })).status).toBe(400)
  })

  it('writes the login user and the app info row, and deletes both', async () => {
    couch.seed('info_keys', {
      _id: 'edge',
      _rev: '1-i',
      apiKeys: { prod: { type: 'hmac', key: 'p', secret: 'cA==' } },
      layers: [{ apiKeys: ['prod'], keys: { A: '1' } }]
    })
    const reply = await createApiKey(deps, {
      ...pair,
      flags: { hasIpValidation: false }
    })
    expect(reply.status).toBe(200)
    expect((reply.body as { restarted: string[] }).restarted).toEqual(['info'])
    expect(restarted).toEqual(['edge-info'])
    const user = couch.winner('login-api-keys', 'e2e-e2eKeyOne')
    expect(user).toMatchObject({
      hasIpValidation: false,
      skipCreationChallenge: false,
      skipLoginChallenge: false,
      apiKeys: { e2eKeyOne: { type: 'hmac', secret: 'AP8Q', enabled: true } }
    })
    const info = couch.winner('info_keys', 'edge')
    expect(info?.apiKeys).toMatchObject({
      prod: { key: 'p' },
      'e2e-e2eKeyOne': { type: 'hmac', key: 'e2eKeyOne', secret: 'AP8Q' }
    })
    expect(info?.layers).toEqual([
      { apiKeys: ['prod'], keys: { A: '1' } },
      { comment: 'e2e-e2eKeyOne', apiKeys: ['e2e-e2eKeyOne'], keys: {} }
    ])

    // Registering it again replaces it rather than adding a second layer:
    await createApiKey(deps, pair)
    expect(couch.winner('info_keys', 'edge')?.layers).toHaveLength(2)
    expect(
      couch.winner('login-api-keys', 'e2e-e2eKeyOne')?.hasIpValidation
    ).toBe(true)

    const deleted = await deleteApiKey(deps, 'e2eKeyOne')
    expect(deleted).toEqual({
      status: 200,
      body: { apiKey: 'e2eKeyOne', deleted: true, restarted: ['login', 'info'] }
    })
    // Registering the key again restarts login too:
    expect(restarted).toEqual([
      'edge-info',
      'edge-login',
      'edge-info',
      'edge-login',
      'edge-info'
    ])
    expect(couch.winner('login-api-keys', 'e2e-e2eKeyOne')).toBeUndefined()
    expect(couch.winner('info_keys', 'edge')?.layers).toEqual([
      { apiKeys: ['prod'], keys: { A: '1' } }
    ])
  })

  it('restarts login too when a key is registered again', async () => {
    await createApiKey(deps, pair)
    const again = await createApiKey(deps, {
      ...pair,
      flags: { hasIpValidation: false }
    })
    expect((again.body as { restarted: string[] }).restarted).toEqual([
      'login',
      'info'
    ])
    expect(restarted).toEqual(['edge-info', 'edge-login', 'edge-info'])
  })

  it('leaves every other layer alone', async () => {
    couch.seed('info_keys', {
      _id: 'edge',
      _rev: '1-i',
      apiKeys: {},
      layers: [
        { comment: 'floor', keys: { A: '1' } },
        { comment: 'empty list', apiKeys: [], keys: {} },
        { comment: 'shared', apiKeys: ['e2e-e2eKeyOne', 'prod'], keys: {} }
      ]
    })
    await createApiKey(deps, pair)
    await deleteApiKey(deps, 'e2eKeyOne')
    expect(couch.winner('info_keys', 'edge')?.layers).toEqual([
      { comment: 'floor', keys: { A: '1' } },
      { comment: 'empty list', apiKeys: [], keys: {} },
      { comment: 'shared', apiKeys: ['prod'], keys: {} }
    ])
  })

  it('creates the app document for another app id', async () => {
    await createApiKey(deps, { ...pair, appId: 'other' })
    expect(couch.winner('info_keys', 'other')).toMatchObject({
      comment: 'Written by the e2e control server',
      layers: [{ apiKeys: ['e2e-e2eKeyOne'], keys: {} }]
    })
    const reply = await deleteApiKey(deps, 'e2eKeyOne', 'other')
    expect(reply.status).toBe(200)
  })

  it('answers 404 for an unknown key and 400 for a bad one', async () => {
    expect((await deleteApiKey(deps, 'nobody')).status).toBe(404)
    expect((await deleteApiKey(deps, 'two words')).status).toBe(400)
    expect(restarted).toEqual([])
  })
})

describe('serverLog', () => {
  it('names the units it knows', () => {
    expect(serverLog(deps, 'nope', null).status).toBe(400)
    expect(serverLog(deps, null, null).status).toBe(400)
    expect(serverLog(deps, 'login', '-1').status).toBe(400)
    expect(serverLog(deps, 'login', 'x').status).toBe(400)
    expect(serverLog(deps, 'login', '-2').status).toBe(400)
  })

  it('reads from an offset, and from the start after a rotation', () => {
    expect(serverLog(deps, 'login', null).body).toEqual({
      unit: 'login',
      from: 0,
      to: 0,
      text: ''
    })
    writeFileSync(join(dir, 'login.log'), 'first\nsecond\n')
    expect(serverLog(deps, 'login', '6').body).toEqual({
      unit: 'login',
      from: 6,
      to: 13,
      truncated: false,
      text: 'second\n'
    })
    expect(serverLog(deps, 'login', 'end').body).toEqual({
      unit: 'login',
      from: 13,
      to: 13,
      text: ''
    })
    expect(serverLog(deps, 'login', '100').body).toMatchObject({
      from: 0,
      text: 'first\nsecond\n'
    })
  })

  it('says so when the stack has no access log', () => {
    deps.config = { ...deps.config, accessLog: undefined }
    expect(serverLog(deps, 'caddy', null)).toEqual({
      status: 400,
      body: { error: 'this stack has no access log configured (accessLog)' }
    })
  })

  it('reads Caddy as `caddy`, and only the tail of a huge log', () => {
    writeFileSync(join(dir, 'access.log'), 'x'.repeat(5 * 1024 * 1024))
    const body = serverLog(deps, 'caddy', '0').body as {
      from: number
      truncated: boolean
      text: string
    }
    expect(body.truncated).toBe(true)
    expect(body.from).toBe(1024 * 1024)
    expect(body.text.length).toBe(4 * 1024 * 1024)
  })
})
