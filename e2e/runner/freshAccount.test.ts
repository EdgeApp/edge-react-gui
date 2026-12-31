import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, it, mock } from 'node:test'

import baseX from 'base-x'

import type { CliResult, CliRunner } from '../core/cliCalls'
import type { AccountMaker } from '../core/context'
import { HarnessError } from '../core/result'
import { buildEdgeCli } from './edgeCli'
import {
  FIRST_SESSION_MS,
  type FreshAccountDeps,
  type LaneAccount,
  makeFreshAccounts,
  newCredentials
} from './freshAccount'
import { loadSpec } from './load'
import { forgetAll, isRemembered } from './redact'
import { runTest } from './run'
import { fakeMason } from './test/fakeMason'
import { fixtureCheckout, runDeps } from './test/fakeRun'

/** 32 bytes of 1, as the CLI prints a login id and as the stack stores it. */
const LOGIN_ID = '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi'
const LOGIN_B64 = Buffer.alloc(32, 1).toString('base64')

const base58 = baseX(
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
)

interface Call {
  args: string[]
  env: Record<string, string>
}

interface Bench {
  maker: AccountMaker
  /** Each CLI command and route call, as it ended. */
  steps: string[]
  calls: Call[]
  posted: Array<[string, string]>
  clock: { now: number }
}

/** The account functions over a scripted CLI and route. */
function bench(
  options: {
    answers?: Record<string, () => Partial<CliResult>>
    route?: () => void
    deps?: Partial<FreshAccountDeps>
  } = {}
): Bench {
  const { answers = {}, route = () => {} } = options
  const steps: string[] = []
  const calls: Call[] = []
  const posted: Array<[string, string]> = []
  const clock = { now: 0 }
  let sessions = 0
  let running = 0
  const alone = async <T>(name: string, fn: () => T): Promise<T> => {
    assert.equal(running++, 0, `${name} ran beside another step`)
    await new Promise(resolve => setImmediate(resolve))
    try {
      return fn()
    } finally {
      running--
      steps.push(name)
    }
  }
  const session = (): Partial<CliResult> => ({
    stdout: JSON.stringify({ sessionId: `sess_${++sessions}` })
  })
  const known: Record<string, () => Partial<CliResult>> = {
    'engine-status': () => ({ stdout: '{"sessionCount":0}' }),
    'create-account': session,
    logout: () => ({ stdout: '{"ok":true}' }),
    'login-with-pin': session,
    'login-with-password': session,
    'account-info': () => ({ stdout: `{"rootLoginId":"${LOGIN_ID}"}` }),
    ...answers
  }
  const cli: CliRunner = {
    run: async (args, env) =>
      await alone(args[0], () => {
        calls.push({ args, env })
        return { code: 0, stdout: '', stderr: '', ...known[args[0]]() }
      })
  }
  const maker = makeFreshAccounts({
    cli,
    control: {
      ipValidation: async (loginId, mode) =>
        await alone(`route ${mode}`, () => {
          posted.push([loginId, mode])
          route()
          return {}
        })
    },
    runId: '20261204-120000-abcd',
    now: () => clock.now,
    ...options.deps
  })
  return { maker, steps, calls, posted, clock }
}

/** The error a fresh account ends in, holding none of the calls' secrets. */
async function failure(b: Bench, options = {}): Promise<string> {
  const error = await b.maker.freshAccount(options).then(
    () => undefined,
    (error: unknown) => error
  )
  assert.ok(error instanceof HarnessError, String(error))
  for (const { env } of b.calls)
    for (const value of Object.values(env))
      assert.ok(!error.message.includes(value), error.message)
  return error.message
}

afterEach(() => {
  forgetAll()
  mock.restoreAll()
})

describe('newCredentials', () => {
  it('draws a name that says its run, a remembered password and a PIN', () => {
    const one = newCredentials('run-1')
    assert.match(one.username, /^e2e-run-1-[a-z0-9]{8}$/)
    assert.match(one.password, /^[A-Za-z0-9]{24}$/)
    assert.match(one.pin, /^[0-9]{4}$/)
    assert.ok(isRemembered(one.password))
    const two = newCredentials('run-1')
    assert.notEqual(one.username, two.username)
    assert.notEqual(one.password, two.password)
  })

  it('skips the bytes past the last whole run of an alphabet', () => {
    // 248 of 62 characters, 252 of 36 and 250 of 10 are the first too high:
    for (const [skipped, index] of [
      [255, 0],
      [252, 1]
    ]) {
      let next = 0
      const drawn = newCredentials('r', size =>
        Uint8Array.from({ length: size }, () =>
          next++ % 2 === 0 ? skipped : index
        )
      )
      assert.equal(drawn.password, 'AB'[index].repeat(24))
      assert.equal(drawn.username, `e2e-r-${'ab'[index].repeat(8)}`)
      assert.equal(drawn.pin, '01'[index].repeat(4))
    }
  })

  it('is what ctx.newCredentials draws, with no CLI', () => {
    const { maker, calls } = bench({ deps: { cli: undefined } })
    assert.match(
      maker.newCredentials().username,
      /^e2e-20261204-120000-abcd-[a-z0-9]{8}$/
    )
    assert.deepEqual(calls, [])
  })
})

