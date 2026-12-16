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
  ENGINE_GONE_MS,
  enginePids,
  hideKeyFields,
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
    writeFileSync(join(dir, 'lib', 'edgeCli.js'), '// cli')
    writeFileSync(join(dir, 'lib', 'edgeEngine.js'), '// engine')
  }
  if (options.config != null)
    writeFileSync(join(dir, 'config.json'), options.config)
  return dir
}

/**
 * An exec that answers each call from `answer`, and records it. Engines are
 * alive while `live` holds their pid; a pause takes the clock forward.
 */
function bench(
  answer: (call: Call) => {
    code: number
    stdout?: string
    stderr?: string
    killed?: 'gone'
  } = () => ({
    code: 0
  })
): {
  deps: EdgeCliDeps
  calls: Call[]
  lines: string[]
  signals: Array<[number, string | undefined]>
  live: Set<number>
  paused: number[]
  tmp: string
} {
  const calls: Call[] = []
  const lines: string[] = []
  const signals: Array<[number, string | undefined]> = []
  const live = new Set<number>()
  const paused: number[] = []
  const tmp = mkdtempSync(join(tmpdir(), 'edge-cli-tmp-'))
  const exec: Exec = async (file, args, options) => {
    const call = { file, args, options }
    calls.push(call)
    const { code, stdout = '', stderr = '', killed } = answer(call)
    return killed == null
      ? { code, stdout, stderr }
      : { code, stdout, stderr, killed }
  }
  return {
    deps: {
      exec,
      say: line => lines.push(line),
      tmp,
      kill: (pid, signal) => {
        signals.push([pid, signal])
        live.delete(pid)
      },
      alive: pid => live.has(pid),
      pause: async ms => {
        paused.push(ms)
      },
      lock: async (_dir, fn) => await fn()
    },
    calls,
    lines,
    signals,
    live,
    paused,
    tmp
  }
}

/** Writes an engine.json under a session's home, as a started engine does. */
function startEngine(
  home: string,
  pid: number | string = 4242,
  profile = 'abcdef0123456789'
): void {
  const dir = join(home, '.edge-cli', 'run', profile)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'engine.json'), JSON.stringify({ pid }))
}

/** The session's copy of the bundle, under the checkout's lib/. */
const binOf = (checkoutDir: string): string => {
  const [bin] = readdirSync(join(checkoutDir, 'lib'))
    .filter(name => name.startsWith('e2e-cli-'))
    .map(name => join(checkoutDir, 'lib', name))
  return bin
}

const homeOf = (tmp: string): string => {
  const [home] = readdirSync(tmp).map(name => join(tmp, name))
  return home
}

afterEach(() => {
  forgetAll()
})

