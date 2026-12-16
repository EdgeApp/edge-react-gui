import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import {
  buildEdgeCli,
  CLI_BUILD_MS,
  CLI_CALL_MS,
  cliAppConfig,
  type EdgeCliDeps,
  enginePids,
  hideSessions
} from './edgeCli'
import { HarnessFault } from './errors'
import type { Exec, ExecOptions } from './exec'
import { forgetAll, remember } from './redact'

const KEY = { apiKey: 'cli-key', apiSecret: 'ab'.repeat(32) }

interface Call {
  file: string
  args: string[]
  options?: ExecOptions
}

/** A checkout with a built bundle, unless `bundle` is false. */
function checkout(options: { bundle?: boolean; config?: string } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'edge-cli-checkout-'))
  if (options.bundle !== false) {
    mkdirSync(join(dir, 'lib'))
    writeFileSync(join(dir, 'lib', 'edgeCli.js'), '')
  }
  if (options.config != null)
    writeFileSync(join(dir, 'config.json'), options.config)
  return dir
}

/**
 * An exec that answers each call from `answer`, and records it. The
 * engine-config call writes an `engine.json` under the session's home, as the
 * CLI's engine does once it has started.
 */
function bench(
  answer: (call: Call) => {
    code: number
    stdout?: string
    stderr?: string
  } = () => ({
    code: 0
  })
): {
  deps: EdgeCliDeps
  calls: Call[]
  lines: string[]
  killed: number[]
  tmp: string
} {
  const calls: Call[] = []
  const lines: string[] = []
  const killed: number[] = []
  const tmp = mkdtempSync(join(tmpdir(), 'edge-cli-tmp-'))
  const exec: Exec = async (file, args, options) => {
    const call = { file, args, options }
    calls.push(call)
    const { code, stdout = '', stderr = '' } = answer(call)
    return { code, stdout, stderr }
  }
  return {
    deps: {
      exec,
      say: line => lines.push(line),
      tmp,
      kill: pid => killed.push(pid)
    },
    calls,
    lines,
    killed,
    tmp
  }
}

/** Writes an engine.json under a session's home, as a started engine does. */
function startEngine(home: string, pid: number | string = 4242): void {
  const dir = join(home, '.edge-cli', 'run', 'abcdef0123456789')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'engine.json'), JSON.stringify({ pid }))
}

afterEach(() => {
  forgetAll()
})

describe('buildEdgeCli', () => {
  it("runs the checkout's build:cli and answers its bundle and plugin settings", async () => {
    const dir = checkout({
      config: JSON.stringify({
        corePlugins: { bitcoin: { key: 'x' } },
        swapPlugins: { thorchain: true },
        BETA_FEATURES: true,
        guiApiKeys: { not: 'copied' }
      })
    })
    const b = bench()
    const cli = await buildEdgeCli(dir, b.deps)
    assert.equal(cli.bundle, join(dir, 'lib', 'edgeCli.js'))
    assert.deepEqual(cli.appConfig, {
      corePlugins: { bitcoin: { key: 'x' } },
      swapPlugins: { thorchain: true },
      BETA_FEATURES: true
    })
    assert.deepEqual(
      b.calls.map(call => [call.file, call.args, call.options]),
      [
        [
          'npm',
          ['run', '-s', 'build:cli'],
          { cwd: dir, timeoutMs: CLI_BUILD_MS }
        ]
      ]
    )
    assert.deepEqual(b.lines, [
      'building the CLI from this checkout (npm run build:cli)'
    ])
  })

  it('says when the checkout has no corePlugins to turn keyed plugins on', async () => {
    const b = bench()
    await buildEdgeCli(checkout(), b.deps)
    assert.ok(
      b.lines.includes(
        'the checkout has no config.json corePlugins: the CLI turns on only the plugins that need no keys'
      )
    )
  })

  it('is a fault, with the hidden tail of its output, when the build fails', async () => {
    remember('build-secret-value')
    const b = bench(() => ({
      code: 2,
      stdout: 'line 1\nleaked build-secret-value\n',
      stderr: 'rollup: boom'
    }))
    await assert.rejects(buildEdgeCli(checkout(), b.deps), (error: Error) => {
      assert.ok(error instanceof HarnessFault)
      assert.equal(
        error.message,
        'npm run build:cli failed (exit 2):\nline 1\nleaked <hidden>\n\nrollup: boom'
      )
      return true
    })
  })

  it('is a fault when the build writes no bundle', async () => {
    const dir = checkout({ bundle: false })
    await assert.rejects(
      buildEdgeCli(dir, bench().deps),
      new RegExp(`wrote no ${join(dir, 'lib', 'edgeCli.js')}`)
    )
  })
})

describe('cliAppConfig', () => {
  it('answers nothing for a missing or unreadable config.json', () => {
    assert.deepEqual(cliAppConfig(checkout()), {})
    assert.deepEqual(cliAppConfig(checkout({ config: '{ nope' })), {})
    assert.deepEqual(cliAppConfig(checkout({ config: 'null' })), {})
  })
})

