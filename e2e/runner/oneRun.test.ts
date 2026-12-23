import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import { callCli, type CliResult, type CliRunner } from '../core/cliCalls'
import type { OneRunSeed } from '../core/context'
import { HarnessError } from '../core/result'
import { TEST_SEED } from '../test/seedPhrase'
import { buildEdgeCli } from './edgeCli'
import { loadSpec } from './load'
import { makeOneRunSeed } from './oneRun'
import { forgetAll, hide, isRemembered } from './redact'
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
    for (const secret of Object.values(fake.secrets).flat())
      assert.doesNotMatch(secret.name, /pool|escrow|fund/i)

    const { checkout, testFile, harness } = fixtureCheckout({
      spec: `
export default {
  id: 'accounts/login/wallets', fixtures: ['hello'], cli: true,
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
    for (const [name, text] of Object.entries(texts))
      assert.ok(!text.includes(TEST_SEED), `the seed is in ${name}`)
    assert.deepEqual(
      fake.requests.filter(({ path }) => path.includes('/secrets')),
      []
    )
  })
})