describe('freshAccount', () => {
  it('makes a bypass account by default, signed in on its first session', async () => {
    // However long the steps take:
    const b: Bench = bench({
      answers: {
        'account-info': () => {
          b.clock.now += 10 * FIRST_SESSION_MS
          return { stdout: `{"rootLoginId":"${LOGIN_ID}"}` }
        }
      }
    })
    const account = await b.maker.freshAccount()
    assert.deepEqual(b.steps, [
      'create-account',
      'account-info',
      'route bypass'
    ])
    // The CLI prints base58, and the route takes base64:
    assert.deepEqual(b.posted, [[LOGIN_B64, 'bypass']])
    assert.equal(account.loginId, LOGIN_B64)
    assert.equal(account.sessionId, 'sess_1')
  })

  it('makes an enforce account in six steps, one after the other, and nothing after', async () => {
    const b = bench()
    const account = await b.maker.freshAccount({ ipValidation: 'enforce' })
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual(b.steps, [
      'engine-status',
      'create-account',
      'logout',
      'login-with-pin',
      'account-info',
      'route enforce'
    ])
    assert.deepEqual(b.posted, [[LOGIN_B64, 'enforce']])
    // The PIN login's, whose engine holds the token:
    assert.equal(account.sessionId, 'sess_2')
  })

  it('gives the CLI the password and PIN in its environment alone', async () => {
    const b = bench()
    const { username, password, pin } = await b.maker.freshAccount({
      ipValidation: 'enforce'
    })
    assert.deepEqual(b.calls, [
      { args: ['engine-status'], env: {} },
      {
        args: ['create-account', `--username=${username}`],
        env: { EDGE_CLI_NEW_PASSWORD: password, EDGE_CLI_NEW_PIN: pin }
      },
      { args: ['logout'], env: {} },
      {
        args: ['login-with-pin', `--username-or-login-id=${username}`],
        env: { EDGE_CLI_PIN: pin }
      },
      { args: ['account-info'], env: {} }
    ])
  })

  it("refuses a first session that may have synced, counted from before create-account and not from the engine's start", async () => {
    for (const [engineMs, createMs, logoutMs, fails] of [
      [0, FIRST_SESSION_MS, 0, true],
      [0, 0, FIRST_SESSION_MS, true],
      [0, 20_000, 5000, true],
      [0, 20_000, 4000, false],
      // However slow the engine's start, only the account's time counts:
      [10 * FIRST_SESSION_MS, 3000, 1000, false],
      [10 * FIRST_SESSION_MS, 20_000, 5000, true]
    ] as const) {
      const b: Bench = bench({
        answers: {
          'engine-status': () => {
            b.clock.now += engineMs
            return {}
          },
          'create-account': () => {
            b.clock.now += createMs
            return { stdout: '{"sessionId":"sess_0"}' }
          },
          logout: () => {
            b.clock.now += logoutMs
            return {}
          }
        }
      })
      if (fails) {
        assert.match(
          await failure(b, { ipValidation: 'enforce' }),
          /^Fresh account: create-account and logout took 25 s together/
        )
        assert.deepEqual(b.steps, ['engine-status', 'create-account', 'logout'])
      } else {
        await b.maker.freshAccount({ ipValidation: 'enforce' })
        assert.equal(b.posted.length, 1)
      }
    }
  })

  it('names the step that failed, and never reaches the route', async () => {
    const envelope = JSON.stringify({
      error: { code: 'NETWORK_ERROR', message: 'no server', status: 503 }
    })
    for (const step of [
      'engine-status',
      'create-account',
      'logout',
      'login-with-pin',
      'account-info'
    ]) {
      const b = bench({
        answers: { [step]: () => ({ code: 5, stderr: envelope }) }
      })
      assert.equal(
        await failure(b, { ipValidation: 'enforce' }),
        `Fresh account: ${step} exited 5 with NETWORK_ERROR`
      )
      assert.equal(b.steps.at(-1), step)
      assert.deepEqual(b.posted, [])
    }
  })

  it('says how else a step failed', async () => {
    const cases: Array<[() => Partial<CliResult>, string]> = [
      [() => ({ code: 1, stderr: 'crashed' }), 'exited 1'],
      [() => ({ code: 1, killed: true }), 'was killed at its time limit'],
      [() => ({ stdout: '{}' }), 'answered no sessionId'],
      [() => ({ stdout: 'not json' }), 'answered no sessionId'],
      [
        () => {
          throw new Error('spawn failed')
        },
        'did not run: spawn failed'
      ]
    ]
    for (const [answer, said] of cases) {
      const b = bench({ answers: { 'create-account': answer } })
      assert.equal(await failure(b), `Fresh account: create-account ${said}`)
    }
    const b = bench({
      answers: {
        'account-info': () => ({ stdout: '{"rootLoginId":"AQ+/=="}' })
      }
    })
    assert.equal(
      await failure(b),
      'Fresh account: account-info answered a rootLoginId that is not base58'
    )
  })

  it('names the route when it fails', async () => {
    const b = bench({
      route: () => {
        throw new Error('the control server answered 503')
      }
    })
    assert.equal(
      await failure(b),
      'Fresh account: setting bypass failed: the control server answered 503'
    )
  })

  it('makes accounts asked for at once one after the other, also after one that failed', async () => {
    // As the CLI does, `account-info` reads the session saved last:
    const ids = [1, 2, 3, 4].map(byte => Buffer.alloc(32, byte))
    let made = 0
    let tries = 0
    const b = bench({
      answers: {
        'create-account': () => {
          if (++tries === 2) return { code: 5 }
          return { stdout: `{"sessionId":"sess_${++made}"}` }
        },
        'account-info': () => ({
          stdout: JSON.stringify({ rootLoginId: base58.encode(ids[made - 1]) })
        })
      }
    })
    const [one, failed, two, three] = await Promise.allSettled([
      b.maker.freshAccount(),
      b.maker.freshAccount(),
      b.maker.freshAccount({ ipValidation: 'enforce' }),
      b.maker.freshAccount({ shared: true })
    ])
    assert.equal(failed.status, 'rejected')
    assert.deepEqual(
      [one, two, three].map(
        each => each.status === 'fulfilled' && each.value.loginId
      ),
      ids.slice(0, 3).map(id => id.toString('base64'))
    )
    assert.deepEqual(b.posted, [
      [ids[0].toString('base64'), 'bypass'],
      [ids[1].toString('base64'), 'enforce'],
      [ids[2].toString('base64'), 'bypass']
    ])
  })

  it('tells of each account it answers, and which were asked for as shared', async () => {
    const told: Array<[string, boolean]> = []
    const laneAccount: LaneAccount = {}
    const answers: Record<string, () => Partial<CliResult>> = {}
    const { maker } = bench({
      answers,
      deps: {
        laneAccount,
        onAccount: ({ sessionId }, isShared) => told.push([sessionId, isShared])
      }
    })
    assert.deepEqual(told, [])
    const own = await maker.freshAccount()
    const made = await maker.freshAccount({ shared: true })
    const again = await maker.freshAccount({ shared: true })
    assert.deepEqual(told, [
      [own.sessionId, false],
      [made.sessionId, true],
      [again.sessionId, true]
    ])
    // One that failed is none:
    answers['account-info'] = () => ({ code: 1 })
    const broken = bench({
      answers,
      deps: { onAccount: () => assert.fail('it told of no account') }
    })
    await assert.rejects(broken.maker.freshAccount())
  })

  it('needs the CLI', async () => {
    assert.match(
      await failure(bench({ deps: { cli: undefined } })),
      /cli: true/
    )
  })
})

