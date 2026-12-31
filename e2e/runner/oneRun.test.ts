import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import { base16 } from 'rfc4648'

import { callCli, type CliResult, type CliRunner } from '../core/cliCalls'
import type { OneRunKey, OneRunSeed } from '../core/context'
import { HarnessError } from '../core/result'
import { PRIVATE_KEY_IMPORTS } from '../rigs/walletTypes'
import { TEST_SEED } from '../test/seedPhrase'
import { buildEdgeCli, type CliSession } from './edgeCli'
import { loadSpec } from './load'
import {
  familySeed,
  findRunKeys,
  makeOneRunKeys,
  makeOneRunSeed,
  type OneRunKeys,
  rememberRawKeys
} from './oneRun'
import {
  forgetAll,
  hide,
  isRemembered,
  rememberedRunKeys,
  rememberRunKey
} from './redact'
import { runTest } from './run'
import { fakeMason } from './test/fakeMason'
import { fixtureCheckout, runDeps } from './test/fakeRun'

interface Bench {
  oneRunSeed: OneRunSeed
  cli: CliRunner
  calls: Array<{ args: string[]; env: Record<string, string> }>
}

/** The maker over a scripted CLI. */
function bench(answers: Record<string, () => Partial<CliResult>> = {}): Bench {
  const calls: Bench['calls'] = []
  const known: Record<string, () => Partial<CliResult>> = {
    'create-currency-wallet': () => ({ stdout: '{"walletId":"wallet-1="}' }),
    'get-display-private-key': () => ({
      stdout: JSON.stringify({ key: TEST_SEED })
    }),
    ...answers
  }
  const cli: CliRunner = {
    run: async (args, env) => {
      calls.push({ args, env })
      return { code: 0, stdout: '', stderr: '', ...known[args[0]]() }
    }
  }
  return { oneRunSeed: makeOneRunSeed({ cli }), cli, calls }
}

/** What the harness error of a failed seed says. */
async function failure(b: Bench): Promise<string> {
  const error = await b.oneRunSeed('wallet:bitcoin').then(
    () => undefined,
    (error: unknown) => error
  )
  assert.ok(error instanceof HarnessError, String(error))
  return error.message
}

afterEach(() => {
  forgetAll()
})

describe('oneRunSeed', () => {
  it('makes a wallet of the type and reads its seed, on the given session', async () => {
    const b = bench()
    assert.equal(await b.oneRunSeed('wallet:bitcoin'), TEST_SEED)
    assert.deepEqual(b.calls, [
      {
        args: [
          'create-currency-wallet',
          '--wallet-type=wallet:bitcoin',
          '--name=One-run seed'
        ],
        env: {}
      },
      {
        args: ['get-display-private-key', '--wallet-id=wallet-1='],
        env: {}
      }
    ])
  })

  it('has the seed remembered, and leaves ctx.cli refusing the command', async () => {
    const b = bench()
    await b.oneRunSeed('wallet:bitcoin')
    assert.ok(isRemembered(TEST_SEED))
    const made = b.calls.length
    await assert.rejects(
      callCli(
        b.cli,
        ['get-display-private-key', '--wallet-id=wallet-1='],
        {},
        () => {}
      ),
      /get-display-private-key prints keys/
    )
    assert.equal(b.calls.length, made)
  })

  it('names the command that failed, and never quotes its output', async () => {
    const envelope = JSON.stringify({
      error: {
        code: 'NETWORK_ERROR',
        message: `lost ${TEST_SEED}`,
        status: 503
      }
    })
    const cases: Array<[() => Partial<CliResult>, string]> = [
      [() => ({ code: 5, stderr: envelope }), 'exited 5 with NETWORK_ERROR'],
      [() => ({ code: 1, stdout: TEST_SEED, stderr: TEST_SEED }), 'exited 1'],
      [() => ({ code: 1, killed: true }), 'was killed at its time limit']
    ]
    for (const command of [
      'create-currency-wallet',
      'get-display-private-key'
    ]) {
      for (const [answer, said] of cases) {
        assert.equal(
          await failure(bench({ [command]: answer })),
          `One-run seed: ${command} ${said}`
        )
      }
    }
  })

  it('refuses an answer without the field it needs, and never quotes it', async () => {
    const answers = [
      TEST_SEED,
      `{"other":"${TEST_SEED}"}`,
      '{"walletId":7,"key":7}',
      ''
    ]
    for (const [command, field] of [
      ['create-currency-wallet', 'walletId'],
      ['get-display-private-key', 'key']
    ]) {
      for (const stdout of [...answers, `{"${field}":""}`]) {
        const b = bench({ [command]: () => ({ stdout }) })
        assert.equal(
          await failure(b),
          `One-run seed: ${command} answered no ${field}`
        )
        assert.equal(b.calls.at(-1)?.args[0], command)
      }
    }
  })

  it('refuses a key text of more than the seed, and remembers each line of it', async () => {
    const privateKey = `0x${'5a'.repeat(32)}`
    const key = `Seed Phrase:\n${TEST_SEED}\n\n  Private Key:\r\n${privateKey}\n`
    const b = bench({
      'get-display-private-key': () => ({ stdout: JSON.stringify({ key }) })
    })
    assert.equal(
      await failure(b),
      'One-run seed: get-display-private-key of a wallet:bitcoin wallet answered more than a seed'
    )
    for (const secret of [key, TEST_SEED, privateKey])
      assert.ok(isRemembered(secret))
    assert.equal(hide(`typed ${TEST_SEED}`), 'typed <hidden>')
  })
})

