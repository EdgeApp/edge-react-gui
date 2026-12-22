import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import fs, {
  chmodSync,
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
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import baseX from 'base-x'
import {
  addEdgeCorePlugins,
  type EdgeContext,
  type EdgeFakeUser,
  type EdgeFakeWorld,
  lockEdgeCorePlugins,
  makeFakeEdgeWorld
} from 'edge-core-js'

import type { WorldFiles } from '../stack/world'
import { pidAlive } from './compositions/dirLock'
import { sha256Of } from './goldens'
import { CHECKOUT } from './load'
import { forgetAll, isRemembered } from './redact'
import {
  blobKey,
  captureSecretWorld,
  checkUnspent,
  EVM_SETTLE_MS,
  fetchRunWorld,
  fetchSecretWorld,
  normalizedUsername,
  type SecretWorldDeps,
  UNSPENT_POLL_MS,
  UNSPENT_SYNC_MS,
  verifySecretWorld,
  type WalletReading,
  withHiddenConsole
} from './secretWorlds'
import { type NonceClient, type NonceTerms, NonceUnread } from './spendReaders'
import { controlClient } from './stacks/restore'
import { fakeSpaces } from './test/fakes'
import {
  CAPTURED_AT,
  type FakeHistory,
  fakeHistoryCli,
  fakeTimeline,
  NEVER_SYNCS,
  NONCE,
  privateTexts,
  secretFiles,
  SPENT
} from './test/fakeSecretWorld'
import { packWorld } from './worldArchive'

const base58 = baseX(
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
)
const BUCKET = 'fixture-bucket'
const NOW = new Date(CAPTURED_AT)
const EVM_ADDRESS = '0x00000000000000000000000000000000000000A1'
const BTC_ADDRESS = 'bc1qfixtureaddressonly'
/** Typed with capitals and double spaces, which core folds. */
const USERNAME = '  Secret  "Keeper"  One '
const NORMALIZED = 'secret "keeper" one'
const PASSWORD = 'Pa55 "word"\\for tests'
const PIN = '4821'
/** What is said of something given up on that outlived the wait for it. */
const GONE =
  'edge-core-js: a sign-in or context given up on had not ended after 0.02s, and its directory is removed while it may still write there'
const HOSTS = {
  login: 'https://login.p01.example.com',
  sync: 'https://sync.p01.example.com',
  info: 'https://info.p01.example.com',
  change: 'https://change.p01.example.com',
  control: 'https://control.p01.example.com'
}
/** The stack's own key pairs, which its record holds. */
const STACK_KEYS = {
  harness: { apiKey: 'stack-harness', apiSecret: '00' },
  cli: { apiKey: 'stack-cli', apiSecret: '11' }
}

interface FakeWallet {
  type: string
  name: string
  address?: string
  archived?: boolean
  deleted?: boolean
  hidden?: boolean
  /** The context did not load its plugin, so only its key is seen. */
  unloaded?: boolean
  /** Why it did not load. */
  error?: Error
}

const BITCOIN: FakeWallet = {
  type: 'wallet:bitcoin',
  name: 'Coins',
  address: BTC_ADDRESS
}
const ETHEREUM: FakeWallet = {
  type: 'wallet:ethereum',
  name: 'Ether',
  address: EVM_ADDRESS
}

/** What each fake run is made of. A test changes a part before it captures. */
interface Bench {
  checkout: string
  home: string
  accountsFile: string
  deps: SecretWorldDeps
  lines: string[]
  /** Each request body the stack was sent, with its path. */
  sent: Array<{ path: string; body: string }>
  s3: ReturnType<typeof fakeSpaces>
  /** What was asked of the Space or the stack, in order. */
  asked: string[]
  wallets: FakeWallet[]
  docs: WorldFiles['couch']
  loginError?: Error
  /** Whether a PIN login fails. */
  badPin: boolean
  nonces: NonceClient
}

let bench: Bench

const worldDir = (world: string): string =>
  join(bench.checkout, 'e2e', 'fixtures', 'worlds', world)
const pinOf = (world: string): string | undefined => {
  const path = join(worldDir(world), 'pin.sha256')
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined
}

let worldCount = 0
/** Declares a world under a name of its own, since `require` keeps each file it read. */
function declare(accounts: object[], name = `secret-w${++worldCount}`): string {
  mkdirSync(worldDir(name), { recursive: true })
  writeFileSync(
    join(worldDir(name), 'world.ts'),
    `export const world: { accounts: object[] } = ${JSON.stringify({
      accounts
    })}\n`
  )
  return name
}

const declared = (over: object = {}): object => ({
  role: 'user',
  ipValidation: 'bypass',
  wallets: [BITCOIN, ETHEREUM].map(({ type, name }) => ({ type, name })),
  ...over
})

const credentials = (over: object = {}): object => ({
  role: 'user',
  username: USERNAME,
  password: PASSWORD,
  pin: PIN,
  ...over
})

function writeAccounts(rows: unknown, mode = 0o600): void {
  writeFileSync(
    bench.accountsFile,
    typeof rows === 'string' ? rows : JSON.stringify({ accounts: rows })
  )
  chmodSync(bench.accountsFile, mode)
}

const loginIdOf = (username: string): Buffer =>
  Buffer.from(`login-${username}`.slice(0, 32))

/** edge-core-js, as capture and verify use it. */
function fakeContext(): EdgeContext {
  const signIn = (username: string): any => {
    const loaded = bench.wallets
      .map((wallet, i) => ({ ...wallet, id: `wallet-id-${i}` }))
      .filter(
        ({ archived, deleted, error, unloaded }) =>
          archived !== true &&
          deleted !== true &&
          unloaded !== true &&
          error == null
      )
    const currencyWallets = Object.fromEntries(
      loaded.map(({ id, name, type, address }) => [
        id,
        {
          id,
          name,
          type,
          sync: async () => {},
          getAddresses: async () =>
            address == null ? [] : [{ publicAddress: address }]
        }
      ])
    )
    return {
      rootLoginId: base58.encode(loginIdOf(normalizedUsername(username) ?? '')),
      allKeys: [
        { id: 'repo', type: 'account-repo:co.airbitz.wallet', keys: {} },
        ...bench.wallets.map(({ type, archived, deleted, hidden }, i) => ({
          id: `wallet-id-${i}`,
          type,
          archived,
          deleted,
          hidden,
          keys: {}
        }))
      ],
      currencyWallets,
      currencyWalletErrors: Object.fromEntries(
        bench.wallets.flatMap(({ error }, i) =>
          error == null ? [] : [[`wallet-id-${i}`, error]]
        )
      ),
      getRawPrivateKey: async () => ({ syncKey: 'AAEC' }),
      sync: async () => {},
      waitForAllWallets: async () => {},
      waitForCurrencyWallet: async (id: string) => currencyWallets[id],
      logout: async () => {}
    }
  }
  return {
    loginWithPassword: async (username: string) => {
      if (bench.loginError != null) throw bench.loginError
      return signIn(username)
    },
    loginWithPIN: async (username: string) => {
      if (bench.badPin) throw new Error(`no PIN login for ${username}`)
      return signIn(username)
    },
    close: async () => {}
  } as unknown as EdgeContext
}

beforeEach(() => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'edge-e2e-worlds-')))
  const checkout = join(home, 'checkout')
  mkdirSync(join(home, 'scratch'))
  const s3 = fakeSpaces()
  const stackFetch = (async (url: string, init: RequestInit) => {
    const { pathname } = new URL(url)
    bench.asked.push(`stack ${pathname}`)
    const body = init.body as string
    bench.sent.push({ path: pathname, body })
    return new Response(
      JSON.stringify(pathname === '/world/capture' ? { couch: bench.docs } : {})
    )
  }) as typeof fetch
  bench = {
    checkout,
    home,
    accountsFile: join(home, 'accounts.json'),
    lines: [],
    sent: [],
    s3,
    asked: [],
    wallets: [BITCOIN, ETHEREUM],
    docs: {
      'login-logins': [
        { _id: loginIdOf(NORMALIZED).toString('base64'), _rev: '1-a' }
      ],
      'login-key-boxes': [],
      sync_store: [{ _id: 'repo:1', _rev: '1-a' }]
    },
    badPin: false,
    nonces: { nonce: async () => NONCE },
    deps: {
      checkout,
      say: line => {
        bench.lines.push(line)
      },
      now: () => NOW,
      store: async () => {
        bench.asked.push('space')
        return {
          s3,
          space: { key: { accessKey: 'a', secretKey: 's' }, bucket: BUCKET }
        }
      },
      readStack: async () => {
        bench.asked.push('stack')
        return {
          name: 'p01',
          hosts: HOSTS,
          control: { url: HOSTS.control, token: 'token-1234' },
          commits: {},
          apiKeys: STACK_KEYS
        }
      },
      control: ({ control }) => controlClient(control, stackFetch),
      openContext: async ({ key }) => {
        // Every sign-in uses the stack's own harness pair:
        assert.deepEqual(key, STACK_KEYS.harness)
        return fakeContext()
      },
      nonces: () => bench.nonces,
      cwd: home,
      walletTimeoutMs: 1000,
      scratchRoot: join(home, 'scratch')
    }
  }
  writeAccounts([credentials()])
})
afterEach(() => {
  forgetAll()
})

const capture = async (world: string, over: object = {}): Promise<void> => {
  await captureSecretWorld(bench.deps, {
    world,
    secret: true,
    stack: 'stack.json',
    accounts: 'accounts.json',
    ...over
  })
}

/** The texts that no line, error, pin or request may hold. */
const PRIVATE = [
  USERNAME,
  NORMALIZED,
  'Keeper',
  PASSWORD,
  'Pa55',
  EVM_ADDRESS,
  EVM_ADDRESS.toLowerCase(),
  BTC_ADDRESS,
  String(NONCE)
]
function holdsNothingPrivate(text: string, pin = true): void {
  for (const secret of PRIVATE) assert.ok(!text.includes(secret), text)
  if (pin) assert.ok(!text.includes(PIN), text)
}

/** A refusal of the command, and that it holds none of the private texts. */
async function blocks(
  promise: Promise<unknown>,
  pattern: RegExp,
  name = 'Blocked'
): Promise<void> {
  await assert.rejects(promise, (error: Error) => {
    assert.equal(error.name, name, error.message)
    assert.match(error.message, pattern)
    holdsNothingPrivate(error.message)
    return true
  })
}

/** That nothing was uploaded, pinned or left of a capture. */
function nothingLeft(world: string): void {
  assert.equal(bench.s3.objects.size, 0)
  assert.equal(pinOf(world), undefined)
  assert.deepEqual(readdirSync(join(bench.home, 'scratch')), [])
}