describe('a shared fresh account', () => {
  it('is made once for a lane, and signed in again on each later session', async () => {
    const laneAccount: LaneAccount = {}
    const first = bench({ deps: { laneAccount } })
    const made = await first.maker.freshAccount({ shared: true })
    assert.deepEqual(first.posted, [[LOGIN_B64, 'bypass']])

    const second = bench({ deps: { laneAccount } })
    const again = await second.maker.freshAccount({ shared: true })
    assert.deepEqual(again, { ...made, sessionId: 'sess_1' })
    assert.deepEqual(second.posted, [])
    assert.deepEqual(second.calls, [
      {
        args: ['login-with-password', `--username=${made.username}`],
        env: { EDGE_CLI_PASSWORD: made.password }
      }
    ])
    // One of the scenario's own is another account, and leaves the lane's:
    const own = await second.maker.freshAccount()
    assert.notEqual(own.username, made.username)
    assert.equal(laneAccount.account?.username, made.username)
  })

  it('is made once when it is asked for twice at once', async () => {
    const b = bench({ deps: { laneAccount: {} } })
    const [one, two] = await Promise.all([
      b.maker.freshAccount({ shared: true }),
      b.maker.freshAccount({ shared: true })
    ])
    assert.equal(one.username, two.username)
    assert.deepEqual(b.steps, [
      'create-account',
      'account-info',
      'route bypass',
      'login-with-password'
    ])
  })

  it('is made at each call outside a lane', async () => {
    const b = bench()
    const one = await b.maker.freshAccount({ shared: true })
    const two = await b.maker.freshAccount({ shared: true })
    assert.notEqual(one.username, two.username)
  })

  it('cannot be an enforce account', async () => {
    const b = bench({ deps: { laneAccount: {} } })
    assert.match(
      await failure(b, { shared: true, ipValidation: 'enforce' }),
      /a shared account cannot have ipValidation 'enforce'/
    )
    assert.deepEqual(b.steps, [])
  })
})