describe('a CLI session', () => {
  it("runs the bundle on the stack with its own home, data, key and the checkout's plugins", async () => {
    const dir = checkout({ config: '{"corePlugins":{"bitcoin":true}}' })
    const runDir = mkdtempSync(join(tmpdir(), 'edge-cli-run-'))
    const b = bench(() => ({ code: 0, stdout: '{"ok":true}\n' }))
    const cli = await buildEdgeCli(dir, b.deps)
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })

    const [home] = readdirSync(b.tmp).map(name => join(b.tmp, name))
    assert.match(home, /e2e-cli-/)
    assert.deepEqual(
      JSON.parse(readFileSync(join(home, 'keys.json'), 'utf8')),
      {
        edgeApiKey: 'cli-key',
        edgeApiSecret: 'ab'.repeat(32)
      }
    )
    assert.deepEqual(
      JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')),
      { corePlugins: { bitcoin: true } }
    )
    assert.equal(statSync(join(home, 'keys.json')).mode & 0o777, 0o600)
    assert.equal(statSync(join(home, 'data')).mode & 0o777, 0o700)

    const answer = await session.run(['login-with-password', '--username=u'], {
      EDGE_CLI_PASSWORD: 'pw-value-123'
    })
    assert.deepEqual(answer, { code: 0, stdout: '{"ok":true}\n', stderr: '' })
    const call = b.calls[1]
    assert.equal(call.file, process.execPath)
    assert.deepEqual(call.args, [
      join(dir, 'lib', 'edgeCli.js'),
      '--stack',
      'p07',
      '-d',
      join(home, 'data'),
      'login-with-password',
      '--username=u'
    ])
    assert.equal(call.options?.cwd, home)
    assert.equal(call.options?.timeoutMs, CLI_CALL_MS)
    // None of the runner's variables but PATH:
    assert.deepEqual(call.options?.env, {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      EDGE_CLI_FORCE_KEYS_JSON: '1',
      EDGE_CLI_PASSWORD: 'pw-value-123'
    })
    await session.close()
    assert.equal(existsSync(home), false)
  })

  it('writes each call to cli.log, naming its variables and hiding secrets', async () => {
    remember('sess_secretsessionid')
    const runDir = mkdtempSync(join(tmpdir(), 'edge-cli-run-'))
    const b = bench(call =>
      call.args.includes('account-info')
        ? { code: 0, stdout: '{"sessionId":"sess_secretsessionid"}' }
        : call.args.includes('logout')
        ? { code: 3, stdout: '', stderr: 'bad\n' }
        : { code: 0 }
    )
    const cli = await buildEdgeCli(checkout(), b.deps)
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    await session.run(['account-info'], {
      EDGE_CLI_PIN: '1234',
      EDGE_CLI_PASSWORD: 'x'
    })
    await session.run(['logout'], {})
    assert.equal(
      readFileSync(join(runDir, 'cli.log'), 'utf8'),
      [
        '$ edge-cli account-info   (with EDGE_CLI_PASSWORD, EDGE_CLI_PIN)',
        '{"sessionId":"<hidden>"}',
        '[exit 0]',
        '',
        '$ edge-cli logout',
        'bad',
        '[exit 3]',
        '',
        ''
      ].join('\n')
    )
    await session.close()
  })

  it('refuses a call after it is closed, and closes once', async () => {
    const b = bench()
    const cli = await buildEdgeCli(checkout(), b.deps)
    const runDir = mkdtempSync(join(tmpdir(), 'edge-cli-run-'))
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    await session.close()
    await session.close()
    await assert.rejects(session.run(['account-info'], {}), /closed/)
    // No engine ever started, so no engine-stop:
    assert.equal(b.calls.length, 1)
  })

  it('stops a started engine, and ends it by pid when engine-stop fails', async () => {
    for (const stopCode of [0, 1]) {
      const b = bench(call =>
        call.args.includes('engine-stop') ? { code: stopCode } : { code: 0 }
      )
      const cli = await buildEdgeCli(checkout(), b.deps)
      const runDir = mkdtempSync(join(tmpdir(), 'edge-cli-run-'))
      const session = cli.open({ stackName: 'p07', runDir, key: KEY })
      const [home] = readdirSync(b.tmp).map(name => join(b.tmp, name))
      startEngine(home)
      await session.close()
      assert.deepEqual(b.calls.at(-1)?.args.slice(-1), ['engine-stop'])
      assert.deepEqual(b.killed, stopCode === 0 ? [] : [4242])
      assert.equal(existsSync(home), false)
    }
  })

  it('still removes its home when a pid cannot be ended', async () => {
    const b = bench(call =>
      call.args.includes('engine-stop') ? { code: 1 } : { code: 0 }
    )
    b.deps.kill = () => {
      throw new Error('ESRCH')
    }
    const cli = await buildEdgeCli(checkout(), b.deps)
    const runDir = mkdtempSync(join(tmpdir(), 'edge-cli-run-'))
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const [home] = readdirSync(b.tmp).map(name => join(b.tmp, name))
    startEngine(home)
    await session.close()
    assert.equal(existsSync(home), false)
  })
})

describe('hideSessions', () => {
  it("keeps a sessionId's prefix and hides its token", () => {
    assert.equal(
      hideSessions('{"sessionId": "sess_fMgK47ANfCJgE8mjM3Rse"} sess_ x'),
      '{"sessionId": "sess_<hidden>"} sess_ x'
    )
  })
})

describe('enginePids', () => {
  it('reads each profile engine.json pid, skipping a bad one', () => {
    const home = mkdtempSync(join(tmpdir(), 'edge-cli-home-'))
    assert.deepEqual(enginePids(home), [])
    startEngine(home, 77)
    const bad = join(home, '.edge-cli', 'run', 'bad')
    mkdirSync(bad)
    writeFileSync(join(bad, 'engine.json'), '{ nope')
    mkdirSync(join(home, '.edge-cli', 'run', 'empty'))
    const odd = join(home, '.edge-cli', 'run', 'odd')
    mkdirSync(odd)
    writeFileSync(join(odd, 'engine.json'), '{"pid":"12"}')
    assert.deepEqual(enginePids(home), [77])
  })
})
