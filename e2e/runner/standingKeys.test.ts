import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import type { CliResult } from '../core/cliCalls'
import { BlockedError, HarnessError } from '../core/result'
import { loginIdToBase64 } from '../core/worlds'
import { buildEdgeCli } from './edgeCli'
import { Blocked } from './errors'
import type { LaneAccount } from './freshAccount'
import { loadSpec } from './load'
import { forgetAll, hide, isRemembered } from './redact'
import { runTest } from './run'
import type { WorldStore } from './secretWorlds'
import {
  asStandingIndex,
  asStandingKey,
  makeStandingKeys,
  STANDING_INDEX
} from './standingKeys'
import { fakeMason } from './test/fakeMason'
import { fixtureCheckout, runDeps, TESTING_KEY } from './test/fakeRun'
import { fakeSpaces } from './test/fakes'

const BUCKET = 'fixture-bucket'
const OBJECT = 'standing-keys/bitcoin-1.json'

/** A plugin key object of the shape core keeps, made up for the tests. */
const KEYS = {
  bitcoinXpriv: 'tprv8standingtestkeymaterialnotarealkey0001',
  format: 'bip84',
  coinType: 0,
  imported: true,
  note: 'first line of a two-line value\nsecond line of that value'
}
const KEY_JSON = JSON.stringify(KEYS)
/** Every value no file or line may hold. */
const SECRETS = [
  KEY_JSON,
  KEYS.bitcoinXpriv,
  KEYS.note,
  'first line of a two-line value',
  'second line of that value'
]
/** The other side of a transaction, which an answer holds and nothing remembers. */
const THEIRS = 'bc1qtheothersideofthestandingwallet'

const standingObject = (over: object = {}): object => ({
  walletType: 'wallet:bitcoin',
  keys: KEYS,
  transactions: 7,
  ...over
})

const INDEX = {
  keys: [
    {
      object: 'standing-keys/ethereum-1.json',
      walletType: 'wallet:ethereum',
      transactions: 3
    },
    { object: OBJECT, walletType: 'wallet:bitcoin', transactions: 7 },
    {
      object: 'standing-keys/bitcoin-2.json',
      walletType: 'wallet:bitcoin',
      transactions: 9
    }
  ]
}

type Answer = Partial<CliResult>

/** The account the CLI is signed in to, as `account-info` answers it. */
const CLI_LOGIN_ID = 'BukQL2gQNYcc7Hv4fWXp3mJbPGyCMA8zyxEx3KnnFrS2'

/** The lane's shared account, made up for the tests. */
const laneOf = (loginId: string): LaneAccount => ({
  account: {
    username: 'lane-user',
    password: 'lane-password',
    pin: '1111',
    loginId,
    sessionId: 'session-1'
  }
})

interface Bench {
  spaces: ReturnType<typeof fakeSpaces>
  store: () => Promise<WorldStore>
  stores: number
  /** Each call and the variables it had, and each withhold, in order. */
  events: Array<{ args: string[]; env: Record<string, string> } | 'withhold'>
  /** Whether the key was remembered when each call ran. */
  rememberedAt: boolean[]
  take: (walletType?: string) => Promise<unknown>
}

/** The importer over a fake Space and a scripted CLI. */
function bench(
  answers: Record<string, () => Answer> = {},
  objects: Record<string, unknown> = {
    [STANDING_INDEX]: INDEX,
    [OBJECT]: standingObject()
  },
  laneAccount?: LaneAccount
): Bench {
  const spaces = fakeSpaces()
  spaces.putObject = async () => {
    throw new Error('the bucket is written to')
  }
  for (const [name, value] of Object.entries(objects))
    spaces.objects.set(
      `${BUCKET}/${name}`,
      Buffer.from(typeof value === 'string' ? value : JSON.stringify(value))
    )
  const known: Record<string, () => Answer> = {
    'create-wallet': () => ({ stdout: '{"walletId":"standing-wallet-1="}' }),
    'wait-for-all-wallets': () => ({ stdout: '{"unloadedWallets":[]}' }),
    'currency-wallets': () => ({
      stdout: JSON.stringify({
        currencyWallets: [{ walletId: 'standing-wallet-1=', name: null }],
        unloadedWallets: []
      })
    }),
    'rename-wallet': () => ({ stdout: '{}' }),
    'account-info': () => ({
      stdout: JSON.stringify({ rootLoginId: CLI_LOGIN_ID })
    }),
    ...answers
  }
  const b: Bench = {
    spaces,
    stores: 0,
    events: [],
    rememberedAt: [],
    store: async () => {
      ++b.stores
      return { s3: spaces, space: { key: TESTING_KEY, bucket: BUCKET } }
    },
    take: async walletType => await standingKeys(walletType ?? 'wallet:bitcoin')
  }
  const standingKeys = makeStandingKeys({
    cli: {
      run: async (args, env) => {
        b.events.push({ args, env })
        b.rememberedAt.push(isRemembered(KEY_JSON))
        return { code: 0, stdout: '', stderr: '', ...known[args[0]]() }
      },
      withholdAnswers: () => {
        b.events.push('withhold')
      }
    },
    store: b.store,
    laneAccount
  })
  return b
}