describe('a run with a fresh account', () => {
  it('leaves neither its password nor its PIN in its files and lines', async () => {
    // A PIN that is no port, pid or year, so finding it anywhere is a leak:
    const PIN = '0391'
    const { randomBytes } = crypto
    mock.method(crypto, 'randomBytes', (size: number) =>
      size === PIN.length ? Uint8Array.of(0, 3, 9, 1) : randomBytes(size)
    )
    const fake = fakeMason()
    await fake.target()
    fake.devices.addPhone({ id: 'phone-1@lab', platform: 'ios' })
    const { checkout, testFile, harness } = fixtureCheckout({
      spec: `
export default {
  id: 'accounts/login/wallets', fixtures: ['hello'], cli: true,
  surfaces: {
    'ios-app': { devices: [{ role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }] }
  },
  scenarios: {
    hello: async ctx => {
      const account = await ctx.accounts.freshAccount({ ipValidation: 'enforce' })
      throw new Error('typed ' + account.password)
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

    const secrets: Record<string, string> = {}
    const deps = runDeps(fake, {
      load: file => loadSpec(file, { checkout, harness }),
      // The real CLI session, over a CLI that echoes what it was given:
      edgeCli: async () =>
        await buildEdgeCli(checkout, {
          say: line => deps.lines.push(line),
          tmp: checkout,
          lock: async (_dir, fn) => await fn(),
          runAlive: () => true,
          exec: async (_file, _args, options) => {
            const env = options?.env ?? {}
            for (const name of ['EDGE_CLI_NEW_PASSWORD', 'EDGE_CLI_NEW_PIN'])
              if (env[name] != null) secrets[name] = String(env[name])
            return {
              code: 0,
              stdout: JSON.stringify({
                sessionId: 'sess_abc',
                rootLoginId: LOGIN_ID,
                password: env.EDGE_CLI_NEW_PASSWORD,
                pin: env.EDGE_CLI_NEW_PIN ?? env.EDGE_CLI_PIN
              }),
              stderr: `got ${String(env.EDGE_CLI_NEW_PASSWORD)}`
            }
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
    assert.equal(answer.status, 'failed', answer.reason)
    assert.equal(answer.reason, 'typed <hidden>')
    assert.ok(deps.events.includes('ip validation enforce on p07'))

    const { EDGE_CLI_NEW_PASSWORD: password, EDGE_CLI_NEW_PIN: pin } = secrets
    assert.equal(password.length, 24)
    assert.equal(pin, PIN)
    const pinWord = new RegExp(`(?<![0-9A-Za-z])${PIN}(?![0-9A-Za-z])`)
    const texts: Record<string, string> = { lines: deps.lines.join('\n') }
    for (const name of readdirSync(answer.runDir, {
      recursive: true,
      encoding: 'utf8'
    })) {
      try {
        texts[name] = readFileSync(join(answer.runDir, name), 'utf8')
      } catch {} // A directory.
    }
    assert.match(texts['cli.log'], /create-account --username=e2e-/)
    assert.ok(texts['result.json'].includes('typed <hidden>'))
    for (const [name, text] of Object.entries(texts)) {
      assert.ok(!text.includes(password), `the password is in ${name}`)
      assert.ok(!pinWord.test(text), `the PIN is in ${name}`)
    }
  })
})