describe('world capture', () => {
  it('stores one private blob, which fetch and verify read back', async () => {
    const world = declare([declared()])
    await capture(world)
    assert.deepEqual(readdirSync(worldDir(world)).sort(), [
      'pin.sha256',
      'world.ts'
    ])
    const pin = pinOf(world) ?? ''
    assert.match(pin, /^[0-9a-f]{64}\n$/)
    const key = blobKey(world, pin.trim())
    assert.equal(key, `worlds/${world}/${pin.trim()}.tar.zst`)
    assert.deepEqual(bench.s3.puts, [
      {
        name: `${BUCKET}/${key}`,
        contentType: 'application/octet-stream',
        acl: 'private'
      }
    ])

    const files = await fetchSecretWorld(bench.deps, world)
    const [account] = files.accounts.accounts
    assert.equal(files.accounts.capturedAt, NOW.toISOString())
    assert.deepEqual(account, {
      role: 'user',
      username: USERNAME,
      password: PASSWORD,
      pin: PIN,
      ipValidation: 'bypass',
      loginId: loginIdOf(NORMALIZED).toString('base64'),
      loginIds: [loginIdOf(NORMALIZED).toString('base64')],
      repos: account.repos,
      wallets: [
        {
          name: 'Coins',
          type: 'wallet:bitcoin',
          id: 'wallet-id-0',
          receiveAddress: BTC_ADDRESS
        },
        {
          name: 'Ether',
          type: 'wallet:ethereum',
          id: 'wallet-id-1',
          receiveAddress: EVM_ADDRESS,
          nonce: NONCE
        }
      ]
    })
    assert.equal(account.repos.length, 1)
    assert.deepEqual(files.couch, bench.docs)

    assert.equal(
      await verifySecretWorld(bench.deps, { world, stack: 'stack.json' }),
      true
    )
    assert.equal(bench.lines.at(-1), `world ${world}: verified`)
    // The stack is sent the documents, and none of the credentials:
    const restore = bench.sent.at(-1)
    assert.equal(restore?.path, '/world/restore')
    const { files: restored } = JSON.parse(restore?.body ?? '')
    assert.deepEqual(restored.couch, bench.docs)
    assert.equal(restored.accounts.accounts[0].loginId, account.loginId)
    for (const { body } of bench.sent) holdsNothingPrivate(body)
    for (const line of bench.lines) holdsNothingPrivate(line)
    assert.deepEqual(readdirSync(join(bench.home, 'scratch')), [])
  })

  it('hides what it has read of the accounts from then on', async () => {
    await capture(declare([declared()]))
    const loginId = loginIdOf(NORMALIZED).toString('base64')
    for (const text of [
      EVM_ADDRESS,
      EVM_ADDRESS.toLowerCase(),
      BTC_ADDRESS,
      'wallet-id-0',
      'wallet-id-1',
      loginId
    ])
      assert.ok(isRemembered(text), text)

    // So the stack's text of a failed read is hidden too:
    forgetAll()
    bench.deps.control = () => ({
      captureWorld: async () => {
        throw new Error(`no ${loginId} of ${BTC_ADDRESS}`)
      },
      restoreWorld: async () => {}
    })
    await blocks(
      capture(declare([declared()])),
      /reading the documents: no <hidden> of <hidden>$/,
      'HarnessFault'
    )
  })

  it('takes capturedAt before it signs in, so a send during the capture is later', async () => {
    const world = declare([declared()])
    let time = NOW.getTime()
    bench.deps.now = () => new Date(time)
    bench.deps.openContext = async () => {
      time += 60_000
      return fakeContext()
    }
    await capture(world)
    const files = await fetchSecretWorld(bench.deps, world)
    assert.equal(files.accounts.capturedAt, NOW.toISOString())
  })

  it('prints both totals beside their limits, and what to copy', async () => {
    const world = declare([declared()])
    await capture(world)
    const text = bench.lines.join('\n')
    assert.match(
      text,
      /2 documents of at most 5000 \(login-logins 1, login-key-boxes 0, sync_store 1\)/
    )
    assert.match(text, /a restore of \d+ bytes of at most 16777216/)
    assert.match(text, /capturedAt 2026-12-20T10:00:00\.000Z/)
    assert.ok(text.includes(`stored as worlds/${world}/`))
  })

  it("captures one world's accounts under another's name", async () => {
    const source = declare([declared()], 'public-one')
    await capture(source, { as: 'secret-round' })
    assert.deepEqual(readdirSync(worldDir('secret-round')), ['pin.sha256'])
    assert.equal(pinOf(source), undefined)
    const files = await fetchSecretWorld(bench.deps, 'secret-round')
    assert.equal(files.accounts.world, 'secret-round')
  })

  it('refuses what is not a secret capture, before the Space or the stack', async () => {
    const world = declare([declared()])
    await blocks(capture(world, { secret: false }), /needs --secret/)
    await blocks(
      capture(declare([declared()], 'public-two')),
      /public-two is not a secret world's name.*give one with --as/
    )
    await blocks(capture(world, { as: 'hello' }), /hello is not a secret/)
    await blocks(capture(world, { as: 'secret/../x' }), /is not a secret/)
    await blocks(capture('../x', { as: world }), /is no world name/)
    await blocks(capture('secret-none'), /secret-none has no world\.ts/)

    mkdirSync(join(worldDir(world), 'couch'))
    writeFileSync(join(worldDir(world), 'accounts.json'), '{}')
    await blocks(capture(world), /may not: accounts\.json, couch\/$/)
    assert.deepEqual(bench.asked, [])
  })

  it('refuses an accounts file that others can reach', async () => {
    const world = declare([declared()])
    const rows = [credentials()]
    for (const mode of [0o644, 0o640, 0o620, 0o602]) {
      writeAccounts(rows, mode)
      await blocks(
        capture(world),
        new RegExp(`has mode 0${mode.toString(8)}.*chmod 600`)
      )
    }
    writeAccounts(rows)
    symlinkSync(bench.accountsFile, join(bench.home, 'link.json'))
    await blocks(capture(world, { accounts: 'link.json' }), /a symbolic link/)
    await blocks(capture(world, { accounts: 'scratch' }), /not a regular file/)
    await blocks(capture(world, { accounts: 'gone.json' }), /ENOENT/)
    // Nobody writes to this pipe, so a read that waited would never end:
    execFileSync('mkfifo', ['-m', '600', join(bench.home, 'pipe')])
    await blocks(capture(world, { accounts: 'pipe' }), /not a regular file/)

    // In a repository, also through a folder that links into it:
    const repo = join(bench.home, 'repo')
    mkdirSync(join(repo, 'deep'), { recursive: true })
    writeFileSync(join(repo, '.git'), 'gitdir: elsewhere')
    cpSync(bench.accountsFile, join(repo, 'deep', 'a.json'))
    chmodSync(join(repo, 'deep', 'a.json'), 0o600)
    symlinkSync(join(repo, 'deep'), join(bench.home, 'shortcut'))
    for (const accounts of ['repo/deep/a.json', 'shortcut/a.json'])
      await blocks(capture(world, { accounts }), /inside a git working tree/)
    assert.deepEqual(bench.asked, [])
  })

  it(
    'refuses an accounts file whose macOS access control list lets others at it',
    { skip: process.platform !== 'darwin' && 'only macOS has such lists' },
    async () => {
      const world = declare([declared()])
      const own = userInfo().username
      const chmod = (...args: string[]): void => {
        execFileSync('/bin/chmod', [...args, bench.accountsFile])
      }
      for (const entry of [
        'group:everyone allow read',
        'user:nobody allow writesecurity'
      ]) {
        writeAccounts([credentials()])
        chmod('+a', entry)
        assert.equal(statSync(bench.accountsFile).mode & 0o777, 0o600)
        await blocks(
          capture(world),
          new RegExp(`allows ${entry.split(' ')[0]}, .*chmod -N`)
        )
        chmod('-N')
      }
      // One its folder hands down:
      execFileSync('/bin/chmod', [
        '+a',
        'group:everyone allow read,file_inherit',
        bench.home
      ])
      const inherited = join(bench.home, 'inherited.json')
      writeFileSync(inherited, '{}', { mode: 0o600 })
      await blocks(
        capture(world, { accounts: 'inherited.json' }),
        /allows group:everyone, /
      )
      assert.deepEqual(bench.asked, [])

      // A refusal, and a right of the owner's own, let nobody else in:
      chmod('+a', 'group:everyone deny delete')
      chmod('+a', `user:${own} allow read`)
      await capture(world)
    }
  )

  it('refuses an accounts file that is replaced while it is checked', async t => {
    const world = declare([declared()])
    const { realpathSync: real } = fs
    t.mock.method(fs, 'realpathSync', (path: string, ...rest: object[]) => {
      // Node's own loader asks too:
      if (path !== bench.accountsFile) return real(path, ...rest)
      writeFileSync(`${path}.new`, '{}', { mode: 0o600 })
      fs.renameSync(`${path}.new`, path)
      return real(path)
    })
    await blocks(capture(world), /was replaced while it was read/)
    assert.deepEqual(bench.asked, [])
  })

  it("refuses an accounts file of another user's", async t => {
    const world = declare([declared()])
    const uid = process.getuid?.() ?? 0
    t.mock.method(process as any, 'getuid', () => uid + 1)
    await blocks(capture(world), /is not your own/)
  })

  it('refuses accounts that do not match world.ts, quoting no value', async () => {
    const world = declare([declared()])
    const cases: Array<[unknown, RegExp]> = [
      [`{"accounts": [{"password": "${PASSWORD}`, /the file is not JSON/],
      ['[]', /no accounts list/],
      ['null', /no accounts list/],
      ['{"accounts":{}}', /no accounts list/],
      [[], /no account has the role user/],
      [
        [credentials(), credentials({ role: NORMALIZED })],
        /accounts\[1\] has no role that world\.ts declares/
      ],
      [[credentials(), null], /accounts\[1\] has no role/],
      [[credentials(), credentials()], /accounts\[1\] repeats the role/],
      [[credentials({ username: undefined })], /user has no username/],
      [[credentials({ password: '' })], /user has no password/],
      [[credentials({ pin: 4821 })], /user's pin must be a string/],
      [[credentials({ password: 'Pa55w0r' })], /password is under 8/],
      [[credentials({ username: 'Keeper' })], /username is under 8/],
      [[credentials({ username: ' Keeper   ' })], /username is under 8/],
      [
        [credentials({ username: 'Keepér of secrets' })],
        /username has a character edge-core-js refuses/
      ]
    ]
    for (const [rows, pattern] of cases) {
      writeAccounts(rows)
      await blocks(capture(world), pattern)
    }
    assert.deepEqual(bench.asked, [])
  })

  it('refuses a declaration whose spends could not be checked', async () => {
    const enforce = declared({ ipValidation: 'enforce' })
    await blocks(
      capture(declare([enforce])),
      /accounts\[0\] \(user\) needs ipValidation: 'bypass'$/
    )
    const solana = declared({ wallets: [{ type: 'wallet:solana', name: 'S' }] })
    await blocks(capture(declare([solana])), /gives user a wallet on solana/)
    await blocks(capture(declare([])), /declares no accounts/)
    await blocks(
      capture(declare([{}])),
      /accounts\[0\] \(undefined\) needs a role/
    )
    for (const wallet of [null, {}, { type: 'wallet:bitcoin' }, { name: 'C' }])
      await blocks(
        capture(declare([declared(), declared({ wallets: [wallet] })])),
        /accounts\[1\] \(user\) needs wallets, each with a type and a name$/
      )
    // A public world's file holds them, and a secret one's may not:
    const open = declared({ username: USERNAME, password: PASSWORD, pin: PIN })
    await blocks(
      capture(declare([open])),
      /accounts\[0\] \(user\) is secret, so it may not give a username$/
    )
    const broken = declare([])
    writeFileSync(join(worldDir(broken), 'world.ts'), 'throw new Error("no")')
    await blocks(capture(broken), /world\.ts does not load: Error: no/)
    assert.deepEqual(bench.asked, [])
  })

  it('captures a public world whose declaration holds the credentials', async () => {
    const open = declared({ username: USERNAME, password: PASSWORD, pin: PIN })
    await capture(declare([open], 'public-open'), { as: 'secret-open' })
    assert.notEqual(pinOf('secret-open'), undefined)
  })

  it("takes the public worlds' own usernames", async () => {
    for (const name of ['hello', 'three-accounts']) {
      const from = join(CHECKOUT, 'e2e', 'fixtures', 'worlds', name)
      mkdirSync(worldDir(name), { recursive: true })
      cpSync(join(from, 'world.ts'), join(worldDir(name), 'world.ts'))
      cpSync(join(from, 'accounts.json'), bench.accountsFile)
      chmodSync(bench.accountsFile, 0o600)
      // Refused only later, by what the fake stack holds:
      bench.wallets = []
      await blocks(
        capture(name, { as: 'secret-public' }),
        /lacks a wallet:bitcoin wallet that world\.ts declares/
      )
      assert.ok(bench.asked.includes('stack'))
    }
  })

  it('refuses a wallet that world.ts does not declare, by its type alone', async () => {
    const extras: Array<[FakeWallet, RegExp]> = [
      [
        { type: 'wallet:solana', name: 'Forgotten', unloaded: true },
        /does not declare: active wallet:solana$/
      ],
      [{ ...BITCOIN }, /does not declare: active wallet:bitcoin$/],
      [
        { ...BITCOIN, name: 'Forgotten', hidden: true },
        /does not declare: hidden wallet:bitcoin$/
      ],
      [
        { ...BITCOIN, name: 'Forgotten', archived: true },
        /has an archived wallet:bitcoin wallet/
      ],
      [
        { ...BITCOIN, name: 'Forgotten', deleted: true },
        /deleted wallet:bitcoin wallet/
      ]
    ]
    for (const [extra, pattern] of extras) {
      const world = declare([declared()])
      bench.wallets = [BITCOIN, ETHEREUM, extra]
      await assert.rejects(capture(world), (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.match(error.message, pattern)
        assert.doesNotMatch(error.message, /Forgotten|Coins|wallet-id/)
        return true
      })
      nothingLeft(world)
    }

    // Declared, an archived or deleted one is refused all the same:
    for (const state of ['archived', 'deleted']) {
      const world = declare([declared()])
      bench.wallets = [{ ...BITCOIN, [state]: true }, ETHEREUM]
      await blocks(
        capture(world),
        new RegExp(`${state} wallet:bitcoin wallet, which the app can restore`)
      )
      nothingLeft(world)
    }

    // A hidden one that is declared is captured like any other:
    const world = declare([declared()])
    bench.wallets = [{ ...BITCOIN, hidden: true }, ETHEREUM]
    await capture(world)
    assert.notEqual(pinOf(world), undefined)
  })

  it('says why a wallet did not load, and not that the account lacks it', async () => {
    const world = declare([declared()])
    const error = new Error(`the sync server is away, ${BTC_ADDRESS}`)
    bench.wallets = [{ ...BITCOIN, error }, ETHEREUM]
    await assert.rejects(capture(world), (failed: Error) => {
      assert.equal(failed.name, 'HarnessFault')
      assert.match(
        failed.message,
        /user's wallet:bitcoin wallet did not load: Error$/
      )
      assert.doesNotMatch(failed.message, /sync server|away/)
      return true
    })
    nothingLeft(world)

    // A code alone is said, which tells a server away from a plugin's fault:
    bench.wallets = [
      {
        ...BITCOIN,
        error: Object.assign(new Error(`fetch failed, ${BTC_ADDRESS}`), {
          cause: { code: 'ENOTFOUND' }
        })
      },
      ETHEREUM
    ]
    await assert.rejects(capture(world), (failed: Error) => {
      assert.match(
        failed.message,
        /user's wallet:bitcoin wallet did not load: Error \(ENOTFOUND\)$/
      )
      assert.doesNotMatch(failed.message, /fetch failed/)
      return true
    })
    nothingLeft(world)
  })

  it('gives up on a core that does not open or sign in, and clears up', async () => {
    bench.deps.walletTimeoutMs = 20
    const never = async (): Promise<never> => await new Promise(() => {})
    bench.deps.openContext = never
    const world = declare([declared()])
    await blocks(
      capture(world),
      /reading the accounts: Opening edge-core-js took longer than 0\.02s/,
      'HarnessFault'
    )
    nothingLeft(world)
    // What never lands is not waited for past its time, and said:
    assert.equal(bench.lines.filter(line => line === GONE).length, 1)
    bench.deps.openContext = async () => ({
      ...fakeContext(),
      loginWithPassword: never
    })
    await blocks(
      capture(world),
      /reading the accounts: user's sign-in took longer than 0\.02s/,
      'HarnessFault'
    )
    nothingLeft(world)
    assert.equal(bench.lines.filter(line => line === GONE).length, 2)
  })

  it('closes a context that opens after its time, before its directory goes', async () => {
    bench.deps.walletTimeoutMs = 20
    const world = declare([declared()])
    const scratch = join(bench.home, 'scratch')
    const seen: string[][] = []
    bench.deps.openContext = async () => {
      await new Promise(resolve => setTimeout(resolve, 30))
      return {
        ...fakeContext(),
        close: async () => {
          seen.push(readdirSync(scratch))
        }
      }
    }
    await blocks(
      capture(world),
      /reading the accounts: Opening edge-core-js took longer than 0\.02s/,
      'HarnessFault'
    )
    assert.equal(seen.length, 1)
    assert.equal(seen[0].length, 1)
    assert.ok(!bench.lines.includes(GONE))
    nothingLeft(world)
  })

  it('logs out a sign-in that lands after its time, before its directory goes', async () => {
    bench.deps.walletTimeoutMs = 20
    const world = declare([declared()])
    const scratch = join(bench.home, 'scratch')
    const seen: string[][] = []
    bench.deps.openContext = async () => {
      const context = fakeContext()
      return {
        ...context,
        loginWithPassword: async (username: string, password: string) => {
          await new Promise(resolve => setTimeout(resolve, 30))
          const account = await context.loginWithPassword(username, password)
          return {
            ...account,
            logout: async () => {
              // What is under the scratch root when the late one ends:
              seen.push(readdirSync(scratch))
            }
          }
        }
      }
    }
    await blocks(
      capture(world),
      /reading the accounts: user's sign-in took longer than 0\.02s/,
      'HarnessFault'
    )
    assert.equal(seen.length, 1)
    assert.equal(seen[0].length, 1)
    nothingLeft(world)
  })

  it('blocks on a wallet with no address to hide, or no nonce to compare with', async () => {
    const world = declare([declared()])
    bench.wallets = [{ ...BITCOIN, address: undefined }, ETHEREUM]
    await blocks(capture(world), /user's wallet:bitcoin wallet has no address/)
    nothingLeft(world)
    bench.wallets = [BITCOIN, { ...ETHEREUM, address: undefined }]
    await blocks(capture(world), /user's wallet:ethereum wallet has no address/)
    nothingLeft(world)

    bench.wallets = [BITCOIN, ETHEREUM]
    bench.nonces = {
      nonce: async () => {
        throw new NonceUnread('no RPC server of ethereum could be read')
      }
    }
    await blocks(capture(world), /nothing to compare with/)
    nothingLeft(world)

    bench.nonces = {
      nonce: async () => {
        throw new TypeError('a bug')
      }
    }
    await blocks(capture(world), /reading the accounts: a bug/, 'HarnessFault')
    nothingLeft(world)
  })

  it('says why an account does not sign in, without its credentials', async () => {
    const world = declare([declared()])
    const error = (name: string, over: object = {}): Error =>
      Object.assign(new Error(`${NORMALIZED} / ${PASSWORD}`), { name }, over)
    const cases: Array<[Error, RegExp, string]> = [
      [error('OtpError', { reason: 'ip' }), /met the IP challenge/, 'Blocked'],
      [error('OtpError', { reason: 'otp' }), /user met 2FA/, 'Blocked'],
      [error('PasswordError'), /do not sign in on this stack/, 'Blocked'],
      [error('UsernameError'), /do not sign in on this stack/, 'Blocked'],
      [error('NetworkError'), /<hidden> \/ <hidden>/, 'HarnessFault']
    ]
    for (const [loginError, pattern, name] of cases) {
      bench.loginError = loginError
      await blocks(capture(world), pattern, name)
      nothingLeft(world)
    }
  })

  it('refuses a world too big to restore, before the upload', async () => {
    const world = declare([declared()])
    const [login] = bench.docs['login-logins']
    bench.docs = {
      ...bench.docs,
      'login-logins': [login],
      sync_store: Array.from({ length: 5000 }, (_, i) => ({
        _id: `repo:${i}`,
        _rev: '1-a'
      }))
    }
    await blocks(capture(world), /holds 5001 documents, over the limit of 5000/)
    nothingLeft(world)
    bench.docs.sync_store.pop()
    const full = declare([declared()])
    await capture(full)
    assert.notEqual(pinOf(full), undefined)
    bench.s3.objects.clear()

    bench.docs.sync_store = [
      { _id: 'repo:1', _rev: '1-a', box: 'x'.repeat(16 * 1024 * 1024) }
    ]
    await blocks(capture(world), /is 167\d{5} bytes, over .* limit of 16777216/)
    nothingLeft(world)
  })

  it("refuses a stack's answer that is no capture of the accounts", async () => {
    const { 'login-logins': logins, ...rest } = bench.docs
    const cases: Array<[unknown, RegExp]> = [
      [undefined, /the stack answered no login-logins$/],
      [null, /the stack answered no login-logins$/],
      [{}, /the stack answered no login-logins$/],
      [rest, /the stack answered no login-logins$/],
      [{ ...bench.docs, 'login-logins': [null] }, /a list of documents/],
      [{ ...bench.docs, 'login-settings': [] }, /writes login-settings/],
      [
        {
          ...bench.docs,
          'login-logins': logins.map(doc => ({ ...doc, _id: 'other' }))
        },
        /no login document of user's$/
      ]
    ]
    for (const [docs, pattern] of cases) {
      const world = declare([declared()])
      bench.docs = docs as WorldFiles['couch']
      await blocks(
        capture(world),
        new RegExp(`reading the documents: .*${pattern.source}`),
        'HarnessFault'
      )
      nothingLeft(world)
    }
  })

  it('refuses a stack whose handle holds no key pairs of its own, for capture and verify', async () => {
    const world = declare([declared()])
    const { readStack } = bench.deps
    bench.deps.readStack = async ref => {
      const { apiKeys: _keys, ...handle } = await readStack(ref)
      return handle
    }
    await blocks(
      capture(world),
      /: the handle given for stack p01 holds no key pairs/
    )
    nothingLeft(world)
    bench.deps.readStack = readStack
    await capture(world)
    bench.deps.readStack = async ref => {
      const { apiKeys: _keys, ...handle } = await readStack(ref)
      return handle
    }
    await blocks(
      verifySecretWorld(bench.deps, { world, stack: 'stack.json' }),
      /: the handle given for stack p01 holds no key pairs/
    )
  })

  it('says which step an unreachable Space or stack stopped', async () => {
    const world = declare([declared()])
    const down = async (): Promise<never> => {
      throw new Error('403')
    }
    const { readStack } = bench.deps
    bench.deps.readStack = down
    await blocks(
      capture(world),
      new RegExp(`world ${world}: finding the stack: 403`),
      'HarnessFault'
    )
    bench.deps.readStack = readStack
    bench.deps.store = down
    await blocks(
      capture(world),
      new RegExp(`world ${world}: opening the testing Space: 403`),
      'HarnessFault'
    )
    nothingLeft(world)
  })
})

describe('a capture that stops halfway', () => {
  const failing = (name: 'deleteObject' | 'getObject' | 'putObject'): void => {
    bench.s3[name] = async () => {
      throw new Error(`the ${name} failed`)
    }
  }

  it('leaves no blob, the old pin and no new directory', async () => {
    const source = declare([declared()], 'public-three')
    const world = 'secret-halfway'
    const { getObject, putObject } = bench.s3
    failing('putObject')
    await blocks(
      capture(source, { as: world }),
      /storing the blob: the putObject failed/,
      'HarnessFault'
    )
    nothingLeft(world)
    assert.equal(existsSync(worldDir(world)), false)

    bench.s3.putObject = putObject
    failing('getObject')
    await blocks(
      capture(source, { as: world }),
      /the getObject failed/,
      'HarnessFault'
    )
    assert.equal(existsSync(worldDir(world)), false)
    bench.s3.getObject = async () => Buffer.from('another blob')
    await blocks(
      capture(source, { as: world }),
      /read back is not the one uploaded/,
      'HarnessFault'
    )
    assert.equal(existsSync(worldDir(world)), false)
    nothingLeft(world)
    bench.s3.getObject = getObject

    // A pin that cannot be written, over an older one:
    await capture(source, { as: world })
    const before = pinOf(world)
    const blobs = [...bench.s3.objects.keys()]
    bench.deps.now = () => new Date(NOW.getTime() + 1000)
    chmodSync(worldDir(world), 0o500)
    try {
      await blocks(
        capture(source, { as: world }),
        /storing the blob: EACCES/,
        'HarnessFault'
      )
    } finally {
      chmodSync(worldDir(world), 0o700)
    }
    assert.equal(pinOf(world), before)
    assert.deepEqual(readdirSync(worldDir(world)), ['pin.sha256'])
    assert.deepEqual([...bench.s3.objects.keys()], blobs)
  })

  it('deletes the blob, and says what stopped it, when its directory cannot go', async t => {
    const world = 'secret-crowded'
    const source = declare([declared()], 'public-five')
    const { renameSync } = fs
    t.mock.method(fs, 'renameSync', (from: string, to: string) => {
      if (!to.endsWith('pin.sha256')) {
        renameSync(from, to)
        return
      }
      writeFileSync(join(worldDir(world), 'world.ts'), 'written meanwhile')
      throw new Error('the pin cannot be written')
    })
    await blocks(
      capture(source, { as: world }),
      /storing the blob: the pin cannot be written$/,
      'HarnessFault'
    )
    assert.equal(bench.s3.objects.size, 0)
    assert.deepEqual(readdirSync(worldDir(world)), ['world.ts'])
    assert.match(
      bench.lines.at(-1) ?? '',
      new RegExp(`^world ${world}: left .*/${world} behind: ENOTEMPTY`)
    )
  })

  it('leaves a directory it did not make', async t => {
    const world = 'secret-mine'
    const source = declare([declared()], 'public-six')
    mkdirSync(worldDir(world))
    t.mock.method(fs, 'renameSync', () => {
      throw new Error('gone')
    })
    await blocks(capture(source, { as: world }), /gone/, 'HarnessFault')
    assert.deepEqual(readdirSync(worldDir(world)), [])
  })

  it('names the blob before it uploads it, for a process killed after', async () => {
    const world = declare([declared()])
    const { putObject } = bench.s3
    let said = ''
    bench.s3.putObject = async (...args) => {
      said = bench.lines.at(-1) ?? ''
      await putObject(...args)
    }
    await capture(world)
    const key = blobKey(world, (pinOf(world) ?? '').trim())
    assert.equal(said, `world ${world}: uploading ${key}`)
  })

  it('keeps a blob that was there before, and names one it cannot delete', async () => {
    const source = declare([declared()], 'public-four')
    const world = 'secret-again'
    await capture(source, { as: world })
    const blobs = [...bench.s3.objects.keys()]
    const { getObject } = bench.s3
    failing('getObject')
    // The same time and documents make the same blob:
    await blocks(
      capture(source, { as: world }),
      /the getObject failed/,
      'HarnessFault'
    )
    assert.deepEqual([...bench.s3.objects.keys()], blobs)

    bench.deps.now = () => new Date(NOW.getTime() + 1000)
    failing('deleteObject')
    await assert.rejects(capture(source, { as: world }))
    const left = [...bench.s3.objects.keys()].filter(
      key => !blobs.includes(key)
    )
    assert.equal(left.length, 1)
    const key = left[0].slice(BUCKET.length + 1)
    assert.ok(
      bench.lines.includes(
        `world ${world}: left behind in the testing Space: ${key} (Error: the deleteObject failed)`
      )
    )
    bench.s3.getObject = getObject
  })
})

describe('reading a secret world back', () => {
  const captured = async (): Promise<string> => {
    const world = declare([declared()])
    await capture(world)
    forgetAll()
    return world
  }
  const keyOf = (world: string): string =>
    `${BUCKET}/${blobKey(world, (pinOf(world) ?? '').trim())}`
  /** Pins a blob of the test's own making. */
  const pinBlob = async (
    world: string,
    edit: (files: any) => void
  ): Promise<void> => {
    const files = await fetchSecretWorld(bench.deps, world)
    edit(files)
    const blob = packWorld(files)
    const sha = sha256Of(blob)
    bench.s3.objects.set(`${BUCKET}/${blobKey(world, sha)}`, blob)
    writeFileSync(join(worldDir(world), 'pin.sha256'), sha)
  }

  it('blocks on a wrong hash, a missing blob and a missing pin', async () => {
    const world = await captured()
    bench.s3.objects.set(keyOf(world), Buffer.from('tampered'))
    await blocks(
      fetchSecretWorld(bench.deps, world),
      new RegExp(`blob of world ${world} is not the one pinned`)
    )
    bench.s3.objects.clear()
    await blocks(
      fetchSecretWorld(bench.deps, world),
      new RegExp(`no blob [0-9a-f]{64} of world ${world}`)
    )
    writeFileSync(join(worldDir(world), 'pin.sha256'), 'not a hash\n')
    await blocks(fetchSecretWorld(bench.deps, world), /has no pin\.sha256/)
    await blocks(
      fetchSecretWorld(bench.deps, 'secret-unpinned'),
      /has no pin\.sha256/
    )
    await blocks(fetchSecretWorld(bench.deps, 'hello'), /not a secret world/)
  })

  it('fetches by an inherited pin, in a checkout that captured nothing', async () => {
    const world = await captured()
    const checkout = join(bench.home, 'other')
    const dir = join(checkout, 'e2e', 'fixtures', 'worlds', world)
    mkdirSync(dir, { recursive: true })
    cpSync(join(worldDir(world), 'pin.sha256'), join(dir, 'pin.sha256'))
    const files = await fetchSecretWorld({ ...bench.deps, checkout }, world)
    assert.equal(files.accounts.accounts[0].username, USERNAME)
    // Hidden from here on, in each form it may be printed in:
    for (const text of [
      USERNAME,
      NORMALIZED,
      PASSWORD,
      JSON.stringify(PASSWORD).slice(1, -1),
      EVM_ADDRESS,
      EVM_ADDRESS.toLowerCase(),
      BTC_ADDRESS,
      ...files.accounts.accounts[0].loginIds,
      ...files.accounts.accounts[0].repos
    ])
      assert.ok(isRemembered(text), text)
    assert.ok(!isRemembered(PIN))
  })

  it('gives a run only the capture its expected.json is for', async () => {
    const world = await captured()
    const path = join(worldDir(world), 'expected.json')
    const fetched = async (): Promise<WorldFiles> =>
      await fetchRunWorld(bench.deps, world)
    await blocks(fetched(), /has no expected\.json/)
    writeFileSync(path, '{')
    await blocks(fetched(), /has an expected\.json that is not JSON/)
    for (const text of ['null', '{}', '{"capturedAt":"yesterday"}']) {
      writeFileSync(path, text)
      await blocks(fetched(), /has an expected\.json without capturedAt/)
    }
    writeFileSync(path, '{"capturedAt":"2026-12-19T10:00:00Z"}')
    await blocks(fetched(), /expected\.json is for another capture/)
    writeFileSync(path, JSON.stringify({ capturedAt: NOW.toISOString() }))
    const { accounts } = await fetched()
    assert.equal(accounts.accounts[0].password, PASSWORD)
    bench.s3.objects.set(keyOf(world), Buffer.from('tampered'))
    await blocks(fetched(), /is not the one pinned/)
  })

  it('holds a blob to the rules of a capture', async () => {
    const cases: Array<[(files: any) => void, RegExp]> = [
      [
        files => (files.accounts.accounts[0].password = 'Pa55'),
        /user's password is under 8/
      ],
      [
        files => (files.accounts.accounts[0].ipValidation = 'enforce'),
        /user's ipValidation is not bypass/
      ],
      [
        files => delete files.accounts.accounts[0].wallets[1].nonce,
        /wallet:ethereum has no nonce/
      ],
      [
        files => (files.accounts.accounts[0].wallets[0].type = 'wallet:solana'),
        /no reader tells a spend on solana/
      ],
      [
        files => delete files.accounts.accounts[0].wallets[0].receiveAddress,
        /wallet:bitcoin has no address/
      ]
    ]
    for (const [edit, pattern] of cases) {
      const world = await captured()
      await pinBlob(world, edit)
      await blocks(fetchSecretWorld(bench.deps, world), pattern)
    }
  })

  it('tells an unreachable Space or stack from a world that does not verify', async () => {
    const world = await captured()
    const verify = async (): Promise<unknown> =>
      await verifySecretWorld(bench.deps, { world, stack: 'stack.json' })
    bench.deps.readStack = async () => {
      throw new Error('no relay')
    }
    await blocks(
      verify(),
      new RegExp(`^world ${world}: finding the stack: no relay`),
      'HarnessFault'
    )
    bench.s3.getObject = async () => {
      throw new Error('the Space answered 403')
    }
    await blocks(
      verify(),
      new RegExp(`^world ${world}: fetching its blob: the Space answered 403`),
      'HarnessFault'
    )
    bench.s3.getObject = async () => undefined
    await blocks(verify(), /fetching its blob: .* has no blob/)
  })

  it('fails verify when core does not sign in again', async () => {
    const world = await captured()
    bench.deps.walletTimeoutMs = 20
    const never = async (): Promise<never> => await new Promise(() => {})
    for (const method of ['loginWithPassword', 'loginWithPIN']) {
      bench.deps.openContext = async () => ({
        ...fakeContext(),
        [method]: never
      })
      assert.equal(
        await verifySecretWorld(bench.deps, { world, stack: 'stack.json' }),
        false
      )
      // Then the sign-in given up on, which never lands, is said as the
      // scratch directory goes:
      assert.match(
        bench.lines.at(-3) ?? '',
        /login failed: Error: The sign-in took longer than 0\.02s$/
      )
      assert.equal(bench.lines.at(-2), `world ${world}: FAILED`)
      assert.equal(bench.lines.at(-1), GONE)
    }
  })

  it('ends a verify sign-in or context that lands after its time, before its directory goes', async () => {
    const world = await captured()
    bench.deps.walletTimeoutMs = 20
    const scratch = join(bench.home, 'scratch')
    const late = async (): Promise<void> => {
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    for (const method of ['loginWithPassword', 'loginWithPIN'] as const) {
      const seen: string[][] = []
      bench.deps.openContext = async () => {
        const context = fakeContext()
        return {
          ...context,
          [method]: async (username: string, secret: string) => {
            await late()
            const account = await context[method](username, secret)
            return {
              ...account,
              logout: async () => {
                seen.push(readdirSync(scratch))
              }
            }
          }
        }
      }
      assert.equal(
        await verifySecretWorld(bench.deps, { world, stack: 'stack.json' }),
        false,
        method
      )
      // Logged out by the wait for it, while its directory was there:
      assert.equal(seen.length, 1, method)
      assert.equal(seen[0].length, 1, method)
      assert.deepEqual(readdirSync(scratch), [], method)
    }
    const closed: string[][] = []
    bench.deps.openContext = async () => {
      await late()
      return {
        ...fakeContext(),
        close: async () => {
          closed.push(readdirSync(scratch))
        }
      }
    }
    await assert.rejects(
      verifySecretWorld(bench.deps, { world, stack: 'stack.json' }),
      /Opening edge-core-js took longer than 0\.02s/
    )
    assert.equal(closed.length, 1)
    assert.equal(closed[0].length, 1)
    assert.deepEqual(readdirSync(scratch), [])
    assert.ok(!bench.lines.includes(GONE))
  })

  it('fails verify with its problems, hidden', async () => {
    const world = await captured()
    bench.badPin = true
    bench.lines.length = 0
    assert.equal(
      await verifySecretWorld(bench.deps, { world, stack: 'stack.json' }),
      false
    )
    assert.match(bench.lines.join('\n'), /PIN login failed/)
    assert.equal(bench.lines.at(-1), `world ${world}: FAILED`)
  })
})

describe('what edge-core-js leaves behind', () => {
  const scratch = (): string[] => readdirSync(join(bench.home, 'scratch'))

  it('is gone after a pass and a failure', async () => {
    const seen: string[] = []
    bench.deps.openContext = async ({ path }) => {
      mkdirSync(path, { recursive: true })
      writeFileSync(join(path, 'stash.json'), 'a PIN key')
      seen.push(...scratch())
      assert.equal(
        statSync(join(bench.home, 'scratch', scratch()[0])).mode & 0o777,
        0o700
      )
      return fakeContext()
    }
    await capture(declare([declared()]))
    assert.deepEqual(scratch(), [])
    bench.loginError = new Error('down')
    await assert.rejects(capture(declare([declared()])))
    assert.deepEqual(scratch(), [])
    assert.equal(seen.length, 2)
    assert.match(seen[0], new RegExp(`^edge-e2e-secret-${process.pid}-`))
  })

  it('is gone on a signal, which then ends the process', async () => {
    const killed: unknown[] = []
    const proc = Object.assign(new EventEmitter(), {
      pid: process.pid,
      kill: (pid: number, signal?: string | number) => {
        killed.push([pid, signal, scratch()])
        return true
      }
    })
    bench.deps.process = proc as unknown as SecretWorldDeps['process']
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      bench.deps.openContext = async () => {
        assert.equal(scratch().length, 1)
        proc.emit(signal, signal)
        return fakeContext()
      }
      await capture(declare([declared()]))
      assert.deepEqual(killed.pop(), [process.pid, signal, []])
      assert.equal(proc.listenerCount(signal), 0)
    }
  })

  it('is swept for a dead process, and not for one that lives', async () => {
    // A pid no system gives out, and this process's parent:
    const dead = join(bench.home, 'scratch', 'edge-e2e-secret-999999999-aaaaaa')
    const alive = `edge-e2e-secret-${process.ppid}-bbbbbb`
    mkdirSync(join(dead, 'capture'), { recursive: true })
    mkdirSync(join(bench.home, 'scratch', alive))
    mkdirSync(join(bench.home, 'scratch', 'edge-e2e-other-999999999-c'))
    await capture(declare([declared()]))
    assert.deepEqual(scratch(), ['edge-e2e-other-999999999-c', alive].sort())
  })

  it('may be swept by another command first', async t => {
    const { readdirSync: list } = fs
    const gone = 'edge-e2e-secret-999999999-cccccc'
    t.mock.method(fs, 'readdirSync', (...args: [string]) => [
      ...list(...args),
      ...(args[0] === bench.deps.scratchRoot ? [gone] : [])
    ])
    const world = declare([declared()])
    await capture(world)
    assert.notEqual(pinOf(world), undefined)
  })
})

describe('what is printed', () => {
  it('hides direct console lines while edge-core-js is open, and then puts console back', async t => {
    const printed: string[] = []
    const keep = (line: string): void => {
      printed.push(line)
    }
    t.mock.method(console, 'log', keep)
    t.mock.method(console, 'error', keep)
    const before = { ...console }
    bench.deps.openContext = async () => {
      console.error('failed for %s', NORMALIZED, { password: PASSWORD })
      console.info(new Error(`no ${PASSWORD}`))
      console.dir({ name: USERNAME })
      return fakeContext()
    }
    await capture(declare([declared()]))
    assert.equal(printed.length, 3)
    for (const line of printed) holdsNothingPrivate(line)
    assert.match(printed[0], /^failed for <hidden>/)
    assert.deepEqual({ ...console }, before)

    await assert.rejects(
      withHiddenConsole(async () => {
        throw new Error('stopped')
      }),
      /stopped/
    )
    assert.deepEqual({ ...console }, before)
  })

  it('says so when something throws that nothing catches, and goes on', async () => {
    const proc = Object.assign(new EventEmitter(), { pid: process.pid })
    bench.deps.process = proc as unknown as SecretWorldDeps['process']
    bench.deps.openContext = async () => {
      proc.emit('unhandledRejection', new Error('a stray plugin error'))
      return fakeContext()
    }
    await capture(declare([declared()]))
    assert.ok(
      bench.lines.some(line => /unhandled rejection.*stray plugin/.test(line))
    )
    assert.equal(proc.listenerCount('unhandledRejection'), 0)
  })
})

/** Just enough of a currency plugin for a wallet to load, with no network. */
const fakeBitcoin: any = () => ({
  currencyInfo: {
    pluginId: 'bitcoin',
    walletType: 'wallet:bitcoin',
    currencyCode: 'BTC',
    displayName: 'Bitcoin',
    denominations: [{ name: 'BTC', multiplier: '100000000' }],
    addressExplorer: '',
    transactionExplorer: ''
  },
  makeCurrencyTools: async () => ({
    createPrivateKey: async () => ({ bitcoinKey: 'a key' }),
    derivePublicKey: async () => ({ bitcoinKey: 'a public key' }),
    getSplittableTypes: async () => []
  }),
  makeCurrencyEngine: async () => ({
    startEngine: async () => {},
    killEngine: async () => {},
    changeUserSettings: async () => {},
    resyncBlockchain: async () => {},
    addGapLimitAddresses: async () => {},
    getBlockHeight: () => 1,
    getBalance: () => '0',
    getAddresses: async () => [{ publicAddress: BTC_ADDRESS }],
    getFreshAddress: async () => ({ publicAddress: BTC_ADDRESS }),
    getDisplayPublicSeed: async () => '',
    getTransactions: async () => [],
    getNumTransactions: () => 0
  })
})

describe('with the real edge-core-js', () => {
  let user: EdgeFakeUser
  /** The same, before its wallet was deleted. */
  let hiding: EdgeFakeUser
  /** Every line core wrote to `console.info`. */
  let logged: string[]
  /** Closed after each test, since an open one keeps this process going. */
  let worlds: EdgeFakeWorld[] = []

  /** A world that holds the user, its log where `onLog` says, or core's own place for it. */
  const openReal =
    (onWorld: (context: EdgeContext) => void = () => {}, who = user) =>
    async (opts: { onLog?: any }): Promise<EdgeContext> => {
      const world = await makeFakeEdgeWorld([who], { onLog: opts.onLog })
      worlds.push(world)
      const context = await world.makeEdgeContext({
        apiKey: '',
        appId: '',
        plugins: { bitcoin: true }
      })
      onWorld(context)
      return context
    }

  beforeEach(async t => {
    logged = []
    ;(t as any).mock.method(console, 'info', (line: string) => {
      logged.push(line)
    })
    if (user != null) return
    addEdgeCorePlugins({ bitcoin: fakeBitcoin })
    lockEdgeCorePlugins()
    const quiet = { onLog() {} }
    const world = await makeFakeEdgeWorld([], quiet)
    const context = await world.makeEdgeContext({
      apiKey: '',
      appId: '',
      plugins: { bitcoin: true }
    })
    const account = await context.createAccount({
      username: USERNAME,
      password: PASSWORD,
      pin: PIN
    })
    for (const name of ['Coins', 'Spare', 'Old'])
      await account.createCurrencyWallet('wallet:bitcoin', { name })
    const idOf = (name: string): string =>
      Object.values(account.currencyWallets).find(w => w.name === name)?.id ??
      ''
    const [spare, old] = [idOf('Spare'), idOf('Old')]
    const dump = async (): Promise<EdgeFakeUser> => {
      for (const wallet of Object.values(account.currencyWallets))
        await wallet.sync()
      await account.sync()
      return await world.dumpFakeUser(account)
    }
    await account.changeWalletStates({ [spare]: { hidden: true } })
    hiding = await dump()
    await account.changeWalletStates({ [old]: { deleted: true } })
    user = await dump()
    await world.close()
  })

  afterEach(async () => {
    for (const world of worlds) await world.close()
    worlds = []
  })

  it("folds a username as core's fixUsername does", async () => {
    let fix = (username: string): string => username
    await openReal(context => {
      fix = context.fixUsername
    })({ onLog() {} })
    for (const username of [
      USERNAME,
      'e2e-hello-user',
      'A\tB\r\n C',
      '   ',
      ' x',
      'ÀB plain',
      'tab\u00a0like',
      'bell\u0007'
    ]) {
      let expected: string | undefined
      try {
        expected = fix(username)
      } catch {}
      assert.equal(normalizedUsername(username), expected, username)
    }
  })

  it('writes the login log that a capture drops', async () => {
    const context = await openReal()({})
    await context.loginWithPassword(USERNAME, PASSWORD)
    await context.close()
    assert.ok(
      logged.some(line => line.includes('Login: decrypted keys for user'))
    )
  })

  it('sees a hidden and a deleted wallet, and writes nothing to console', async () => {
    const coins = [{ type: 'wallet:bitcoin', name: 'Coins' }]
    bench.deps.walletTimeoutMs = 20000
    const two = [...coins, { type: 'wallet:bitcoin', name: 'Old' }]
    bench.deps.openContext = openReal(undefined, hiding)
    await blocks(
      capture(declare([declared({ wallets: two })])),
      /does not declare: hidden wallet:bitcoin$/
    )
    bench.deps.openContext = openReal()
    await blocks(
      capture(declare([declared({ wallets: coins })])),
      /has a deleted wallet:bitcoin wallet/
    )
    assert.deepEqual(logged, [])
  })
})

describe('checkUnspent', () => {
  const MINUTE = 60_000
  const WORLD = 'secret-checked'

  interface Check {
    roles?: Record<string, string[]>
    histories?: Record<string, FakeHistory>
    /** An EVM wallet's count now, given its captured one and the time since the app stopped. */
    count?: (elapsed: number) => number
    during?: (
      clock: ReturnType<typeof fakeTimeline>
    ) => (command: string) => Promise<void>
    restoreError?: Error
    openError?: Error
    closeError?: Error
    /** Thrown by `deps.nonces` as the nonce reader is made. */
    noncesError?: Error
    signal?: AbortSignal
  }
  const run = async (
    options: Check = {}
  ): Promise<{
    readings: WalletReading[]
    /** Role → its wallets' answers, by plugin id. */
    byRole: Record<string, Record<string, string>>
    reasons: string
    calls: ReturnType<typeof fakeHistoryCli>['calls']
    opened: ReturnType<typeof fakeHistoryCli>['opened']
    closed: number
    clock: ReturnType<typeof fakeTimeline>
    restored: WorldFiles[]
    /** When each count was read, since the app stopped. */
    counted: number[]
    lines: string[]
    /** When each call was made, since the app stopped. */
    times: Array<[string, number]>
    /** What each nonce reader was made with. */
    terms: NonceTerms[]
  }> => {
    const files = secretFiles(WORLD, options.roles)
    const clock = fakeTimeline()
    const times: Array<[string, number]> = []
    const during = options.during?.(clock)
    const fake = fakeHistoryCli(
      files,
      options.histories ?? {},
      clock.now,
      async command => {
        times.push([command, clock.elapsed()])
        await during?.(command)
      }
    )
    const restored: WorldFiles[] = []
    const counted: number[] = []
    const lines: string[] = []
    const terms: NonceTerms[] = []
    const stoppedAt = clock.now()
    const check = checkUnspent(
      {
        say: line => lines.push(line),
        now: clock.now,
        sleep: clock.sleep,
        stackName: 'p07',
        control: {
          restoreWorld: async (world, sent) => {
            assert.equal(world, WORLD)
            if (options.restoreError != null) throw options.restoreError
            restored.push(sent!)
          }
        },
        cli: {
          open: given => {
            if (options.openError != null) throw options.openError
            const session = fake.cli.open(given)
            return {
              ...session,
              close: async () => {
                await session.close()
                if (options.closeError != null) throw options.closeError
              }
            }
          }
        },
        key: { apiKey: 'cli-key', apiSecret: 'ab' },
        nonces: given => {
          terms.push(given)
          if (options.noncesError != null) throw options.noncesError
          return {
            nonce: async (pluginId, address, atLeast) => {
              counted.push(clock.elapsed())
              assert.equal(pluginId, 'ethereum')
              assert.match(address, /^0x[0-9a-f]{40}$/)
              assert.equal(atLeast, NONCE)
              return options.count?.(clock.elapsed()) ?? NONCE
            }
          }
        }
      },
      {
        files,
        stoppedAt,
        dir: join(bench.home, 'unspent'),
        signal: options.signal
      }
    )
    await check.done
    const readings = check.readings()
    const byRole: Record<string, Record<string, string>> = {}
    for (const { role, type, answer, sent } of readings) {
      byRole[role] = byRole[role] ?? {}
      byRole[role][type.replace('wallet:', '')] =
        sent == null ? answer : `${answer} ${sent}`
    }
    // The readings go into lane.json, and the lines to the terminal:
    for (const secret of privateTexts(files))
      for (const text of [JSON.stringify(readings), ...lines])
        assert.ok(!text.includes(secret), text)
    return {
      readings,
      byRole,
      reasons: readings.map(({ reason }) => reason ?? '').join('\n'),
      calls: fake.calls,
      opened: fake.opened,
      closed: fake.closed(),
      clock,
      restored,
      counted,
      lines,
      times,
      terms
    }
  }
  const DOWN = (): never => {
    throw new NonceUnread(
      'no RPC server of ethereum could be read (a: HTTP 500; b: no answer in 10 s)'
    )
  }
  const THREE = { one: ['bitcoin'], two: ['bitcoin'], three: ['bitcoin'] }

  it('reads Bitcoin from its synced history and Ethereum from its count, whatever its sync ratio', async () => {
    const { readings, restored, opened, closed } = await run()
    assert.deepEqual(readings, [
      {
        world: WORLD,
        role: 'user',
        wallet: 'user bitcoin',
        type: 'wallet:bitcoin',
        answer: 'unspent'
      },
      {
        world: WORLD,
        role: 'user',
        wallet: 'user ethereum',
        type: 'wallet:ethereum',
        answer: 'unspent'
      }
    ])
    // Restored once more, with none of the credentials:
    assert.equal(restored.length, 1)
    for (const secret of privateTexts(secretFiles(WORLD)))
      assert.ok(!JSON.stringify(restored).includes(secret), secret)
    assert.deepEqual(opened, [
      {
        stackName: 'p07',
        runDir: join(bench.home, 'unspent'),
        key: { apiKey: 'cli-key', apiSecret: 'ab' },
        answers: false
      }
    ])
    assert.equal(closed, 1)
  })

  it('signs in to every account first, in one session, and names each by its own', async () => {
    const { calls, opened, byRole } = await run({
      roles: THREE,
      histories: {
        two: { ratio: ms => (ms < 25_000 ? 0.5 : 1) }
      }
    })
    assert.equal(opened.length, 1)
    assert.deepEqual(
      calls.map(({ args, role }) => `${args[0]} ${String(role)}`),
      [
        'login-with-password one',
        'login-with-password two',
        'login-with-password three',
        // One and three are read and logged out while two still syncs:
        'currency-wallets one',
        'get-transactions one',
        'logout one',
        'currency-wallets two',
        'currency-wallets three',
        'get-transactions three',
        'logout three',
        'currency-wallets two',
        'currency-wallets two',
        'currency-wallets two',
        'get-transactions two',
        'logout two'
      ]
    )
    for (const { args, env, role } of calls) {
      const text = args.join(' ')
      assert.ok(!text.includes('sess_'), text)
      assert.ok(!text.includes('Pa55'), text)
      assert.deepEqual(
        Object.keys(env),
        args[0] === 'login-with-password'
          ? ['EDGE_CLI_PASSWORD']
          : ['EDGE_CLI_SESSION']
      )
      if (args[0] !== 'login-with-password')
        assert.equal(env.EDGE_CLI_SESSION, `sess_${String(role)}`)
    }
    assert.deepEqual(calls[4].args, [
      'get-transactions',
      '--wallet-id=wallet-id-one-bitcoin',
      '--start-date=2026-12-20T08:00:00.000Z',
      `--end-date=${new Date(
        Date.parse('2026-12-20T12:00:00.000Z') + 24 * 60 * MINUTE
      ).toISOString()}`,
      '--limit=0',
      '--spam-threshold=0'
    ])
    assert.deepEqual(byRole, {
      one: { bitcoin: 'unspent' },
      two: { bitcoin: 'unspent' },
      three: { bitcoin: 'unspent' }
    })
  })

  it('reads seven slow accounts in the time of one', async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const { readings, clock } = await run({
      roles: Object.fromEntries(names.map(name => [name, ['bitcoin']])),
      histories: Object.fromEntries(
        names.map(name => [
          name,
          { ratio: (ms: number) => (ms < 4 * MINUTE ? 0.9 : 1) }
        ])
      )
    })
    assert.deepEqual(
      readings.map(({ answer }) => answer),
      names.map(() => 'unspent')
    )
    assert.ok(clock.elapsed() < 6 * MINUTE, String(clock.elapsed()))
    assert.ok(clock.waits.every(ms => ms === UNSPENT_POLL_MS))
    assert.equal(UNSPENT_POLL_MS, 10_000)
  })

  it('counts each outgoing transaction since the capture once, of the coin and of each token', async () => {
    const { byRole, calls } = await run({
      roles: { ...THREE, four: ['bitcoin'], five: ['bitcoin'] },
      histories: {
        one: SPENT,
        two: {
          enabledTokenIds: ['tok1'],
          detectedTokenIds: ['tok1', 'tok2'],
          transactions: [
            { txid: 'b', isSend: true, tokenId: 'tok2' },
            { txid: 'b', isSend: true },
            { txid: 'c', isSend: true, tokenId: 'tok1' }
          ]
        },
        three: { transactions: [{ txid: 'd', isSend: false }] },
        // Dated by blocks whose stamps trail the real time, or lead it:
        four: {
          transactions: [
            { txid: 'e', isSend: true, date: '2026-12-20T08:00:01.000Z' },
            { txid: 'f', isSend: true, date: '2026-12-20T13:00:00.000Z' }
          ]
        },
        five: {
          transactions: [
            { txid: 'g', isSend: true, date: '2026-12-20T07:59:59.000Z' }
          ]
        }
      }
    })
    assert.deepEqual(byRole, {
      one: { bitcoin: 'spent 1' },
      two: { bitcoin: 'spent 2' },
      three: { bitcoin: 'unspent' },
      four: { bitcoin: 'spent 2' },
      five: { bitcoin: 'unspent' }
    })
    assert.deepEqual(
      calls
        .filter(
          ({ args, role }) => args[0] === 'get-transactions' && role === 'two'
        )
        .map(({ args }) => args[2]),
      [
        '--start-date=2026-12-20T08:00:00.000Z',
        '--token-id=tok1',
        '--token-id=tok2'
      ]
    )
  })

  it('leaves unread the history wallets of the account that fails, and no other', async () => {
    const roles = {
      bad: ['bitcoin', 'litecoin', 'ethereum'],
      good: ['bitcoin']
    }
    const BAD = {
      bitcoin: 'unread',
      litecoin: 'unread',
      ethereum: 'unspent'
    }
    const cases: Array<[FakeHistory, RegExp]> = [
      [
        { fails: 'login-with-password' },
        /^login-with-password exited 4 with REFUSED$/m
      ],
      [
        { fails: 'currency-wallets' },
        /^currency-wallets exited 4 with REFUSED$/m
      ],
      [
        { fails: 'get-transactions' },
        /^get-transactions exited 4 with REFUSED$/m
      ],
      [
        { missing: true },
        /^not synced 5 minutes after its sign-in: wallet:bitcoin is missing$/m
      ],
      // `syncRatio` says 100% of this one:
      [
        { ratio: () => 0.996 },
        /^not synced 5 minutes after its sign-in: wallet:bitcoin has synced to 0\.996, wallet:litecoin has synced to 0\.996$/m
      ]
    ]
    for (const [bad, pattern] of cases) {
      const { byRole, reasons, closed, clock } = await run({
        roles,
        histories: { bad }
      })
      assert.deepEqual(byRole, { bad: BAD, good: { bitcoin: 'unspent' } })
      assert.match(reasons, pattern)
      assert.equal(closed, 1)
      if (bad.ratio != null || bad.missing === true)
        assert.equal(clock.elapsed(), UNSPENT_SYNC_MS)
    }
  })

  it('waits for a wallet listed without a sync status, and then leaves it unread', async () => {
    const { byRole, reasons, clock } = await run({
      roles: { user: ['bitcoin'] },
      histories: { user: { noSyncStatus: true } }
    })
    assert.deepEqual(byRole, { user: { bitcoin: 'unread' } })
    assert.match(reasons, /wallet:bitcoin has synced to 0$/)
    assert.equal(clock.elapsed(), UNSPENT_SYNC_MS)
  })

  it('gives each account five minutes from its own sign-in', async () => {
    // Two sign-ins of 3 minutes; the second account syncs 4.5 minutes after
    // its own, which is 7.5 after the first's:
    const { byRole } = await run({
      roles: { one: ['bitcoin'], two: ['bitcoin'] },
      histories: { two: { ratio: ms => (ms < 4.5 * MINUTE ? 0.5 : 1) } },
      during: clock => async command => {
        if (command === 'login-with-password') await clock.sleep(3 * MINUTE)
      }
    })
    assert.deepEqual(byRole, {
      one: { bitcoin: 'unspent' },
      two: { bitcoin: 'unspent' }
    })
  })

  it('keeps the spend of a token it found when the next token cannot be read', async () => {
    let reads = 0
    const { byRole, lines } = await run({
      roles: { user: ['bitcoin'] },
      histories: {
        user: {
          enabledTokenIds: ['tok1', 'tok2'],
          transactions: [{ txid: 'a', isSend: true, tokenId: 'tok1' }]
        }
      },
      during: () => async command => {
        if (command === 'get-transactions' && ++reads === 3)
          throw new Error('gone')
      }
    })
    assert.deepEqual(byRole, { user: { bitcoin: 'spent 1' } })
    assert.deepEqual(lines, [
      `world ${WORLD}: get-transactions did not run: gone`
    ])
  })

  it('stops where its signal finds it, and keeps what it had read', async () => {
    const cancel = new AbortController()
    const { byRole, reasons, clock, calls, closed, terms } = await run({
      roles: { spender: ['bitcoin'], slow: ['bitcoin', 'ethereum'] },
      histories: {
        spender: SPENT,
        slow: NEVER_SYNCS
      },
      count: () => NONCE + 1,
      during: clock => async command => {
        // Cut off while it waits to ask again:
        if (command === 'currency-wallets' && clock.elapsed() >= 70_000)
          setImmediate(() => {
            cancel.abort(new Error('the check stopped: stray'))
          })
      },
      signal: cancel.signal
    })
    assert.deepEqual(byRole, {
      spender: { bitcoin: 'spent 1' },
      slow: { bitcoin: 'unread', ethereum: 'spent 1' }
    })
    assert.match(reasons, /^the check stopped: stray$/m)
    // It asked nothing more, and waited no more:
    assert.equal(calls.at(-1)?.args[0], 'currency-wallets')
    assert.ok(clock.elapsed() < 80_000, String(clock.elapsed()))
    assert.equal(closed, 1)
    // The nonce reader waits on the check's own pause, which the signal ends:
    assert.equal(terms.length, 1)
    const { sleep } = terms[0]
    assert.equal(typeof sleep, 'function')
    await assert.rejects(sleep!(1000), /^Error: the check stopped: stray$/)
  })

  it('opens no session and reads no count once it has been stopped', async () => {
    const cancel = new AbortController()
    cancel.abort(new Error('the check stopped: stray'))
    const { readings, opened, counted } = await run({ signal: cancel.signal })
    assert.deepEqual(
      readings.map(({ answer, reason }) => [answer, reason]),
      [
        ['unread', 'the check stopped: stray'],
        ['unread', 'the check stopped: stray']
      ]
    )
    assert.equal(opened.length, 0)
    assert.deepEqual(counted, [])
  })

  it('gives the error of a part that fails as the reason of what it left unread', async () => {
    const { readings } = await run({
      noncesError: new Error('no nonce reader')
    })
    assert.deepEqual(
      readings.map(({ type, answer, reason }) => [type, answer, reason]),
      [
        ['wallet:bitcoin', 'unspent', undefined],
        ['wallet:ethereum', 'unread', 'no nonce reader']
      ]
    )
  })

  it('makes no CLI call after its cut, and signs nothing out', async () => {
    const STOP = 'the check stopped: stray'
    const cutAt =
      (command: string, nth: number) => (cancel: AbortController) => () => {
        let seen = 0
        return async (asked: string) => {
          if (asked === command && ++seen === nth) cancel.abort(new Error(STOP))
        }
      }
    const cases: Array<{
      roles: Record<string, string[]>
      cut: ReturnType<typeof cutAt>
      made: string[]
    }> = [
      // Cut during the first sign-in: the second account is never signed in to.
      {
        roles: { one: ['bitcoin'], two: ['bitcoin'] },
        cut: cutAt('login-with-password', 1),
        made: ['login-with-password']
      },
      // Cut during a history: no other history, and no sign-out.
      {
        roles: { one: ['bitcoin', 'litecoin'] },
        cut: cutAt('get-transactions', 1),
        made: ['login-with-password', 'currency-wallets', 'get-transactions']
      },
      // Cut during the last history: no sign-out.
      {
        roles: { one: ['bitcoin', 'litecoin'] },
        cut: cutAt('get-transactions', 2),
        made: [
          'login-with-password',
          'currency-wallets',
          'get-transactions',
          'get-transactions'
        ]
      }
    ]
    for (const { roles, cut, made } of cases) {
      const cancel = new AbortController()
      const { calls, reasons } = await run({
        roles,
        during: cut(cancel),
        signal: cancel.signal
      })
      assert.deepEqual(
        calls.map(({ args }) => args[0]),
        made
      )
      // Both histories were read before the last cut, so neither is unread:
      if (made.length < 4) assert.match(reasons, new RegExp(`^${STOP}$`, 'm'))
      else assert.equal(reasons.includes(STOP), false)
    }
  })

  it('reads no count after its cut, and keeps its reason for the one it cut', async () => {
    const STOP = 'the check stopped: stray'
    const roles = { one: ['ethereum'], two: ['ethereum'] }
    // Cut during the first count, which answers:
    let cancel = new AbortController()
    const answered = await run({
      roles,
      count: () => {
        cancel.abort(new Error(STOP))
        return NONCE
      },
      signal: cancel.signal
    })
    assert.equal(answered.counted.length, 1)
    assert.deepEqual(answered.byRole, {
      one: { ethereum: 'unspent' },
      two: { ethereum: 'unread' }
    })
    // Cut during the first count, which fails: its reason is the cut's.
    cancel = new AbortController()
    const failed = await run({
      roles,
      count: () => {
        cancel.abort(new Error(STOP))
        throw new NonceUnread('no RPC server of ethereum could be read')
      },
      signal: cancel.signal
    })
    assert.equal(failed.counted.length, 1)
    assert.deepEqual(
      failed.readings.map(({ answer, reason }) => [answer, reason]),
      [
        ['unread', STOP],
        ['unread', STOP]
      ]
    )
  })

  it('keeps a spend it found when a later read of the account fails', async () => {
    let reads = 0
    const { byRole } = await run({
      roles: { user: ['bitcoin', 'litecoin'] },
      histories: { user: SPENT },
      during: () => async command => {
        if (command === 'get-transactions' && ++reads === 2)
          throw new Error('gone')
      }
    })
    assert.deepEqual(byRole, {
      user: { bitcoin: 'spent 1', litecoin: 'unread' }
    })
  })

  it('reports an answer of another shape, and a session that does not log out or close', async () => {
    const odd = await run({
      histories: { user: { enabledTokenIds: [5 as unknown as string] } }
    })
    assert.equal(odd.byRole.user.bitcoin, 'unread')
    assert.match(odd.reasons, /currency-wallets answered an unexpected shape/)
    const { byRole, lines } = await run({
      histories: { user: { fails: 'logout' } },
      closeError: new Error('stuck')
    })
    assert.equal(byRole.user.bitcoin, 'unspent')
    assert.deepEqual(lines, [
      `world ${WORLD}: logout exited 4 with REFUSED`,
      'the CLI session did not close: stuck'
    ])
  })

  it('gives up after 20 minutes on every account not yet read', async () => {
    const roles = Object.fromEntries(
      ['a', 'b', 'c', 'd', 'e', 'f'].map(name => [name, ['bitcoin']])
    )
    // Six sign-ins of 3 minutes, then a first account whose read takes 3 more:
    const slow = await run({
      roles,
      during: clock => async command => {
        if (command === 'login-with-password' || command === 'get-transactions')
          await clock.sleep(3 * MINUTE)
      }
    })
    const late = 'not read within 20 minutes in all'
    assert.deepEqual(
      slow.readings.map(({ answer, reason }) => [answer, reason]),
      [['unspent', undefined], ...Array(5).fill(['unread', late])]
    )
    assert.equal(slow.closed, 1)
    // It signs in to no more once the time is up:
    const slower = await run({
      roles,
      during: clock => async () => {
        await clock.sleep(5 * MINUTE)
      }
    })
    assert.equal(slower.calls.length, 4)
    assert.ok(slower.readings.every(({ reason }) => reason === late))
    assert.equal(slower.closed, 1)
  })

  it('keeps the EVM answers when the restore or the session fails', async () => {
    const restore = await run({ restoreError: new Error('no CouchDB') })
    assert.deepEqual(restore.byRole.user, {
      bitcoin: 'unread',
      ethereum: 'unspent'
    })
    assert.match(restore.reasons, /^the restore failed: no CouchDB$/m)
    assert.equal(restore.opened.length, 0)
    const open = await run({
      openError: new Error('no home'),
      count: () => NONCE + 1
    })
    assert.deepEqual(open.byRole.user, {
      bitcoin: 'unread',
      ethereum: 'spent 1'
    })
    assert.match(open.reasons, /^the CLI session failed: no home$/m)
  })

  it('reads a count once a minute has passed since the app stopped, and finds what was mined by then', async () => {
    const unspent = await run()
    assert.deepEqual(unspent.counted, [EVM_SETTLE_MS])
    assert.equal(EVM_SETTLE_MS, 60_000)
    // From a block stamped that late, however far the server lags:
    assert.deepEqual(
      unspent.terms.map(({ after }) => after),
      [unspent.clock.now() - unspent.clock.elapsed() + EVM_SETTLE_MS]
    )
    const minedAt = (at: number) => (elapsed: number) =>
      elapsed >= at ? NONCE + 2 : NONCE
    const within = await run({ count: minedAt(59_000) })
    assert.equal(within.byRole.user.ethereum, 'spent 2')
    // One mined later is found by the next check of the same blob:
    const after = await run({ count: minedAt(61_000) })
    assert.equal(after.byRole.user.ethereum, 'unspent')
    const next = await run({ count: () => NONCE + 2 })
    assert.equal(next.byRole.user.ethereum, 'spent 2')
  })

  it('could not check an EVM wallet whose servers both fail, and says which', async () => {
    const { byRole, reasons } = await run({ count: DOWN })
    assert.deepEqual(byRole.user, {
      bitcoin: 'unspent',
      ethereum: 'could not check'
    })
    assert.match(reasons, /a: HTTP 500; b: no answer in 10 s/)
    // Only failed servers are; anything else leaves it unread:
    const broken = await run({
      count: () => {
        throw new Error('a bug')
      }
    })
    assert.equal(broken.byRole.user.ethereum, 'unread')
  })

  describe('in a process that a signal ends', () => {
    /**
     * The CLI's two scripts, as they matter here: the first call leaves a
     * detached engine behind, which writes in the home, and makes it again if
     * it must, for as long as it lives.
     */
    const ENGINE = `
      const fs = require('fs'), { join } = require('path')
      fs.writeFileSync(process.env.MARKS + '/engine', String(process.pid))
      setInterval(() => {
        fs.mkdirSync(join(process.env.HOME, 'data'), { recursive: true })
        fs.writeFileSync(join(process.env.HOME, 'data', 'cache'), 'bc1qaddress')
      }, 1)`
    const cliOf = (marks: string, hangs: boolean): string => `
      const fs = require('fs'), { join } = require('path')
      const env = { ...process.env, MARKS: ${JSON.stringify(marks)} }
      if (process.argv.includes('login-with-password')) {
        fs.writeFileSync(join(env.HOME, 'session.json'), process.argv.join(' '))
        fs.writeFileSync(env.MARKS + '/client', String(process.pid))
        require('child_process').spawn(
          process.execPath, [join(__dirname, 'edgeEngine.js')],
          { detached: true, env, stdio: 'ignore' }
        ).unref()
        if (${String(hangs)}) setInterval(() => {}, 1000)
        else console.log('{"sessionId":"sess_1"}')
      } else {
        fs.writeFileSync(env.MARKS + '/asked', '')
        console.log(JSON.stringify({ currencyWallets: [] }))
      }`
    /** Runs the check with the real `buildEdgeCli`, until it is stopped. */
    const CHECK = `
      const [runner, home] = process.argv.slice(2)
      const { buildEdgeCli } = require(runner + '/edgeCli')
      const { execFile } = require(runner + '/exec')
      const { checkUnspent } = require(runner + '/secretWorlds')
      const { secretFiles } = require(runner + '/test/fakeSecretWorld')
      const main = async () => {
        const cli = await buildEdgeCli(home + '/built', {
          exec: async (file, ...rest) => file === 'npm'
            ? { code: 0, stdout: '', stderr: '' }
            : await execFile(file, ...rest),
          say: console.log,
          tmp: home + '/tmp'
        })
        await checkUnspent(
          {
            say: console.log,
            now: Date.now,
            sleep: async ms => await new Promise(resolve => setTimeout(resolve, ms)),
            stackName: 'p07',
            control: { restoreWorld: async () => {} },
            cli,
            key: { apiKey: 'cli-key', apiSecret: 'ab' }
          },
          {
            files: secretFiles('secret-killed', { user: ['bitcoin'] }),
            stoppedAt: Date.now(),
            dir: home + '/unspent'
          }
        ).done
      }
      main().then(() => console.log('the check ended'), console.error)`
    const wait = async (what: string, done: () => boolean): Promise<void> => {
      for (const ends = Date.now() + 20_000; !done(); ) {
        assert.ok(Date.now() < ends, `no ${what} in 20 s`)
        await new Promise(resolve => setTimeout(resolve, 10))
      }
    }

    const cases: Array<{
      name: string
      signals: NodeJS.Signals[]
      hangs?: boolean
    }> = [
      { name: 'SIGINT', signals: ['SIGINT'] },
      { name: 'SIGHUP', signals: ['SIGHUP'] },
      {
        name: 'SIGTERM, while a call that started an engine has not answered',
        signals: ['SIGTERM'],
        hangs: true
      },
      { name: 'SIGINT, with SIGTERM after it', signals: ['SIGINT', 'SIGTERM'] }
    ]
    for (const { name, signals, hangs = false } of cases)
      it(`ends its CLI session and removes its home on ${name}`, async t => {
        const at = (...parts: string[]): string => join(bench.home, ...parts)
        const marks = at('marks')
        for (const dir of [marks, at('tmp')]) mkdirSync(dir)
        mkdirSync(at('built', 'lib'), { recursive: true })
        writeFileSync(at('built', 'config.json'), '{"corePlugins":{}}')
        writeFileSync(at('built', 'lib', 'edgeCli.js'), cliOf(marks, hangs))
        writeFileSync(at('built', 'lib', 'edgeEngine.js'), ENGINE)
        writeFileSync(at('check.js'), CHECK)
        const child = spawn(
          process.execPath,
          [
            '-r',
            'sucrase/register',
            at('check.js'),
            join(CHECKOUT, 'e2e', 'runner'),
            bench.home
          ],
          { cwd: CHECKOUT, stdio: ['ignore', 'pipe', 'pipe'] }
        )
        let said = ''
        for (const pipe of [child.stdout, child.stderr])
          pipe.on('data', (chunk: Buffer) => (said += String(chunk)))
        const pidIn = (mark: string): number =>
          Number(readFileSync(join(marks, mark), 'utf8'))
        t.after(() => {
          child.kill('SIGKILL')
          if (!existsSync(join(marks, 'engine'))) return
          try {
            process.kill(pidIn('engine'), 'SIGKILL')
          } catch {}
        })
        const exit = once(child, 'exit')
        await wait('engine', () => existsSync(join(marks, 'engine')))
        if (!hangs) await wait('call', () => existsSync(join(marks, 'asked')))
        const [home] = readdirSync(at('tmp'))
        assert.equal(statSync(at('tmp', home)).mode & 0o777, 0o700)
        assert.match(
          readFileSync(at('tmp', home, 'session.json'), 'utf8'),
          /secret keeper user/
        )

        for (const signal of signals) child.kill(signal)
        const [code, signal] = await exit
        assert.equal(code, null, said)
        assert.ok(signals.includes(signal), `${String(signal)}\n${said}`)
        assert.deepEqual(readdirSync(at('tmp')), [], said)
        assert.deepEqual(
          readdirSync(at('built', 'lib')).filter(name =>
            name.startsWith('e2e-cli-')
          ),
          []
        )
        for (const mark of ['client', 'engine'])
          await wait(`end of the ${mark}`, () => !pidAlive(pidIn(mark)))
        assert.doesNotMatch(said, /the check ended/)
      })
  })

  it('never signs in to an account with EVM wallets alone', async () => {
    const mixed = await run({
      roles: { evm: ['ethereum'], user: ['bitcoin'] }
    })
    assert.ok(mixed.calls.length > 0)
    assert.ok(mixed.calls.every(({ role }) => role === 'user'))
    const alone = await run({ roles: { evm: ['ethereum'] } })
    assert.deepEqual(alone.byRole, { evm: { ethereum: 'unspent' } })
    assert.equal(alone.opened.length, 0)
    assert.equal(alone.restored.length, 0)
  })
})