/** What a failed call threw, which must be of the class given. */
async function failure(
  b: Bench,
  kind: typeof BlockedError | typeof HarnessError,
  walletType?: string
): Promise<string> {
  const error = await b.take(walletType).then(
    () => undefined,
    (error: unknown) => error
  )
  assert.ok(error instanceof kind, String(error))
  // A BlockedError is no HarnessError, nor the other way round:
  assert.ok(
    !(error instanceof (kind === BlockedError ? HarnessError : BlockedError))
  )
  for (const secret of SECRETS) assert.ok(!error.message.includes(secret))
  return error.message
}

afterEach(() => {
  forgetAll()
})

describe('standingKeys', () => {
  it("imports the type's first key, waits for the wallet, names it, and answers it without the key", async () => {
    const b = bench()
    const wallet = await b.take()
    assert.deepEqual(wallet, {
      walletId: 'standing-wallet-1=',
      name: 'Standing keys',
      transactions: 7
    })
    assert.ok(!JSON.stringify(wallet).includes(KEYS.bitcoinXpriv))
    assert.deepEqual(b.events, [
      'withhold',
      {
        args: ['create-wallet', '--type=wallet:bitcoin', '--keys=@env'],
        env: { EDGE_CLI_WALLET_KEYS: KEY_JSON }
      },
      { args: ['wait-for-all-wallets'], env: {} },
      { args: ['currency-wallets'], env: {} },
      {
        args: [
          'rename-wallet',
          '--wallet-id=standing-wallet-1=',
          '--name=Standing keys'
        ],
        env: {}
      }
    ])
  })

  it('has the key and each long value and line remembered before create-wallet runs', async () => {
    const b = bench()
    await b.take()
    assert.equal(b.rememberedAt[0], true)
    for (const secret of SECRETS) assert.ok(isRemembered(secret), secret)
    assert.equal(hide(`typed ${KEYS.bitcoinXpriv}`), 'typed <hidden>')
  })

  it('reads the Space with the signed getObject only, through one store, and writes nothing', async () => {
    const b = bench()
    const read: string[] = []
    const getObject = b.spaces.getObject
    b.spaces.getObject = async (key, bucket, object) => {
      assert.deepEqual(key, TESTING_KEY)
      read.push(`${bucket}/${object}`)
      return await getObject(key, bucket, object)
    }
    await b.take()
    await b.take()
    assert.deepEqual(read, [
      `${BUCKET}/${STANDING_INDEX}`,
      `${BUCKET}/${OBJECT}`,
      `${BUCKET}/${STANDING_INDEX}`,
      `${BUCKET}/${OBJECT}`
    ])
    assert.equal(b.stores, 1)
    assert.deepEqual(b.spaces.puts, [])
  })

  it('blocks, naming the object and quoting none of it, when a key is not there or not right', async () => {
    const cases: Array<[Record<string, unknown>, string, string?]> = [
      [
        {},
        `the testing Space has no ${STANDING_INDEX}: the standing keys were never stored`
      ],
      [
        { [STANDING_INDEX]: 'not json' },
        `${STANDING_INDEX} is not a standing key index: it is not JSON`
      ],
      [
        { [STANDING_INDEX]: { keys: 'none' } },
        `${STANDING_INDEX} is not a standing key index: it has no keys list`
      ],
      [
        {
          [STANDING_INDEX]: {
            keys: [
              {
                object: '../escape.json',
                walletType: 'wallet:bitcoin',
                transactions: 7
              }
            ]
          }
        },
        `${STANDING_INDEX} is not a standing key index: its entry 0 is not an object name and a wallet type`
      ],
      [
        { [STANDING_INDEX]: INDEX },
        `${STANDING_INDEX} lists no wallet:litecoin key`,
        'wallet:litecoin'
      ],
      [{ [STANDING_INDEX]: INDEX }, `the testing Space has no ${OBJECT}`],
      [
        { [STANDING_INDEX]: INDEX, [OBJECT]: `{"keys":${KEY_JSON}` },
        `${OBJECT} is not JSON`
      ],
      [
        {
          [STANDING_INDEX]: INDEX,
          [OBJECT]: standingObject({ walletType: 'wallet:litecoin' })
        },
        `${OBJECT} is not a wallet:bitcoin key`
      ],
      [
        {
          [STANDING_INDEX]: INDEX,
          [OBJECT]: standingObject({
            keys: { ...KEYS, dataKey: 'storagekeyofthetesterwallet' }
          })
        },
        `${OBJECT} is not a standing key: its keys hold dataKey`
      ],
      [
        {
          [STANDING_INDEX]: INDEX,
          [OBJECT]: standingObject({ transactions: 120 })
        },
        `${OBJECT} is not a standing key: its transactions is not a whole number from 2 to 99`
      ]
    ]
    for (const [objects, said, walletType] of cases) {
      const b = bench({}, objects)
      assert.equal(
        await failure(b, BlockedError, walletType),
        `Standing keys: ${said}`
      )
      assert.deepEqual(b.events, [])
    }
  })

  it('remembers what a malformed key object holds, before it refuses it', async () => {
    const b = bench(
      {},
      {
        [STANDING_INDEX]: INDEX,
        [OBJECT]: standingObject({
          keys: { ...KEYS, nested: { more: ['a value inside a list'] } }
        })
      }
    )
    assert.equal(
      await failure(b, BlockedError),
      `Standing keys: ${OBJECT} is not a standing key: its keys' nested is not a string, number or boolean`
    )
    assert.ok(isRemembered(KEYS.bitcoinXpriv))
    assert.ok(isRemembered('a value inside a list'))
    const torn = bench(
      {},
      { [STANDING_INDEX]: INDEX, [OBJECT]: `${KEY_JSON}x` }
    )
    await failure(torn, BlockedError)
    assert.ok(isRemembered(`${KEY_JSON}x`))
  })

  it('is a harness error naming the command, and quoting no output, when the CLI fails', async () => {
    const envelope = JSON.stringify({
      error: {
        code: 'NETWORK_ERROR',
        message: `lost ${KEYS.bitcoinXpriv}`,
        status: 503
      }
    })
    const cases: Array<[Record<string, () => Answer>, string]> = [
      [
        { 'create-wallet': () => ({ code: 5, stderr: envelope }) },
        'create-wallet exited 5 with NETWORK_ERROR'
      ],
      [
        { 'create-wallet': () => ({ code: 1, stdout: KEY_JSON }) },
        'create-wallet exited 1'
      ],
      [
        {
          'create-wallet': () => ({
            stdout: `{"other":"${KEYS.bitcoinXpriv}"}`
          })
        },
        'create-wallet answered no walletId'
      ],
      [
        { 'wait-for-all-wallets': () => ({ code: 1, killed: true }) },
        'wait-for-all-wallets was killed at its time limit'
      ],
      [
        {
          'wait-for-all-wallets': () => ({
            stdout:
              '{"unloadedWallets":[{"walletId":"standing-wallet-1=","walletType":"wallet:bitcoin"}]}'
          })
        },
        'the imported wallet did not load'
      ],
      [
        { 'currency-wallets': () => ({ stdout: '{"currencyWallets":[]}' }) },
        'the imported wallet did not load'
      ],
      [
        { 'create-wallet': () => ({ stdout: '{"walletId":""}' }) },
        'create-wallet answered no walletId'
      ],
      [
        { 'wait-for-all-wallets': () => ({ stdout: '{}' }) },
        'wait-for-all-wallets answered no list of unloaded wallets'
      ],
      [
        {
          'currency-wallets': () => ({
            stdout: `{"currencyWallets":[{"name":"${THEIRS}"}]}`
          })
        },
        'currency-wallets answered no list of wallets'
      ],
      [{ 'rename-wallet': () => ({ code: 2 }) }, 'rename-wallet exited 2']
    ]
    for (const [answers, said] of cases) {
      assert.equal(
        await failure(bench(answers), HarnessError),
        `Standing keys: ${said}`
      )
    }
  })

  it('is a harness error when the Space cannot be read', async () => {
    const b = bench()
    b.spaces.getObject = async () => {
      throw new Error(`reading ${STANDING_INDEX} answered 503`)
    }
    assert.equal(
      await failure(b, HarnessError),
      `Standing keys: reading ${STANDING_INDEX} answered 503`
    )
  })

  it("refuses to import into the lane's shared account, before it reads the Space", async () => {
    const b = bench(undefined, undefined, laneOf(loginIdToBase64(CLI_LOGIN_ID)))
    assert.equal(
      await failure(b, HarnessError),
      "Standing keys: the CLI is signed in to the lane's shared account, which later scenarios use; import the key into an account of the scenario's own"
    )
    assert.equal(b.stores, 0)
    assert.deepEqual(b.events, [{ args: ['account-info'], env: {} }])
  })

  it('imports into an account of the scenario while the lane has a shared one', async () => {
    const b = bench(
      undefined,
      undefined,
      laneOf('c2hhcmVkLWxhbmUtYWNjb3VudA==')
    )
    assert.equal((await b.take()) != null, true)
    const first = b.events[0]
    assert.deepEqual(first, { args: ['account-info'], env: {} })
    assert.ok(
      b.events.some(
        event => event !== 'withhold' && event.args[0] === 'create-wallet'
      )
    )
  })

  it('is a harness error when account-info answers no login id, or one that is not', async () => {
    const cases: Array<[string, string]> = [
      ['{}', 'account-info answered no rootLoginId'],
      ['{"rootLoginId":7}', 'account-info answered no rootLoginId'],
      [
        '{"rootLoginId":"0OIl"}',
        'account-info answered a rootLoginId that is not a login id'
      ]
    ]
    for (const [stdout, said] of cases) {
      const b = bench(
        { 'account-info': () => ({ stdout }) },
        undefined,
        laneOf('c2hhcmVkLWxhbmUtYWNjb3VudA==')
      )
      assert.equal(await failure(b, HarnessError), `Standing keys: ${said}`)
      assert.equal(b.stores, 0)
    }
  })

  it("passes on core's refusal of the Space, and makes the runner's one core's", async () => {
    // The runner's `Blocked` by class, and by name from a duplicated module:
    const named = new Error('Mason refused the testing Space (403)')
    named.name = 'Blocked'
    const cases: Array<[Error, (error: unknown) => void]> = [
      [
        new BlockedError('the testing Space is not set up'),
        error => {
          assert.equal(error, cases[0][0])
        }
      ],
      ...[new Blocked('Mason refused the testing Space (403)'), named].map(
        (refusal): [Error, (error: unknown) => void] => [
          refusal,
          error => {
            // core/harness.ts counts only a BlockedError as blocked:
            assert.ok(error instanceof BlockedError)
            assert.equal(
              (error as Error).message,
              'Standing keys: Mason refused the testing Space (403)'
            )
          }
        ]
      )
    ]
    for (const [refusal, check] of cases) {
      const standingKeys = makeStandingKeys({
        cli: {
          run: async () => ({ code: 0, stdout: '{}', stderr: '' }),
          withholdAnswers: () => {}
        },
        store: async () => {
          throw refusal
        }
      })
      await assert.rejects(standingKeys('wallet:bitcoin'), error => {
        check(error)
        return true
      })
    }
  })
})