describe('a run with a one-run seed', () => {
  it('leaves the seed in none of its files and lines, and asks Mason for no secret', async () => {
    const fake = fakeMason()
    await fake.target()
    fake.devices.addPhone({ id: 'phone-1@lab', platform: 'ios' })
    // Nothing of the fund pool's or the escrow's is there to be read:
    const isOfFunds = /pool|escrow|fund/i
    for (const [project, secrets] of Object.entries(fake.secrets))
      fake.secrets[project] = secrets.filter(
        ({ name }) => !isOfFunds.test(name)
      )

    const { checkout, testFile, harness } = fixtureCheckout({
      spec: `
export default {
  id: 'accounts/login/wallets', fixtures: ['hello'], cli: true, showsKeys: true,
  surfaces: {
    'ios-app': { devices: [{ role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }] }
  },
  scenarios: {
    hello: async ctx => {
      const seed = await ctx.oneRunSeed('wallet:bitcoin')
      ctx.log('log ' + seed)
      throw new Error('typed ' + seed)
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
      // As cli.ts prints each line:
      say: line => printed.push(hide(line)),
      load: file => loadSpec(file, { checkout, harness }),
      // The real CLI session, over a stand-in for the CLI's process:
      edgeCli: async () =>
        await buildEdgeCli(checkout, {
          say: line => printed.push(hide(line)),
          tmp: checkout,
          lock: async (_dir, fn) => await fn(),
          runAlive: () => true,
          exec: async (_file, args) => ({
            code: 0,
            stdout: JSON.stringify(
              args.includes('get-display-private-key')
                ? { key: TEST_SEED }
                : { walletId: 'wallet-1=' }
            ),
            stderr: ''
          })
        })
    })
    const answer = await runTest(deps, {
      file: testFile,
      withs: [],
      excludeDevices: [],
      acceptGoldens: [],
      apps: {},
      stack: 'p07'
    })
    assert.equal(answer.status, 'failed', answer.reason)
    assert.equal(answer.reason, 'typed <hidden>')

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
    assert.ok(
      texts['cli.log'].includes(
        'get-display-private-key --wallet-id=wallet-1=\n{"key":"<hidden>"}\n'
      ),
      texts['cli.log']
    )
    assert.ok(texts['result.json'].includes('typed <hidden>'))
    assert.match(texts.lines, /log <hidden>/)
    assert.match(texts.lines, /one-run keys: scanned \d+ files, 0 hits/)
    for (const [name, text] of Object.entries(texts))
      assert.ok(!text.includes(TEST_SEED), `the seed is in ${name}`)
    assert.deepEqual(
      fake.requests.filter(({ path }) => path.includes('/secrets')),
      []
    )
  })
})

// Made up for these tests; no wallet of anyone's uses them:
const HEX = 'c1'.repeat(32)
const SOLANA_HEX = 'd2'.repeat(64)
const STELLAR = `S${'A2'.repeat(27)}B`
const WIF = `5${'Jk'.repeat(25)}`
/** XRP's own example: the seed of "masterpassphrase", and its 16 bytes. */
const XRP_SEED = 'snoPBrXtMeMyMHUVTgbuqAfg1SUTb'
const XRP_ENTROPY = base16.parse('DEDCE9CE67B451D852FD4E846FCDE31C')
const EVM_ADDRESS = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01'

/** What `get-raw-private-key` answers for a new wallet of each type. */
const RAW_KEYS: Record<string, object> = {
  'wallet:ethereum': {
    ethereumMnemonic: TEST_SEED,
    ethereumKey: HEX,
    derivationPath: "m/44'/60'/0'/0/0"
  },
  'wallet:solana': {
    solanaMnemonic: TEST_SEED,
    solanaKey: SOLANA_HEX,
    publicKey: 'SolanaAddress111'
  },
  'wallet:stellar': { stellarMnemonic: TEST_SEED, stellarKey: STELLAR },
  'wallet:fio': { mnemonic: TEST_SEED, fioKey: WIF, count: 3 }
}

/** The address of a type's wallets, as the stand-in for the CLI has them. */
const addressOf = (walletType: string): string =>
  /ethereum|base|avalanche|binance/.test(walletType)
    ? EVM_ADDRESS
    : `address-of-${walletType}`

type Answer = (
  args: string[],
  env: Record<string, string>
) => Partial<CliResult>

/** Answers the CLI's commands for the throwaway account. */
function throwawayCli(answers: Record<string, Answer> = {}): Answer {
  const types = new Map<string, string>()
  const add = (type: string): string => {
    const id = `wallet-${types.size}`
    types.set(id, type)
    return id
  }
  const idIn = (args: string[]): string =>
    args.find(arg => arg.startsWith('--wallet-id='))?.slice(12) ?? ''
  const known: Record<string, (args: string[], env: any) => object> = {
    'create-account': () => ({ sessionId: 'sess_2' }),
    'account-info': () => ({ rootLoginId: '1'.repeat(32) }),
    'create-currency-wallet': ([, type]) => ({
      walletId: add(type.replace('--wallet-type=', ''))
    }),
    'get-raw-private-key': args => RAW_KEYS[types.get(idIn(args)) ?? ''],
    'create-currency-wallets': (_, env) => ({
      results: JSON.parse(env.EDGE_CLI_CREATE_WALLETS).map(
        ({ walletType }: { walletType: string }) => ({
          ok: true,
          wallet: { id: add(walletType) }
        })
      )
    }),
    'get-addresses': args => ({
      addresses: [{ publicAddress: addressOf(types.get(idIn(args)) ?? '') }]
    })
  }
  return (args, env) =>
    answers[args[0]]?.(args, env) ?? {
      stdout: JSON.stringify(known[args[0]]?.(args, env) ?? {})
    }
}

interface KeyBench {
  keys: OneRunKeys
  calls: Array<{ args: string[]; env: Record<string, string> }>
  events: string[]
}

function keyBench(answers: Record<string, Answer> = {}): KeyBench {
  const calls: KeyBench['calls'] = []
  const events: string[] = []
  const answer = throwawayCli(answers)
  const session: CliSession = {
    run: async (args, env) => {
      calls.push({ args, env })
      return { code: 0, stdout: '', stderr: '', ...answer(args, env) }
    },
    close: async () => {
      events.push('close')
    },
    abort: () => {},
    withholdAnswers: () => {}
  }
  const keys = makeOneRunKeys({
    cli: { withholdAnswers: () => events.push('withhold') },
    open: () => {
      events.push('open')
      return session
    },
    runId: 'run-1',
    random: () => XRP_ENTROPY
  })
  return { keys, calls, events }
}

/** What the harness error of a refused key says. */
async function keyFailure(
  b: KeyBench,
  walletType = 'wallet:ethereum'
): Promise<string> {
  const error = await b.keys.oneRunPrivateKey(walletType).then(
    () => undefined,
    (error: unknown) => error
  )
  assert.ok(error instanceof HarnessError, String(error))
  return error.message
}

const KEY_TEXTS: Array<[string, string, string[]]> = [
  ['wallet:ethereum', `0x${HEX}`, [HEX, TEST_SEED]],
  ['wallet:solana', SOLANA_HEX, [TEST_SEED]],
  ['wallet:stellar', STELLAR, [TEST_SEED]],
  ['wallet:fio', WIF, [TEST_SEED]],
  ['wallet:ripple', XRP_SEED, []]
]

describe('familySeed', () => {
  it('writes 16 bytes as XRP does, checksum and all', () => {
    assert.equal(familySeed(XRP_ENTROPY), XRP_SEED)
  })
})

describe('rememberRawKeys', () => {
  afterEach(() => {
    forgetAll()
  })

  it('remembers each secret as a key of this run, and nothing public as one', () => {
    const raw = {
      litecoinKey: 'made up phrase one',
      thorchainruneMnemonic: 'made up phrase two',
      publicKey: 'a-public-address',
      format: 'bip84-segwit',
      coinType: 2
    }
    assert.deepEqual(rememberRawKeys(raw), { secrets: 2, refused: [] })
    assert.deepEqual(rememberedRunKeys(), [
      raw.litecoinKey,
      raw.thorchainruneMnemonic
    ])
    assert.equal(isRemembered(raw.publicKey), true)
    assert.equal(isRemembered(raw.format), false)
  })

  it('names what it cannot remember, and never quotes it', () => {
    const { secrets, refused } = rememberRawKeys({ litecoinKey: 'tiny' })
    assert.equal(secrets, 0)
    assert.match(refused.join(), /^litecoinKey: .*fewer than 8 characters/)
    assert.ok(!refused.join().includes('tiny'))
    assert.deepEqual(rememberRawKeys({ format: 'x' }), {
      secrets: 0,
      refused: []
    })
  })
})

describe('oneRunPrivateKey', () => {
  for (const [walletType, text, others] of KEY_TEXTS)
    it(`answers a key of ${walletType}, which goes to the CLI by its variable alone`, async () => {
      const b = keyBench()
      const { key, importsInto } = await b.keys.oneRunPrivateKey(walletType)
      assert.equal(key, text)
      assert.ok(importsInto.includes(walletType))
      assert.deepEqual(rememberedRunKeys().sort(), [text, ...others].sort())
      const imports = b.calls.filter(
        ({ args }) => args[0] === 'create-currency-wallets'
      )
      assert.equal(imports.length, 1)
      assert.deepEqual(imports[0].args, [
        'create-currency-wallets',
        '--create-wallets=@env'
      ])
      assert.deepEqual(
        JSON.parse(imports[0].env.EDGE_CLI_CREATE_WALLETS),
        importsInto.map(walletType => ({ walletType, importText: text }))
      )
      for (const { args, env } of b.calls) {
        const said = JSON.stringify([
          args,
          { ...env, EDGE_CLI_CREATE_WALLETS: undefined }
        ])
        for (const secret of [text, ...others])
          assert.ok(!said.includes(secret), args[0])
      }
    })

  it('makes every key in one throwaway account, in one session of its own', async () => {
    const b = keyBench()
    const made = await Promise.all(
      KEY_TEXTS.map(async ([type]) => await b.keys.oneRunPrivateKey(type))
    )
    // Between them they import into each type the spec does, once:
    assert.deepEqual(
      made.flatMap(({ importsInto }) => importsInto).sort(),
      PRIVATE_KEY_IMPORTS.map(({ type }) => type).sort()
    )
    assert.equal(b.events.filter(event => event === 'open').length, 1)
    // The scenario's own session withholds its answers before anything else:
    assert.equal(b.events[0], 'withhold')
    const count = (command: string): number =>
      b.calls.filter(({ args }) => args[0] === command).length
    assert.equal(count('create-account'), 1)
    assert.equal(count('create-currency-wallets'), KEY_TEXTS.length)
    // An XRP wallet of the CLI's would have a phrase and no key:
    assert.equal(count('get-raw-private-key'), KEY_TEXTS.length - 1)
    await b.keys.close()
    assert.equal(b.events.at(-1), 'close')
  })

  it('remembers a phrase and an address, and not a path', async () => {
    const b = keyBench()
    await b.keys.oneRunPrivateKey('wallet:ethereum')
    await b.keys.oneRunPrivateKey('wallet:solana')
    for (const address of [
      EVM_ADDRESS,
      EVM_ADDRESS.toLowerCase(),
      'SolanaAddress111'
    ]) {
      assert.ok(isRemembered(address), address)
      assert.ok(!rememberedRunKeys().includes(address), address)
    }
    assert.ok(!isRemembered("m/44'/60'/0'/0/0"))
  })

  it('refuses a key it could not search the files for, and quotes none', async () => {
    for (const mnemonic of ['', 'short12']) {
      const b = keyBench({
        'get-raw-private-key': () => ({
          stdout: JSON.stringify({ mnemonic, ethereumKey: 'd2'.repeat(32) })
        })
      })
      await assert.rejects(
        b.keys.oneRunPrivateKey('wallet:ethereum'),
        (error: unknown) =>
          error instanceof HarnessError &&
          /^One-run private key: get-raw-private-key of wallet:ethereum, mnemonic: .*fewer than 8 characters/.test(
            error.message
          ) &&
          !error.message.includes('short12')
      )
      // The field after it is remembered all the same:
      assert.ok(rememberedRunKeys().includes('d2'.repeat(32)))
      assert.ok(rememberedRunKeys().every(key => key.length >= 8))
      await b.keys.close()
    }
  })

  it('has an XRP seed remembered before the CLI is given it', async () => {
    const seen: boolean[] = []
    const b = keyBench({
      'create-currency-wallets': () => {
        seen.push(rememberedRunKeys().includes(XRP_SEED))
        return { code: 1, stdout: XRP_SEED, stderr: XRP_SEED }
      }
    })
    assert.equal(
      await keyFailure(b, 'wallet:ripple'),
      'One-run private key: create-currency-wallets exited 1'
    )
    assert.deepEqual(seen, [true])
  })

  it("tells the right type's address, an EVM one in any case", async () => {
    const b = keyBench()
    const evm: OneRunKey = await b.keys.oneRunPrivateKey('wallet:ethereum')
    assert.ok(evm.isAddress('wallet:base', EVM_ADDRESS))
    assert.ok(evm.isAddress('wallet:base', EVM_ADDRESS.toLowerCase()))
    assert.ok(evm.isAddress('wallet:sui', 'address-of-wallet:sui'))
    assert.ok(!evm.isAddress('wallet:sui', 'ADDRESS-OF-WALLET:SUI'))
    assert.ok(!evm.isAddress('wallet:sui', EVM_ADDRESS))
    assert.ok(!evm.isAddress('wallet:base', ''))
    assert.ok(!evm.isAddress('wallet:solana', 'address-of-wallet:solana'))
  })

  it('names what failed, and never quotes an answer', async () => {
    const json = (value: object): Partial<CliResult> => ({
      stdout: JSON.stringify(value)
    })
    const cases: Array<[string, Answer, string]> = [
      [
        'create-account',
        () => ({ code: 5, stderr: TEST_SEED }),
        'Fresh account: create-account exited 5'
      ],
      [
        'create-currency-wallet',
        () => json({ other: TEST_SEED }),
        'create-currency-wallet answered in another form than expected'
      ],
      [
        'get-raw-private-key',
        () => ({ code: 1, stdout: HEX, stderr: HEX }),
        'get-raw-private-key exited 1'
      ],
      [
        'get-raw-private-key',
        () => json({ ethereumMnemonic: TEST_SEED }),
        'get-raw-private-key answered no ethereumKey'
      ],
      [
        'get-raw-private-key',
        () => json({ ethereumKey: `${HEX}00` }),
        'the key of a wallet:ethereum wallet has another form'
      ],
      [
        'create-currency-wallets',
        (_, env) =>
          json({
            results: JSON.parse(env.EDGE_CLI_CREATE_WALLETS).map(
              ({ walletType }: { walletType: string }) =>
                walletType === 'wallet:sui' || walletType === 'wallet:hedera'
                  ? {
                      ok: false,
                      error: `refused ${HEX}`,
                      code: 'BAD_REQUEST',
                      status: 400
                    }
                  : { ok: true, wallet: { id: 'wallet-0' } }
            )
          }),
        'create-currency-wallets imported no wallet of wallet:hedera (BAD_REQUEST), wallet:sui (BAD_REQUEST)'
      ],
      [
        'create-currency-wallets',
        (_, env) =>
          json({
            results: JSON.parse(env.EDGE_CLI_CREATE_WALLETS)
              .slice(1)
              .map(() => ({ ok: true, wallet: { id: 'wallet-0' } }))
          }),
        'create-currency-wallets imported no wallet of wallet:liberland (no answer)'
      ],
      [
        'get-addresses',
        () => json({ addresses: [] }),
        'get-addresses answered no address of a wallet:ethereum wallet'
      ]
    ]
    for (const [command, answer, said] of cases) {
      const b = keyBench({ [command]: answer })
      assert.equal(await keyFailure(b), `One-run private key: ${said}`)
      await b.keys.close()
      assert.equal(b.events.at(-1), 'close')
    }
  })

  it('refuses a type it makes no key for, and any once it is closed', async () => {
    const b = keyBench()
    assert.match(
      await keyFailure(b, 'wallet:tron'),
      /^One-run private key: no private key is made for wallet:tron, only for wallet:ethereum, /
    )
    await b.keys.close()
    assert.equal(
      await keyFailure(b),
      'One-run private key: the scenario has ended'
    )
    assert.deepEqual(b.events, ['withhold'])
  })
})

describe('findRunKeys', () => {
  const PLANTED = [`0x${HEX}`, TEST_SEED, XRP_SEED]
  const search = (dir: string): { why?: string; lines: string[] } => {
    const lines: string[] = []
    return { why: findRunKeys(dir, line => lines.push(line)), lines }
  }

  it('says nothing for a run that made no key', () => {
    assert.deepEqual(search(tmpdir()), { why: undefined, lines: [] })
  })

  it('finds each kind of key in a text and in a binary file, and quotes none', () => {
    for (const key of PLANTED) rememberRunKey(key)
    for (const key of PLANTED) {
      const dir = mkdtempSync(join(tmpdir(), 'one-run-keys-'))
      mkdirSync(join(dir, 'deep'))
      writeFileSync(join(dir, 'clean.log'), 'nothing here')
      assert.deepEqual(search(dir), {
        why: undefined,
        lines: ['one-run keys: scanned 1 files, 0 hits']
      })
      writeFileSync(join(dir, 'typed.log'), `typed ${key.toUpperCase()}\n`)
      writeFileSync(
        join(dir, 'deep', 'shot.png'),
        Buffer.concat([
          Buffer.from([0x89, 0x50, 0xff, 0x00]),
          Buffer.from(key),
          Buffer.from([0xfe, 0x00])
        ])
      )
      const { why = '', lines } = search(dir)
      assert.deepEqual(lines, ['one-run keys: scanned 3 files, 2 hits'])
      assert.match(why, /^a one-run key is in /)
      assert.ok(why.includes('typed.log'))
      assert.ok(why.includes(join('deep', 'shot.png')))
      assert.ok(!why.includes('clean.log'))
      assert.ok(!why.includes(key))
    }
  })

  it('finds a one-run seed as the app shows it and as the peer writes it, and quotes none', async () => {
    await bench().oneRunSeed('wallet:bitcoin')
    const shown = `Seed Phrase:\n\n${TEST_SEED}\n\nBirthday Height:\n\n2500000`
    const forms: Record<string, string> = {
      'alone.txt': TEST_SEED,
      'headed.txt': shown,
      'hierarchy.json': JSON.stringify({ children: [{ text: shown }] }),
      'rawKeys.txt': JSON.stringify({ ethereumMnemonic: TEST_SEED }, null, 2),
      'cli.log': `[exit 0]\n${JSON.stringify({ key: TEST_SEED }, null, 2)}\n`
    }
    for (const [name, text] of Object.entries(forms)) {
      const dir = mkdtempSync(join(tmpdir(), 'one-run-seed-'))
      writeFileSync(join(dir, 'clean.log'), hide(text))
      assert.deepEqual(search(dir), {
        why: undefined,
        lines: ['one-run keys: scanned 1 files, 0 hits']
      })
      writeFileSync(join(dir, name), text)
      assert.deepEqual(search(dir), {
        why: `a one-run key is in ${name}`,
        lines: ['one-run keys: scanned 2 files, 1 hits']
      })
    }
  })

  it('is no pass when it could not look', () => {
    rememberRunKey(HEX)
    assert.deepEqual(search(join(tmpdir(), 'no-such-run')), {
      why: 'not searched for one-run keys: the directory itself (ENOENT)',
      lines: ['one-run keys: scanned 0 files, 0 hits, 1 could not be read']
    })
  })

  it('searches the rest when a file or a directory cannot be read, and is no pass', () => {
    rememberRunKey(HEX)
    const dir = mkdtempSync(join(tmpdir(), 'one-run-keys-'))
    mkdirSync(join(dir, 'closed'))
    writeFileSync(join(dir, 'a.log'), HEX)
    writeFileSync(join(dir, 'b.log'), HEX)
    writeFileSync(join(dir, 'z.log'), HEX)
    chmodSync(join(dir, 'b.log'), 0)
    chmodSync(join(dir, 'closed'), 0)
    const { why, lines } = search(dir)
    chmodSync(join(dir, 'closed'), 0o700)
    assert.equal(
      why,
      'a one-run key is in a.log, z.log; not searched for one-run keys: b.log (EACCES), closed (EACCES)'
    )
    assert.deepEqual(lines, [
      'one-run keys: scanned 2 files, 2 hits, 2 could not be read'
    ])
  })

  it('is no pass with a link, which it does not follow', () => {
    rememberRunKey(HEX)
    const dir = mkdtempSync(join(tmpdir(), 'one-run-keys-'))
    symlinkSync(tmpdir(), join(dir, 'away'))
    assert.deepEqual(search(dir), {
      why: 'not searched for one-run keys: away (a link, not followed)',
      lines: ['one-run keys: scanned 0 files, 0 hits, 1 could not be read']
    })
  })

  it('finds a key in the name of a file, and does not quote it', () => {
    rememberRunKey(HEX)
    const dir = mkdtempSync(join(tmpdir(), 'one-run-keys-'))
    writeFileSync(join(dir, `qr-${HEX.toUpperCase()}.png`), '')
    assert.deepEqual(search(dir), {
      why: 'a one-run key is in qr-<hidden>.png',
      lines: ['one-run keys: scanned 1 files, 1 hits']
    })
  })
})

describe('a run with a one-run private key', () => {
  /** Runs a scenario that has made a key, over the real CLI session. */
  async function run(then: string): Promise<{
    answer: Awaited<ReturnType<typeof runTest>>
    texts: Record<string, string>
    commands: string[]
    /** What the CLI's sessions left behind. */
    homes: string[]
  }> {
    const fake = fakeMason()
    await fake.target()
    fake.devices.addPhone({ id: 'phone-1@lab', platform: 'ios' })
    const { checkout, testFile, harness } = fixtureCheckout({
      spec: `
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
export default {
  id: 'accounts/login/wallets', fixtures: ['hello'], cli: true, showsKeys: true,
  surfaces: {
    'ios-app': { devices: [{ role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }] }
  },
  scenarios: {
    hello: async ctx => {
      const { key } = await ctx.oneRunPrivateKey('wallet:ethereum')
      await ctx.cli.run(['currency-wallets'], {})
      ${then}
    }
  }
}`
    })
    mkdirSync(join(checkout, 'lib'))
    writeFileSync(join(checkout, 'lib', 'edgeCli.js'), '')
    writeFileSync(join(checkout, 'lib', 'edgeEngine.js'), '')
    writeFileSync(
      join(checkout, 'config.json'),
      '{"corePlugins":{"ethereum":true}}'
    )
    const printed: string[] = []
    const commands: string[] = []
    const answerOf = throwawayCli()
    const deps = runDeps(fake, {
      say: line => printed.push(hide(line)),
      load: file => loadSpec(file, { checkout, harness }),
      edgeCli: async () =>
        await buildEdgeCli(checkout, {
          say: line => printed.push(hide(line)),
          tmp: checkout,
          lock: async (_dir, fn) => await fn(),
          runAlive: () => true,
          exec: async (_file, args, options) => {
            const at = args.findIndex(arg => arg.startsWith('--timeout='))
            const given = args.slice(at + 1)
            if (at >= 0) commands.push(given[0])
            return {
              code: 0,
              stdout: '',
              stderr: '',
              ...(given[0] === 'currency-wallets'
                ? { stdout: `{"address":"of the phone's account"}` }
                : answerOf(given, options?.env as Record<string, string>))
            } as any
          }
        })
    })
    const answer = await runTest(deps, {
      file: testFile,
      withs: [],
      excludeDevices: [],
      acceptGoldens: [],
      apps: {},
      stack: 'p07'
    })
    const texts: Record<string, string> = { lines: printed.join('\n') }
    for (const entry of readdirSync(answer.runDir, {
      recursive: true,
      withFileTypes: true
    }))
      if (entry.isFile())
        texts[entry.name] = readFileSync(
          join(entry.parentPath, entry.name),
          'utf8'
        )
    const homes = readdirSync(checkout).filter(name => name.includes('e2e-cli'))
    return { answer, texts, commands, homes }
  }

  it('leaves the key, its phrase and its address in no file and no line', async () => {
    const { answer, texts, commands, homes } = await run(
      `ctx.log('log ' + key); throw new Error('typed ' + key)`
    )
    assert.equal(answer.status, 'failed', answer.reason)
    assert.equal(answer.reason, 'typed <hidden>')
    assert.ok(commands.includes('get-raw-private-key'))
    // Both sessions were closed, after a pass below as after this throw:
    assert.deepEqual(homes, [])
    assert.match(texts.lines, /one-run keys: scanned \d+ files, 0 hits/)
    // Neither session writes down what it was answered:
    assert.match(texts['cli.log'], /\$ edge-cli currency-wallets\n\[exit 0\]/)
    for (const [name, text] of Object.entries(texts))
      for (const secret of [HEX, TEST_SEED, EVM_ADDRESS])
        assert.ok(!text.includes(secret), `a secret is in ${name}`)
  })

  it('is a harness error when a file holds the key, after its own reason', async () => {
    const planted = `writeFileSync(join(ctx.handoff.runDir, 'planted.txt'), key)`
    const passed = await run(planted)
    assert.equal(passed.answer.status, 'harness-error')
    assert.equal(passed.answer.reason, 'a one-run key is in planted.txt')
    assert.deepEqual(passed.homes, [])
    assert.match(passed.texts['result.json'], /"status": "harness-error"/)
    // The text holds the key as typed, and the hexadecimal digits in it:
    assert.match(passed.texts.lines, /one-run keys: scanned \d+ files, 2 hits/)
    assert.ok(!passed.texts.lines.includes(HEX))

    const failed = await run(`${planted}; throw new Error('no wallet')`)
    assert.equal(failed.answer.status, 'harness-error')
    assert.equal(
      failed.answer.reason,
      'no wallet; a one-run key is in planted.txt'
    )
  })
})