describe('buildEdgeCli', () => {
  it("runs the checkout's build:cli as a process group, holding the lib lock", async () => {
    const dir = checkout()
    const b = bench()
    const locked: string[] = []
    b.deps.lock = async (lockDir, fn) => {
      locked.push(lockDir)
      return await fn()
    }
    await buildEdgeCli(dir, b.deps)
    assert.deepEqual(locked, [join(dir, 'lib')])
    assert.deepEqual(
      b.calls.map(call => [call.file, call.args, call.options]),
      [
        [
          'npm',
          ['run', '-s', 'build:cli'],
          { cwd: dir, timeoutMs: CLI_BUILD_MS, group: true }
        ]
      ]
    )
    assert.deepEqual(b.lines, [
      'building the CLI from this checkout (npm run build:cli)',
      'the checkout has no config.json corePlugins: the CLI turns on only the plugins that need no keys'
    ])
  })

  it('builds under the real directory lock by default', async () => {
    const dir = checkout()
    const b = bench()
    delete b.deps.lock
    await buildEdgeCli(dir, b.deps)
    assert.equal(b.calls.length, 1)
    assert.equal(existsSync(join(dir, 'lib', 'edge-e2e.lock')), false)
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

  it('keeps its own copy, so a later build cannot change a session', async () => {
    const dir = checkout()
    const b = bench()
    const cli = await buildEdgeCli(dir, b.deps)
    writeFileSync(join(dir, 'lib', 'edgeCli.js'), '// rebuilt by another run')
    const runDir = mkdtempSync(join(tmpdir(), 'edge-cli-run-'))
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const bin = binOf(dir)
    assert.equal(readFileSync(join(bin, 'edgeCli.js'), 'utf8'), '// cli')
    assert.equal(readFileSync(join(bin, 'edgeEngine.js'), 'utf8'), '// engine')
    await session.close()
    assert.equal(existsSync(bin), false)
  })
})

describe('cliAppConfig', () => {
  it("answers the CLI's fields of the checkout's config.json", () => {
    assert.deepEqual(
      cliAppConfig(
        checkout({
          config: JSON.stringify({
            corePlugins: { bitcoin: { key: 'x' } },
            swapPlugins: { thorchain: true },
            BETA_FEATURES: true,
            guiApiKeys: { not: 'copied' }
          })
        })
      ),
      {
        corePlugins: { bitcoin: { key: 'x' } },
        swapPlugins: { thorchain: true },
        BETA_FEATURES: true
      }
    )
  })

  it('answers nothing for a missing config.json', () => {
    assert.deepEqual(cliAppConfig(checkout()), {})
  })

  it('is a fault, quoting nothing, for one that does not parse or fit', () => {
    const bad = checkout({ config: '{ "corePlugins": secret-key-123' })
    assert.throws(
      () => cliAppConfig(bad),
      (error: Error) =>
        error instanceof HarnessFault &&
        error.message === `${join(bad, 'config.json')} is not valid JSON`
    )
    const wrong = checkout({ config: '{"corePlugins":true}' })
    assert.throws(
      () => cliAppConfig(wrong),
      (error: Error) =>
        error instanceof HarnessFault &&
        error.message.startsWith(
          `${join(wrong, 'config.json')} does not fit the CLI's config.json`
        )
    )
  })
})

describe('a CLI session', () => {
  it("runs its bundle on the stack with its own home, data, key and the checkout's plugins", async () => {
    const dir = checkout({ config: '{"corePlugins":{"bitcoin":true}}' })
    const runDir = mkdtempSync(join(tmpdir(), 'edge-cli-run-'))
    const b = bench(() => ({ code: 0, stdout: '{"ok":true}\n' }))
    const cli = await buildEdgeCli(dir, b.deps)
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })

    const home = homeOf(b.tmp)
    assert.match(home, /e2e-cli-/)
    // The bundle runs from inside the checkout, so its requires resolve from
    // the checkout's node_modules, never through a shared /tmp:
    assert.equal(binOf(dir).startsWith(join(dir, 'lib', 'e2e-cli-')), true)
    assert.equal(statSync(binOf(dir)).mode & 0o777, 0o700)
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
    assert.equal(statSync(join(runDir, 'cli.log')).mode & 0o777, 0o600)

    const answer = await session.run(['login-with-password', '--username=u'], {
      EDGE_CLI_PASSWORD: 'pw-value-123'
    })
    assert.deepEqual(answer, { code: 0, stdout: '{"ok":true}\n', stderr: '' })
    const call = b.calls[1]
    assert.equal(call.file, process.execPath)
    assert.deepEqual(call.args, [
      join(binOf(dir), 'edgeCli.js'),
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

  it('makes its home under /tmp by default, so the socket path stays short', async () => {
    const b = bench()
    delete b.deps.tmp
    const cli = await buildEdgeCli(checkout(), b.deps)
    const runDir = mkdtempSync(join(tmpdir(), 'edge-cli-run-'))
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    await session.run(['account-info'], {})
    assert.match(String(b.calls[1].options?.cwd), /^\/tmp\/e2e-cli-/)
    await session.close()
  })

  it('removes its home, and throws, when the home cannot be written', async () => {
    const b = bench()
    const cli = await buildEdgeCli(checkout(), b.deps)
    assert.throws(() =>
      cli.open({
        stackName: 'p07',
        runDir: join(b.tmp, 'no', 'such', 'dir'),
        key: KEY
      })
    )
    assert.deepEqual(readdirSync(b.tmp), [])
  })

  it('writes each call to cli.log whole, naming its variables and hiding secrets', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'edge-cli-run-'))
    const b = bench(call =>
      call.args.includes('account-info')
        ? {
            code: 0,
            // Nothing remembered this id: hideSessions alone hides it.
            stdout:
              '{"sessionId":"sess_fMgK47ANfCJgE8mjM3Rse","loginKey":"lk-secret","echo":"pin-9876"}',
            stderr: 'warn'
          }
        : call.args.includes('logout')
        ? { code: 3, stdout: '', stderr: 'bad\n' }
        : call.args.includes('sync')
        ? { code: 1, killed: 'gone' }
        : { code: 0 }
    )
    const cli = await buildEdgeCli(checkout(), b.deps)
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    await session.run(['account-info'], {
      EDGE_CLI_PIN: 'pin-9876',
      EDGE_CLI_PASSWORD: 'x'
    })
    await session.run(['logout'], {})
    const slow = await session.run(['sync'], {})
    assert.equal(slow.killed, true)
    assert.equal(
      readFileSync(join(runDir, 'cli.log'), 'utf8'),
      [
        '$ edge-cli account-info   (with EDGE_CLI_PASSWORD, EDGE_CLI_PIN)',
        '{"sessionId":"sess_<hidden>","loginKey":"<hidden>","echo":"<hidden>"}',
        'warn',
        '[exit 0]',
        '',
        '$ edge-cli logout',
        'bad',
        '[exit 3]',
        '',
        '$ edge-cli sync',
        '[exit 1, killed at its time limit]',
        '',
        ''
      ].join('\n')
    )
    await session.close()
  })

  it('runs one call at a time, so the log never interleaves', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'edge-cli-run-'))
    let running = 0
    let most = 0
    const b = bench()
    b.deps.exec = async (file, args) => {
      b.calls.push({ file, args })
      running++
      most = Math.max(most, running)
      await new Promise(resolve => setTimeout(resolve, 5))
      running--
      return { code: 0, stdout: `${args.at(-1) ?? ''}\n`, stderr: '' }
    }
    const cli = await buildEdgeCli(checkout(), b.deps)
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    await Promise.all([session.run(['first'], {}), session.run(['second'], {})])
    assert.equal(most, 1)
    assert.equal(
      readFileSync(join(runDir, 'cli.log'), 'utf8'),
      '$ edge-cli first\nfirst\n[exit 0]\n\n$ edge-cli second\nsecond\n[exit 0]\n\n'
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

  it('waits for a stopped engine to be gone before it removes the home', async () => {
    const b = bench()
    let polls = 0
    b.deps.alive = pid => {
      // Gone on the third look:
      if (++polls >= 3) b.live.delete(pid)
      return b.live.has(pid)
    }
    const cli = await buildEdgeCli(checkout(), b.deps)
    const runDir = mkdtempSync(join(tmpdir(), 'edge-cli-run-'))
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const home = homeOf(b.tmp)
    startEngine(home, 4242)
    b.live.add(4242)
    await session.close()
    assert.deepEqual(b.calls.at(-1)?.args.slice(-1), ['engine-stop'])
    assert.equal(b.paused.length, 2)
    assert.deepEqual(b.signals, [])
    assert.equal(existsSync(home), false)
  })

  it('ends an engine by pid when engine-stop fails, and kills one still there at the deadline', async () => {
    const b = bench(call =>
      call.args.includes('engine-stop') ? { code: 1 } : { code: 0 }
    )
    b.deps.kill = (pid, signal) => {
      b.signals.push([pid, signal])
      // SIGTERM is ignored; SIGKILL ends it:
      if (signal === 'SIGKILL') b.live.delete(pid)
    }
    const cli = await buildEdgeCli(checkout(), b.deps)
    const runDir = mkdtempSync(join(tmpdir(), 'edge-cli-run-'))
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const home = homeOf(b.tmp)
    startEngine(home, 4242)
    startEngine(home, 4343, 'fedcba9876543210')
    b.live.add(4242)
    b.live.add(4343)
    await session.close()
    assert.deepEqual(b.signals, [
      [4242, 'SIGTERM'],
      [4343, 'SIGTERM'],
      [4242, 'SIGKILL'],
      [4343, 'SIGKILL']
    ])
    assert.equal(b.paused.length, ENGINE_GONE_MS / 250)
    assert.equal(existsSync(home), false)
  })

  it('keeps the engine logs, redacted, and still removes its home when a pid cannot be signalled', async () => {
    const b = bench(call =>
      call.args.includes('engine-stop') ? { code: 1 } : { code: 0 }
    )
    b.deps.kill = () => {
      throw new Error('ESRCH')
    }
    const cli = await buildEdgeCli(checkout(), b.deps)
    const runDir = mkdtempSync(join(tmpdir(), 'edge-cli-run-'))
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const home = homeOf(b.tmp)
    startEngine(home)
    mkdirSync(join(home, '.edge-cli', 'logs'), { recursive: true })
    writeFileSync(
      join(home, '.edge-cli', 'logs', 'engine-abc.log'),
      'wallet failed for sess_fMgK47ANfCJgE8mjM3Rse\n'
    )
    await session.close()
    assert.equal(
      readFileSync(join(runDir, 'cli-engine-logs', 'engine-abc.log'), 'utf8'),
      'wallet failed for sess_<hidden>\n'
    )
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

describe('hideKeyFields', () => {
  it('hides the value of every key field, and nothing else', () => {
    assert.equal(
      hideKeyFields(
        '{"loginKey": "a", "recoveryKey":"b","otpKey":"c","otpResetToken":"d","dataKey":"e","syncKey":"f","name":"g"}'
      ),
      '{"loginKey": "<hidden>", "recoveryKey":"<hidden>","otpKey":"<hidden>","otpResetToken":"<hidden>","dataKey":"<hidden>","syncKey":"<hidden>","name":"g"}'
    )
  })
})

describe('enginePids', () => {
  it('reads each profile engine.json pid through the run file cleaner, skipping a bad one', () => {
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