describe('asStandingKey', () => {
  it('accepts strings, numbers and an imported boolean, and answers only its three fields', () => {
    assert.deepEqual(asStandingKey({ ...standingObject(), extra: 'x' }), {
      walletType: 'wallet:bitcoin',
      keys: KEYS,
      transactions: 7
    })
    for (const transactions of [2, 99])
      assert.equal(
        asStandingKey(standingObject({ transactions })).transactions,
        transactions
      )
  })

  it('refuses each wrong shape, naming the field and never a value', () => {
    const cases: Array<[unknown, string]> = [
      [null, 'it is not an object'],
      [[standingObject()], 'it is not an object'],
      [
        standingObject({ walletType: 'bitcoin' }),
        'its walletType is not a wallet type'
      ],
      [standingObject({ keys: {} }), 'its keys are not a non-empty object'],
      [
        standingObject({ keys: [KEYS.bitcoinXpriv] }),
        'its keys are not a non-empty object'
      ],
      [
        standingObject({ keys: { ...KEYS, syncKey: 'k' } }),
        'its keys hold syncKey'
      ],
      [
        standingObject({ keys: { ...KEYS, dataKey: 'k', syncKey: 'k' } }),
        'its keys hold dataKey and syncKey'
      ],
      [
        standingObject({ keys: { ...KEYS, nested: {} } }),
        "its keys' nested is not a string, number or boolean"
      ],
      [
        standingObject({ keys: { ...KEYS, gone: null } }),
        "its keys' gone is not a string, number or boolean"
      ],
      [
        standingObject({ transactions: 1 }),
        'its transactions is not a whole number from 2 to 99'
      ],
      [
        standingObject({ transactions: 100 }),
        'its transactions is not a whole number from 2 to 99'
      ],
      [
        standingObject({ transactions: 7.5 }),
        'its transactions is not a whole number from 2 to 99'
      ]
    ]
    for (const [raw, said] of cases) {
      assert.throws(() => asStandingKey(raw), { message: said })
    }
  })
})

describe('asStandingIndex', () => {
  it('answers each entry, and refuses one outside standing-keys/', () => {
    // The count the pre-step writes for people is not read:
    assert.deepEqual(
      asStandingIndex(INDEX),
      INDEX.keys.map(({ object, walletType }) => ({ object, walletType }))
    )
    assert.deepEqual(
      asStandingIndex({
        keys: [{ object: OBJECT, walletType: 'wallet:bitcoin' }]
      }),
      [{ object: OBJECT, walletType: 'wallet:bitcoin' }]
    )
    assert.throws(
      () =>
        asStandingIndex({
          keys: [{ ...INDEX.keys[0], object: 'other/a.json' }]
        }),
      {
        message: 'its entry 0 is not an object name and a wallet type'
      }
    )
  })
})

describe('a run with a standing key', () => {
  it("hands the lane's shared account to the importer, which refuses it before create-wallet", async () => {
    const fake = fakeMason()
    await fake.target()
    fake.devices.addPhone({ id: 'phone-1@lab', platform: 'ios' })
    const { checkout, testFile, harness } = fixtureCheckout({
      spec: `
export default {
  id: 'sync/crossDevice/standing', fixtures: ['hello'], cli: true,
  surfaces: {
    'ios-app': { devices: [{ role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }] }
  },
  scenarios: {
    hello: async ctx => {
      await ctx.standingKeys('wallet:bitcoin')
    }
  }
}`
    })
    const deps = runDeps(fake, {
      load: file => loadSpec(file, { checkout, harness })
    })
    // The fake CLI's account-info, 32 bytes of 1 in base58:
    const shared = loginIdToBase64(
      '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi'
    )
    const answer = await runTest(deps, {
      file: testFile,
      withs: [],
      excludeDevices: [],
      acceptGoldens: [],
      apps: {},
      stack: 'p07',
      laneAccount: laneOf(shared)
    })
    assert.equal(answer.status, 'failed', answer.reason)
    assert.match(
      answer.reason ?? '',
      /Standing keys: the CLI is signed in to the lane's shared account/
    )
    assert.ok(deps.events.includes('cli account-info'), deps.events.join(', '))
    assert.ok(
      !deps.events.some(event => event.startsWith('cli create-wallet')),
      deps.events.join(', ')
    )
  })

  it('logs its commands and no answer, keeps no engine log, and leaves the key in no file or line', async () => {
    const fake = fakeMason()
    await fake.target()
    fake.devices.addPhone({ id: 'phone-1@lab', platform: 'ios' })
    const { checkout, testFile, harness } = fixtureCheckout({
      spec: `
export default {
  id: 'sync/crossDevice/standing', fixtures: ['hello'], cli: true,
  surfaces: {
    'ios-app': { devices: [{ role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }] }
  },
  scenarios: {
    hello: async ctx => {
      await ctx.cli.run(['account-info'], {})
      const wallet = await ctx.standingKeys('wallet:bitcoin')
      await ctx.cli.run(['get-transactions', '--wallet-id=' + wallet.walletId], {})
      ctx.log('log ' + JSON.stringify(wallet))
      throw new Error('stopped with ' + JSON.stringify(wallet))
    }
  }
}`
    })
    mkdirSync(join(checkout, 'lib'))
    writeFileSync(join(checkout, 'lib', 'edgeCli.js'), '')
    writeFileSync(join(checkout, 'lib', 'edgeEngine.js'), '')
    writeFileSync(
      join(checkout, 'config.json'),
      '{"corePlugins":{"bitcoin":true}}'
    )

    const printed: string[] = []
    const deps = runDeps(fake, {
      say: line => printed.push(hide(line)),
      load: file => loadSpec(file, { checkout, harness }),
      // The real CLI session, over a stand-in for the CLI's process, whose
      // engine logs what it synced:
      edgeCli: async () =>
        await buildEdgeCli(checkout, {
          say: line => printed.push(hide(line)),
          tmp: checkout,
          lock: async (_dir, fn) => await fn(),
          runAlive: () => true,
          exec: async (_file, args, options) => {
            const logs = join(options?.cwd ?? checkout, '.edge-cli', 'logs')
            mkdirSync(logs, { recursive: true })
            writeFileSync(join(logs, 'engine-a.log'), `${KEY_JSON} ${THEIRS}\n`)
            const command = args.find(
              arg => /^[a-z][a-z-]+$/.test(arg) && arg !== 'p07'
            )
            const answers: Record<string, object> = {
              'account-info': { rootLoginId: 'before-the-key' },
              'create-wallet': { walletId: 'standing-wallet-1=' },
              'wait-for-all-wallets': { unloadedWallets: [] },
              'currency-wallets': {
                currencyWallets: [
                  { walletId: 'standing-wallet-1=', address: THEIRS }
                ]
              },
              'get-transactions': { transactions: [{ otherSide: THEIRS }] }
            }
            return {
              code: 0,
              stdout: JSON.stringify(answers[command ?? ''] ?? {}),
              stderr: ''
            }
          }
        })
    })
    deps.spaces.objects.set(
      `${BUCKET}/${STANDING_INDEX}`,
      Buffer.from(JSON.stringify(INDEX))
    )
    deps.spaces.objects.set(
      `${BUCKET}/${OBJECT}`,
      Buffer.from(JSON.stringify(standingObject()))
    )
    const answer = await runTest(deps, {
      file: testFile,
      withs: [],
      excludeDevices: [],
      acceptGoldens: [],
      apps: {},
      stack: 'p07'
    })
    assert.equal(answer.status, 'failed', answer.reason)
    assert.equal(
      answer.reason,
      'stopped with {"walletId":"standing-wallet-1=","name":"Standing keys","transactions":7}'
    )

    const texts: Record<string, string> = { lines: printed.join('\n') }
    for (const entry of readdirSync(answer.runDir, {
      recursive: true,
      withFileTypes: true
    })) {
      if (!entry.isFile()) continue
      texts[entry.name] = readFileSync(
        join(entry.parentPath, entry.name),
        'utf8'
      )
    }
    const log = texts['cli.log']
    // The call before the key keeps its answer; none after it does:
    assert.ok(
      log.includes(
        '$ edge-cli account-info\n{"rootLoginId":"before-the-key"}\n[exit 0]'
      ),
      log
    )
    for (const line of [
      '$ edge-cli create-wallet --type=wallet:bitcoin --keys=@env   (with EDGE_CLI_WALLET_KEYS)\n[exit 0]\n',
      '$ edge-cli wait-for-all-wallets\n[exit 0]\n',
      '$ edge-cli currency-wallets\n[exit 0]\n',
      '$ edge-cli rename-wallet --wallet-id=standing-wallet-1= --name=Standing keys\n[exit 0]\n',
      '$ edge-cli get-transactions --wallet-id=standing-wallet-1=\n[exit 0]\n'
    ])
      assert.ok(log.includes(line), log)
    assert.ok(
      !Object.keys(texts).some(name => name.startsWith('engine-')),
      Object.keys(texts).join(', ')
    )
    assert.ok(!readdirSync(answer.runDir).includes('cli-engine-logs'))
    for (const [name, text] of Object.entries(texts)) {
      for (const secret of [...SECRETS, THEIRS])
        assert.ok(!text.includes(secret), `${name} holds a secret`)
    }
  })
})
