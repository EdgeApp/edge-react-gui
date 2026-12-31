import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import { asArray, asJSON, asNumber, asObject, asString } from 'cleaners'

import {
  LOCK_FILE,
  type LockHolder,
  noteChild,
  readHolder
} from './compositions/dirLock'
import {
  buildEdgeCli,
  CLI_BUILD_MS,
  CLI_CALL_MS,
  CLI_TIMEOUT_SECONDS,
  cliAppConfig,
  type EdgeCliDeps,
  ENGINE_GONE_MS,
  enginePids,
  hideKeyFields,
  hideSessions,
  psCommandOf,
  reapOrphanSessions,
  withheldArgs
} from './edgeCli'
import { HarnessFault } from './errors'
import { type Exec, execFile, type ExecOptions } from './exec'
import { forgetAll, hide, isRemembered, remember } from './redact'

const KEY = { apiKey: 'cli-key', apiSecret: 'ab'.repeat(32) }

interface Call {
  file: string
  args: string[]
  options?: ExecOptions
}

/**
 * A checkout with a built bundle, unless `bundle` is false, and a
 * `config.json` turning bitcoin on, unless `config` says otherwise (null for
 * none).
 */
function checkout(
  options: { bundle?: boolean; config?: string | null } = {}
): string {
  const { config = '{"corePlugins":{"bitcoin":true}}' } = options
  const dir = tempDir('edge-cli-checkout-')
  if (options.bundle !== false) {
    mkdirSync(join(dir, 'lib'))
    writeFileSync(join(dir, 'lib', 'edgeCli.js'), '// cli')
    writeFileSync(join(dir, 'lib', 'edgeEngine.js'), '// engine')
  }
  if (config != null) writeFileSync(join(dir, 'config.json'), config)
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
  foreign: Set<number>
  paused: number[]
  tmp: string
} {
  const calls: Call[] = []
  const lines: string[] = []
  const signals: Array<[number, string | undefined]> = []
  const live = new Set<number>()
  // Pids the OS gave to another process since an engine recorded them:
  const foreign = new Set<number>()
  let lib: string | undefined
  const paused: number[] = []
  const tmp = tempDir('edge-cli-tmp-')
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
      alive: pid => live.has(pid) || foreign.has(pid),
      // A session's engine runs its own copy of the engine bundle, beside
      // the client copy every call runs:
      commandOf: pid => {
        if (foreign.has(pid)) return 'node /somewhere/else/edgeEngine.js'
        if (lib == null || !live.has(pid)) return undefined
        const [bin] = readdirSync(lib).filter(name =>
          name.startsWith('e2e-cli-')
        )
        return bin == null
          ? undefined
          : `node ${join(lib, bin, 'edgeEngine.js')} --stack p07`
      },
      pause: async ms => {
        paused.push(ms)
      },
      lock: async (dir, fn) => {
        lib = dir
        return await fn()
      },
      // Every run is alive, so no test reaps a real session under /tmp:
      runAlive: () => true
    },
    calls,
    lines,
    signals,
    live,
    foreign,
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

/** The temporary directories this suite made, removed after each test. */
const madeDirs: string[] = []
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  madeDirs.push(dir)
  return dir
}

afterEach(() => {
  forgetAll()
  for (const dir of madeDirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

describe('reapOrphanSessions', () => {
  /** A session's home as `open` leaves it, naming its run and its copy. */
  const orphan = (
    tmp: string,
    lib: string,
    name: string,
    pid: number,
    stackName?: string
  ): { home: string; bin: string } => {
    const home = join(tmp, `e2e-cli-${name}`)
    const bin = join(lib, `e2e-cli-${name}`)
    mkdirSync(home)
    mkdirSync(bin, { recursive: true })
    writeFileSync(
      join(home, 'e2e-owner.json'),
      JSON.stringify({ pid, started: new Date().toISOString(), bin, stackName })
    )
    return { home, bin }
  }

  it('stops and removes the sessions of runs that are gone, and only those', async () => {
    const b = bench()
    const lib = join(checkout(), 'lib')
    const gone = orphan(b.tmp, lib, 'gone', 99_001)
    const running = orphan(b.tmp, lib, 'running', 99_002)
    // Being set up, or older than the owner file: no run named, so left:
    const unnamed = join(b.tmp, 'e2e-cli-unnamed')
    mkdirSync(unnamed)
    startEngine(gone.home, 4242)
    b.live.add(4242)
    b.deps.commandOf = pid =>
      b.live.has(pid) ? `node ${join(gone.bin, 'edgeEngine.js')}` : undefined
    b.deps.runAlive = owner => owner.pid === 99_002

    await reapOrphanSessions(b.deps)

    assert.deepEqual(b.signals, [[4242, 'SIGTERM']])
    assert.equal(existsSync(gone.home), false)
    assert.equal(existsSync(gone.bin), false)
    assert.equal(existsSync(running.home), true)
    assert.equal(existsSync(running.bin), true)
    assert.equal(existsSync(unnamed), true)
    assert.deepEqual(b.lines, [
      'removed the CLI session of a run that is gone (pid 99001)'
    ])
  })

  it("asks an orphan's engine to stop with its own bundle before any signal", async () => {
    const order: string[] = []
    const b = bench(call => {
      order.push(`exec ${call.args.at(-1) ?? ''}`)
      return { code: 0 }
    })
    const lib = join(checkout(), 'lib')
    const gone = orphan(b.tmp, lib, 'gone', 99_001, 'p07')
    const unnamed = orphan(b.tmp, lib, 'unnamed', 99_002)
    const odd = orphan(b.tmp, lib, 'odd', 99_003, '--rm')
    for (const { bin } of [gone, unnamed, odd])
      writeFileSync(join(bin, 'edgeCli.js'), '// cli')
    startEngine(gone.home, 4242)
    b.live.add(4242)
    b.deps.commandOf = pid =>
      b.live.has(pid) ? `node ${join(gone.bin, 'edgeEngine.js')}` : undefined
    const kill = b.deps.kill
    b.deps.kill = (pid, signal) => {
      order.push(`kill ${signal ?? ''}`)
      kill?.(pid, signal)
    }
    b.deps.runAlive = () => false

    await reapOrphanSessions(b.deps)

    // Only the session that names a well-formed stack is asked:
    assert.equal(b.calls.length, 1)
    const [call] = b.calls
    const claimed = call.options?.cwd ?? ''
    assert.match(claimed, /e2e-cli-gone\.reaping-\d+$/)
    // The data directory the engine booted with, whose profile it serves:
    assert.deepEqual(call.args, [
      join(gone.bin, 'edgeCli.js'),
      '--stack',
      'p07',
      '-d',
      join(gone.home, 'data'),
      '--no-spawn',
      'engine-stop'
    ])
    assert.deepEqual(call.options?.env, {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: claimed
    })
    assert.deepEqual(order, ['exec engine-stop', 'kill SIGTERM'])
    for (const { home } of [gone, unnamed, odd])
      assert.equal(existsSync(home), false)
  })

  it('stops the engine of a home a gone reaper had claimed where it was opened', async () => {
    const b = bench()
    const lib = join(checkout(), 'lib')
    const dropped = orphan(
      b.tmp,
      lib,
      'dropped.reaping-99999999',
      99_001,
      'p07'
    )
    writeFileSync(join(dropped.bin, 'edgeCli.js'), '// cli')
    b.deps.runAlive = () => false

    await reapOrphanSessions(b.deps)

    assert.equal(b.calls.length, 1)
    const args = b.calls[0].args
    assert.equal(
      args[args.indexOf('-d') + 1],
      join(b.tmp, 'e2e-cli-dropped', 'data')
    )
    assert.equal(existsSync(dropped.home), false)
  })

  it("stops an orphan's engine that `ps` cannot describe, signalling nothing", async () => {
    const b = bench(call => {
      // The stop reaches the engine, which goes:
      if (call.args.includes('engine-stop')) b.live.delete(4242)
      return { code: 0 }
    })
    const lib = join(checkout(), 'lib')
    const gone = orphan(b.tmp, lib, 'gone', 99_001, 'p07')
    writeFileSync(join(gone.bin, 'edgeCli.js'), '// cli')
    startEngine(gone.home, 4242)
    b.live.add(4242)
    b.deps.commandOf = () => undefined
    b.deps.runAlive = () => false

    await reapOrphanSessions(b.deps)

    assert.equal(b.calls.length, 1)
    assert.deepEqual(b.signals, [])
    assert.equal(b.live.has(4242), false)
    assert.equal(existsSync(gone.home), false)
    assert.deepEqual(b.lines, [
      'removed the CLI session of a run that is gone (pid 99001)'
    ])
  })

  it('leaves a home another run claims first', async () => {
    const b = bench()
    const lib = join(checkout(), 'lib')
    const gone = orphan(b.tmp, lib, 'gone', 99_001, 'p07')
    writeFileSync(join(gone.bin, 'edgeCli.js'), '// cli')
    startEngine(gone.home, 4242)
    b.live.add(4242)
    const other = `${gone.home}.reaping-1`
    // Another run renames it between this one's look and its claim:
    b.deps.runAlive = () => {
      renameSync(gone.home, other)
      return false
    }

    await reapOrphanSessions(b.deps)

    assert.deepEqual(b.calls, [])
    assert.deepEqual(b.signals, [])
    assert.deepEqual(b.lines, [])
    assert.equal(existsSync(other), true)
    assert.equal(existsSync(gone.bin), true)
  })

  it('says an engine that neither the stop nor `ps` can reach is left running', async () => {
    const b = bench(() => ({ code: 7 }))
    const lib = join(checkout(), 'lib')
    const gone = orphan(b.tmp, lib, 'gone', 99_001, 'p07')
    writeFileSync(join(gone.bin, 'edgeCli.js'), '// cli')
    startEngine(gone.home, 4242)
    b.live.add(4242)
    b.deps.commandOf = () => undefined
    b.deps.runAlive = () => false

    await reapOrphanSessions(b.deps)

    assert.deepEqual(b.signals, [])
    assert.equal(existsSync(gone.home), false)
    assert.deepEqual(b.lines, [
      'could not ask the engine of a run that is gone to stop (exit 7)',
      'the CLI engine (pid 4242) was still there after 240 s, and `ps` cannot confirm it is ours, so it was left running',
      'removed the CLI session of a run that is gone (pid 99001)'
    ])
  })

  it('says a stop killed at its time limit', async () => {
    const b = bench(() => ({ code: 1, killed: 'gone' }))
    const lib = join(checkout(), 'lib')
    const gone = orphan(b.tmp, lib, 'gone', 99_001, 'p07')
    writeFileSync(join(gone.bin, 'edgeCli.js'), '// cli')
    b.deps.runAlive = () => false

    await reapOrphanSessions(b.deps)

    assert.deepEqual(b.lines, [
      'could not ask the engine of a run that is gone to stop (killed at its time limit)',
      'removed the CLI session of a run that is gone (pid 99001)'
    ])
  })

  it('removes the path an engine re-creates as it shuts down', async () => {
    const b = bench(() => ({ code: 0 }))
    const lib = join(checkout(), 'lib')
    const gone = orphan(b.tmp, lib, 'gone', 99_001, 'p07')
    writeFileSync(join(gone.bin, 'edgeCli.js'), '// cli')
    startEngine(gone.home, 4242)
    b.live.add(4242)
    b.deps.commandOf = pid =>
      b.live.has(pid) ? `node ${join(gone.bin, 'edgeEngine.js')}` : undefined
    // The engine, signalled, finishes a sync under the path it was opened at:
    b.deps.kill = pid => {
      mkdirSync(join(gone.home, 'data', 'repo'), { recursive: true })
      b.live.delete(pid)
    }
    // A session another run opens meanwhile, which names its run, is kept:
    const other = orphan(b.tmp, lib, 'other', 99_002, 'p07')
    b.deps.runAlive = owner => owner.pid === 99_002

    await reapOrphanSessions(b.deps)

    assert.equal(existsSync(gone.home), false)
    assert.deepEqual(readdirSync(b.tmp), ['e2e-cli-other'])
    assert.equal(existsSync(other.home), true)
  })

  it('says a stop that fails, and still signals', async () => {
    const b = bench(() => ({ code: 7 }))
    const lib = join(checkout(), 'lib')
    const gone = orphan(b.tmp, lib, 'gone', 99_001, 'p07')
    writeFileSync(join(gone.bin, 'edgeCli.js'), '// cli')
    startEngine(gone.home, 4242)
    b.live.add(4242)
    b.deps.commandOf = pid =>
      b.live.has(pid) ? `node ${join(gone.bin, 'edgeEngine.js')}` : undefined
    b.deps.runAlive = () => false

    await reapOrphanSessions(b.deps)

    assert.deepEqual(b.signals, [[4242, 'SIGTERM']])
    assert.equal(existsSync(gone.home), false)
    assert.deepEqual(b.lines, [
      'could not ask the engine of a run that is gone to stop (exit 7)',
      'removed the CLI session of a run that is gone (pid 99001)'
    ])
  })

  it("never signals another process's pid, nor removes a copy outside a lib/", async () => {
    const b = bench()
    const elsewhere = tempDir('edge-cli-other-')
    const gone = orphan(b.tmp, elsewhere, 'gone', 99_001)
    startEngine(gone.home, 4242)
    b.foreign.add(4242)
    b.deps.runAlive = () => false

    await reapOrphanSessions(b.deps)

    assert.deepEqual(b.signals, [])
    assert.equal(existsSync(gone.home), false)
    assert.equal(existsSync(gone.bin), true)
  })

  it('never follows a link to a session, wherever it points', async () => {
    const b = bench()
    const elsewhere = tempDir('edge-cli-elsewhere-')
    const target = orphan(elsewhere, join(checkout(), 'lib'), 'target', 99_001)
    // Anyone may put a link in /tmp; it is not this user's own directory:
    const link = join(b.tmp, 'e2e-cli-link')
    symlinkSync(target.home, link)
    b.deps.runAlive = () => false

    await reapOrphanSessions(b.deps)

    assert.equal(existsSync(link), true)
    assert.equal(existsSync(target.home), true)
    assert.equal(existsSync(target.bin), true)
    assert.deepEqual(b.lines, [])
  })

  it('says and passes over a home it cannot reap, and reaps the rest', async () => {
    const b = bench()
    const lib = join(checkout(), 'lib')
    const broken = orphan(b.tmp, lib, 'a-broken', 99_001)
    const gone = orphan(b.tmp, lib, 'b-gone', 99_002)
    // Its run directory is a file, so listing its engines throws ENOTDIR:
    mkdirSync(join(broken.home, '.edge-cli'))
    writeFileSync(join(broken.home, '.edge-cli', 'run'), '')
    b.deps.runAlive = () => false

    await reapOrphanSessions(b.deps)

    assert.equal(existsSync(gone.home), false)
    assert.ok(
      b.lines.some(line =>
        /^could not remove the CLI session .*e2e-cli-a-broken\.reaping-\d+ of a run that is gone: ENOTDIR/.test(
          line
        )
      ),
      b.lines.join('\n')
    )
  })

  it('claims a home before reaping it, and leaves one a live reaper holds', async () => {
    const b = bench()
    const lib = join(checkout(), 'lib')
    // Claimed by this process, which is alive; and by a reaper that is gone:
    const held = orphan(b.tmp, lib, `held.reaping-${process.pid}`, 99_001)
    const dropped = orphan(b.tmp, lib, 'dropped.reaping-99999999', 99_002)
    b.deps.runAlive = () => false

    await reapOrphanSessions(b.deps)

    assert.equal(existsSync(held.home), true)
    assert.equal(existsSync(dropped.home), false)
    assert.deepEqual(readdirSync(b.tmp), [
      `e2e-cli-held.reaping-${process.pid}`
    ])
  })

  it('runs before every build, even one the checkout refuses', async () => {
    for (const config of [undefined, null]) {
      const b = bench()
      const gone = orphan(b.tmp, join(checkout(), 'lib'), 'gone', 99_001)
      b.deps.runAlive = () => false
      const built = buildEdgeCli(checkout({ config }), b.deps)
      if (config === null)
        await assert.rejects(
          built,
          (error: Error) => error instanceof HarnessFault
        )
      else await built
      assert.equal(existsSync(gone.home), false)
      assert.equal(existsSync(gone.bin), false)
    }
  })

  it('runs no stop from a bundle that is not a session copy', async () => {
    const b = bench()
    const elsewhere = tempDir('edge-cli-other-')
    const gone = orphan(b.tmp, elsewhere, 'gone', 99_001, 'p07')
    writeFileSync(join(gone.bin, 'edgeCli.js'), '// cli')
    b.deps.runAlive = () => false

    await reapOrphanSessions(b.deps)

    assert.equal(b.calls.length, 0)
    assert.equal(existsSync(gone.home), false)
    assert.equal(existsSync(gone.bin), true)
  })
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
      'building the CLI from this checkout (npm run build:cli)'
    ])
  })

  it('is a fault, before building, when the checkout turns on no core plugins', async () => {
    for (const config of [null, '{"swapPlugins":{}}']) {
      const dir = checkout({ config })
      const b = bench()
      await assert.rejects(
        buildEdgeCli(dir, b.deps),
        (error: Error) =>
          error instanceof HarnessFault &&
          error.message.startsWith(
            config == null
              ? `there is no ${join(dir, 'config.json')}:`
              : `${join(dir, 'config.json')} has no corePlugins:`
          )
      )
      assert.equal(b.calls.length, 0)
    }
  })

  it('builds under the real directory lock by default', async () => {
    const dir = checkout()
    const b = bench()
    delete b.deps.lock
    await buildEdgeCli(dir, b.deps)
    assert.equal(b.calls.length, 1)
    assert.equal(existsSync(join(dir, 'lib', 'edge-e2e.lock')), false)
  })

  it("names the build in the default lock as its child, until the build's time limit", async () => {
    const dir = checkout()
    const b = bench()
    delete b.deps.lock
    let holder: LockHolder | undefined
    let before = 0
    b.deps.exec = async (file, args, options) => {
      before = Date.now()
      // What exec does with the child it starts:
      noteChild(process.pid, options?.timeoutMs)
      holder = readHolder(join(dir, 'lib', LOCK_FILE))
      return { code: 0, stdout: '', stderr: '' }
    }
    await buildEdgeCli(dir, b.deps)
    assert.equal(holder?.child?.pid, process.pid)
    const until = Date.parse(holder?.until ?? '')
    assert.ok(until >= before + CLI_BUILD_MS)
    assert.ok(until <= Date.now() + CLI_BUILD_MS)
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
    const runDir = tempDir('edge-cli-run-')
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
    assert.deepEqual(cliAppConfig(checkout({ config: null })), undefined)
  })

  it('is a fault with its own reason for one that cannot be read', () => {
    const dir = checkout({ config: null })
    mkdirSync(join(dir, 'config.json'))
    assert.throws(
      () => cliAppConfig(dir),
      (error: Error) =>
        error instanceof HarnessFault &&
        error.message.startsWith(
          `${join(dir, 'config.json')} cannot be read: `
        ) &&
        error.message.includes('EISDIR')
    )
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
    const runDir = tempDir('edge-cli-run-')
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
    // The stack's cli pair, where --stack reads a stack's own pairs:
    const stackKeys = join(home, '.edge-cli', 'stacks', 'p07.json')
    assert.deepEqual(JSON.parse(readFileSync(stackKeys, 'utf8')), {
      name: 'p07',
      apiKeys: { cli: { apiKey: 'cli-key', apiSecret: 'ab'.repeat(32) } }
    })
    assert.equal(statSync(stackKeys).mode & 0o777, 0o600)
    assert.equal(
      statSync(join(home, '.edge-cli', 'stacks')).mode & 0o777,
      0o700
    )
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
      `--timeout=${CLI_TIMEOUT_SECONDS}`,
      'login-with-password',
      '--username=u'
    ])
    assert.equal(call.options?.cwd, home)
    assert.equal(call.options?.timeoutMs, CLI_CALL_MS)
    // None of the runner's variables but PATH:
    assert.deepEqual(call.options?.env, {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      EDGE_CLI_PASSWORD: 'pw-value-123'
    })
    await session.close()
    assert.equal(existsSync(home), false)
  })

  it('makes its home under /tmp by default, so the socket path stays short', async () => {
    const b = bench()
    delete b.deps.tmp
    const cli = await buildEdgeCli(checkout(), b.deps)
    const runDir = tempDir('edge-cli-run-')
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    await session.run(['account-info'], {})
    assert.match(String(b.calls[1].options?.cwd), /^\/tmp\/e2e-cli-/)
    await session.close()
  })

  it('removes its home and its bundle copy, and throws, when the run directory is missing', async () => {
    const b = bench()
    const dir = checkout()
    const cli = await buildEdgeCli(dir, b.deps)
    assert.throws(() =>
      cli.open({
        stackName: 'p07',
        runDir: join(b.tmp, 'no', 'such', 'dir'),
        key: KEY
      })
    )
    assert.deepEqual(readdirSync(b.tmp), [])
    assert.deepEqual(
      readdirSync(join(dir, 'lib')).filter(name => name.startsWith('e2e-cli-')),
      []
    )
  })

  it('names its run and its bundle copy in its home, for a later reaping', async () => {
    const dir = checkout()
    const b = bench()
    const cli = await buildEdgeCli(dir, b.deps)
    const runDir = tempDir('edge-cli-run-')
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    await session.run(['account-info'], {})
    const home = homeOf(b.tmp)
    const owner = asJSON(
      asObject({
        pid: asNumber,
        started: asString,
        bin: asString,
        stackName: asString
      })
    )(readFileSync(join(home, 'e2e-owner.json'), 'utf8'))
    assert.equal(owner.pid, process.pid)
    assert.equal(owner.stackName, 'p07')
    assert.equal(owner.bin, binOf(dir))
    assert.ok(Math.abs(Date.parse(owner.started) - Date.now()) < 3_600_000)
    assert.equal(statSync(join(home, 'e2e-owner.json')).mode & 0o777, 0o600)
    // So a reaper that finds the run gone reaps exactly this session:
    b.deps.runAlive = named => named.pid !== process.pid
    await reapOrphanSessions(b.deps)
    assert.equal(existsSync(home), false)
    assert.equal(existsSync(binOf(dir) ?? join(dir, 'lib', 'none')), false)
    // The stop names the engine the session's calls booted, by the same
    // stack and data directory:
    const flag = (args: string[], name: string): string | undefined =>
      args[args.indexOf(name) + 1]
    const made = b.calls.find(call => call.args.includes('account-info'))
    const stop = b.calls.find(call => call.args.includes('engine-stop'))
    assert.ok(made != null && stop != null)
    assert.equal(flag(stop.args, '-d'), flag(made.args, '-d'))
    assert.equal(flag(stop.args, '--stack'), flag(made.args, '--stack'))
  })

  it('writes each call to cli.log whole, naming its variables and hiding secrets', async () => {
    const runDir = tempDir('edge-cli-run-')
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

  it('hides a key the CLI answered in any text from then on, but not from the caller', async () => {
    const runDir = tempDir('edge-cli-run-')
    const stdout = '{\n  "otpKey": "NOT-A-REAL-CODE",\n  "pin": "4821"\n}\n'
    const b = bench(() => ({
      code: 0,
      stdout,
      // Again outside its field, where only its being remembered before the
      // log is written hides it:
      stderr: '{"syncKey":"not-a-real-sync-key"}\nrecorded NOT-A-REAL-CODE'
    }))
    const cli = await buildEdgeCli(checkout(), b.deps)
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const answer = await session.run(['enable-otp'], {})
    assert.equal(answer.stdout, stdout)
    // As a step that failed while typing it would quote it:
    assert.equal(
      hide('inputText "NOT-A-REAL-CODE" failed; not-a-real-sync-key'),
      'inputText "<hidden>" failed; <hidden>'
    )
    // Too short to hide everywhere: its field alone is hidden.
    assert.equal(isRemembered('4821'), false)
    const log = readFileSync(join(runDir, 'cli.log'), 'utf8')
    assert.match(log, /"otpKey": "<hidden>",\n {2}"pin": "<hidden>"/)
    assert.match(log, /^recorded <hidden>$/m)
    assert.doesNotMatch(log, /NOT-A-REAL-CODE|4821|not-a-real-sync-key/)
    await session.close()
  })

  it('hides a key an answer was cut off in, and keeps the lines after it', async () => {
    const runDir = tempDir('edge-cli-run-')
    const b = bench(call =>
      call.args.includes('enable-otp')
        ? {
            code: 1,
            killed: 'gone',
            stdout: '{\n  "otpKey": "CUT-OFF-CODE'
          }
        : { code: 0 }
    )
    const cli = await buildEdgeCli(checkout(), b.deps)
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    await session.run(['enable-otp'], {})
    assert.equal(hide('typed CUT-OFF-CODE'), 'typed <hidden>')
    assert.equal(
      readFileSync(join(runDir, 'cli.log'), 'utf8'),
      '$ edge-cli enable-otp\n{\n  "otpKey": "<hidden>"\n[exit 1, killed at its time limit]\n\n'
    )
    await session.close()
  })

  it('runs one call at a time, so the log never interleaves', async () => {
    const runDir = tempDir('edge-cli-run-')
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

  it('lets a call in flight finish before it stops the engine or removes the home', async () => {
    const runDir = tempDir('edge-cli-run-')
    const b = bench()
    let release: (() => void) | undefined
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    b.deps.exec = async (file, args) => {
      b.calls.push({ file, args })
      if (args.includes('slow')) await held
      return { code: 0, stdout: '', stderr: '' }
    }
    const cli = await buildEdgeCli(checkout(), b.deps)
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const home = homeOf(b.tmp)
    startEngine(home, 4242)
    b.live.add(4242)
    const slow = session.run(['slow'], {})
    const closing = session.close()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(
      b.calls.some(call => call.args.includes('engine-stop')),
      false
    )
    assert.equal(existsSync(home), true)
    release?.()
    await slow
    b.live.delete(4242)
    await closing
    assert.equal(
      b.calls.some(call => call.args.includes('engine-stop')),
      true
    )
    assert.equal(existsSync(home), false)
  })

  it('refuses a call after it is closed, and closes once', async () => {
    const b = bench()
    const cli = await buildEdgeCli(checkout(), b.deps)
    const runDir = tempDir('edge-cli-run-')
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    await session.close()
    await session.close()
    await assert.rejects(session.run(['account-info'], {}), /closed/)
    // No engine ever started, so no engine-stop:
    assert.equal(b.calls.length, 1)
  })

  it('aborts at once: kills what runs its copy, however it was started, and removes the home', async () => {
    const b = bench()
    const running = new Map<number, string>()
    b.deps.kill = (pid, signal) => {
      b.signals.push([pid, signal])
      running.delete(pid)
      // One that was gone already:
      if (pid === 1) throw new Error('ESRCH')
    }
    const dir = checkout()
    const cli = await buildEdgeCli(dir, b.deps)
    const runDir = tempDir('edge-cli-run-')
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const home = homeOf(b.tmp)
    const bin = binOf(dir)
    // Found by what they run, since no engine.json names the second engine:
    running.set(1, `node ${join(bin, 'edgeCli.js')} --stack p07`)
    running.set(2, `node ${join(bin, 'edgeEngine.js')} --stack p07`)
    running.set(3, `node ${join(dir, 'lib', 'edgeEngine.js')} --stack p07`)
    let looks = 0
    b.deps.commands = () => {
      if (++looks === 2) running.set(4, `node ${join(bin, 'edgeEngine.js')}`)
      return running
    }
    const calls = b.calls.length
    session.abort()
    assert.deepEqual(b.signals, [
      [1, 'SIGKILL'],
      [2, 'SIGKILL'],
      [4, 'SIGKILL']
    ])
    assert.equal(existsSync(home), false)
    assert.equal(existsSync(bin), false)
    assert.equal(b.calls.length, calls)
    await assert.rejects(session.run(['status'], {}), /session is closed/)
    await session.close()
  })

  it('leaves the home of an aborted session to be reaped while something may still run', async () => {
    // No ps, and an engine no signal ends:
    for (const canList of [false, true]) {
      const b = bench()
      const dir = checkout()
      const cli = await buildEdgeCli(dir, b.deps)
      const runDir = tempDir('edge-cli-run-')
      const session = cli.open({ stackName: 'p07', runDir, key: KEY })
      const bin = binOf(dir)
      b.deps.commands = () =>
        canList
          ? new Map([[7, `node ${join(bin, 'edgeEngine.js')}`]])
          : undefined
      session.abort()
      assert.ok(existsSync(join(homeOf(b.tmp), 'e2e-owner.json')))
      assert.ok(existsSync(bin))
      assert.match(b.lines.at(-1) ?? '', /may still run, so the next CLI build/)
    }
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
    const runDir = tempDir('edge-cli-run-')
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const home = homeOf(b.tmp)
    startEngine(home, 4242)
    b.live.add(4242)
    await session.close()
    assert.deepEqual(b.calls.at(-1)?.args.slice(-2), [
      '--no-spawn',
      'engine-stop'
    ])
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
    const runDir = tempDir('edge-cli-run-')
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
    const seconds = Math.round(ENGINE_GONE_MS / 1000)
    assert.deepEqual(
      b.lines.filter(line => line.includes('still there')),
      [4242, 4343].map(
        pid =>
          `the CLI engine (pid ${pid}) was still there after ${seconds} s: killed`
      )
    )
  })

  it('never waits on or signals a recorded pid the OS gave to another process', async () => {
    const b = bench(call =>
      call.args.includes('engine-stop') ? { code: 1 } : { code: 0 }
    )
    const cli = await buildEdgeCli(checkout(), b.deps)
    const runDir = tempDir('edge-cli-run-')
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const home = homeOf(b.tmp)
    // A crashed engine's engine.json, its pid since reused:
    startEngine(home, 5151)
    b.foreign.add(5151)
    await session.close()
    // A stop that boots nothing, and no wait or signal for that pid:
    assert.deepEqual(b.calls.at(-1)?.args.slice(-2), [
      '--no-spawn',
      'engine-stop'
    ])
    assert.deepEqual(b.signals, [])
    assert.deepEqual(b.paused, [])
    assert.equal(existsSync(home), false)
  })

  it('still waits and removes its home when the stop cannot be logged', async () => {
    const b = bench()
    const cli = await buildEdgeCli(checkout(), b.deps)
    const runDir = tempDir('edge-cli-run-')
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const home = homeOf(b.tmp)
    startEngine(home)
    b.live.add(4242)
    // cli.log can no longer be written (a full disk, say):
    chmodSync(join(runDir, 'cli.log'), 0o400)
    await session.close()
    // The stop counts as failed, and says why, so the engine is asked again
    // by signal:
    assert.deepEqual(b.signals, [[4242, 'SIGTERM']])
    assert.equal(existsSync(home), false)
    assert.match(b.lines.at(-1) ?? '', /^the CLI engine stop failed: EACCES/)
  })

  it('stops and waits for an engine ps cannot confirm, but never signals it', async () => {
    const b = bench(call =>
      call.args.includes('engine-stop') ? { code: 1 } : { code: 0 }
    )
    // No ps, or BusyBox's: no command for any pid.
    b.deps.commandOf = () => undefined
    let polls = 0
    b.deps.pause = async () => {
      // It stops on the third look:
      if (++polls === 3) b.live.delete(6161)
    }
    const cli = await buildEdgeCli(checkout(), b.deps)
    const runDir = tempDir('edge-cli-run-')
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const home = homeOf(b.tmp)
    startEngine(home, 6161)
    b.live.add(6161)
    await session.close()
    assert.deepEqual(b.calls.at(-1)?.args.slice(-2), [
      '--no-spawn',
      'engine-stop'
    ])
    assert.equal(polls, 3)
    assert.deepEqual(b.signals, [])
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
    const runDir = tempDir('edge-cli-run-')
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const home = homeOf(b.tmp)
    startEngine(home)
    mkdirSync(join(home, '.edge-cli', 'logs'), { recursive: true })
    writeFileSync(
      join(home, '.edge-cli', 'logs', 'engine-abc.log'),
      'wallet failed for sess_fMgK47ANfCJgE8mjM3Rse\n'
    )
    writeFileSync(
      join(home, '.edge-cli', 'run', 'abcdef0123456789', 'engine-startup.log'),
      'crashed in sess_fMgK47ANfCJgE8mjM3Rse\n'
    )
    await session.close()
    assert.equal(
      readFileSync(join(runDir, 'cli-engine-logs', 'engine-abc.log'), 'utf8'),
      'wallet failed for sess_<hidden>\n'
    )
    assert.equal(
      readFileSync(
        join(runDir, 'cli-engine-logs', 'engine-abcdef0123456789-startup.log'),
        'utf8'
      ),
      'crashed in sess_<hidden>\n'
    )
    assert.equal(existsSync(home), false)
  })

  it('writes down no answer and keeps no engine log with answers: false', async () => {
    const theirs = 'bc1qtheothersideofatransaction'
    const b = bench(call =>
      !call.args.includes('get-transactions')
        ? { code: 0, stdout: theirs }
        : { code: 3, stdout: `{"to":"${theirs}"}`, stderr: `no ${theirs}` }
    )
    const cli = await buildEdgeCli(checkout(), b.deps)
    const runDir = tempDir('edge-cli-run-')
    const session = cli.open({
      stackName: 'p07',
      runDir,
      key: KEY,
      answers: false
    })
    const home = homeOf(b.tmp)
    startEngine(home)
    mkdirSync(join(home, '.edge-cli', 'logs'), { recursive: true })
    writeFileSync(join(home, '.edge-cli', 'logs', 'engine-abc.log'), theirs)
    const answer = await session.run(['get-transactions', '--limit=0'], {
      EDGE_CLI_SESSION: 'sess_fMgK47ANfCJgE8mjM3Rse'
    })
    assert.match(answer.stdout, /theotherside/)
    await session.close()
    assert.equal(
      readFileSync(join(runDir, 'cli.log'), 'utf8'),
      '$ edge-cli get-transactions --limit=0   (with EDGE_CLI_SESSION)\n[exit 3]\n\n' +
        '$ edge-cli --no-spawn engine-stop\n[exit 0]\n\n'
    )
    assert.deepEqual(readdirSync(runDir), ['cli.log'])
    assert.equal(existsSync(home), false)
  })

  it('logs a txid before withholdAnswers as it is, since nothing withholds it then', async () => {
    const b = bench()
    const cli = await buildEdgeCli(checkout(), b.deps)
    const runDir = tempDir('edge-cli-run-')
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    await session.run(['save-tx-metadata', '--txid=abc123'], {})
    await session.close()
    assert.match(
      readFileSync(join(runDir, 'cli.log'), 'utf8'),
      /save-tx-metadata --txid=abc123\n/
    )
  })

  it('withholds only the named flags, and only their values, in either spelling', () => {
    assert.deepEqual(
      withheldArgs([
        'get-transactions',
        '--txid=abc',
        '--address=bc1q',
        '--wallet-id=w1',
        '--txids=abc'
      ]),
      [
        'get-transactions',
        '--txid=<withheld>',
        '--address=<withheld>',
        '--wallet-id=w1',
        '--txids=abc'
      ]
    )
    assert.deepEqual(
      withheldArgs([
        'save-tx-metadata',
        '--txid',
        'abc',
        '--search-string',
        'def',
        '--wallet-id',
        'w1',
        '--txids',
        'ghi'
      ]),
      [
        'save-tx-metadata',
        '--txid',
        '<withheld>',
        '--search-string',
        '<withheld>',
        '--wallet-id',
        'w1',
        '--txids',
        'ghi'
      ]
    )
    // A page's cursor holds a transaction id and a wallet id:
    assert.deepEqual(
      withheldArgs(['query-transactions', '--after=eyJ0', '--after', 'eyJ0']),
      ['query-transactions', '--after=<withheld>', '--after', '<withheld>']
    )
    // A bare flag with no value after it, or another flag after it:
    assert.deepEqual(withheldArgs(['--txid']), ['--txid'])
    assert.deepEqual(withheldArgs(['--txid', '--limit=1']), [
      '--txid',
      '--limit=1'
    ])
  })

  it('writes down no answer from withholdAnswers on, keeps those before it, and keeps no engine log', async () => {
    const theirs = 'bc1qtheothersideofatransaction'
    const b = bench(call =>
      call.args.includes('account-info')
        ? { code: 0, stdout: '{"rootLoginId":"before"}' }
        : { code: 0, stdout: `{"to":"${theirs}"}`, stderr: `saw ${theirs}` }
    )
    const cli = await buildEdgeCli(checkout(), b.deps)
    const runDir = tempDir('edge-cli-run-')
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const home = homeOf(b.tmp)
    startEngine(home)
    mkdirSync(join(home, '.edge-cli', 'logs'), { recursive: true })
    writeFileSync(join(home, '.edge-cli', 'logs', 'engine-abc.log'), theirs)
    await session.run(['account-info'], {})
    session.withholdAnswers()
    // Twice is harmless, and nothing turns it back on:
    session.withholdAnswers()
    const answer = await session.run(['get-transactions', '--limit=0'], {})
    assert.match(answer.stdout, /theotherside/)
    // A txid and an address the session is handed are withheld too, and
    // what names neither is kept:
    const txid =
      'f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16'
    await session.run(
      [
        'save-tx-metadata',
        '--wallet-id=wallet1',
        `--txid=${txid}`,
        '--metadata={"notes":"Phone note"}'
      ],
      {}
    )
    await session.run(
      ['get-transactions', '--wallet-id=wallet1', `--search-string=${txid}`],
      {}
    )
    await session.run(['parse-uri', `--uri=${theirs}`], {})
    await session.run(['save-tx-metadata', '--txid', txid], {})
    await session.close()
    const logged = readFileSync(join(runDir, 'cli.log'), 'utf8')
    assert.equal(
      logged,
      '$ edge-cli account-info\n{"rootLoginId":"before"}\n[exit 0]\n\n' +
        '$ edge-cli get-transactions --limit=0\n[exit 0]\n\n' +
        '$ edge-cli save-tx-metadata --wallet-id=wallet1 --txid=<withheld> --metadata={"notes":"Phone note"}\n[exit 0]\n\n' +
        '$ edge-cli get-transactions --wallet-id=wallet1 --search-string=<withheld>\n[exit 0]\n\n' +
        '$ edge-cli parse-uri --uri=<withheld>\n[exit 0]\n\n' +
        '$ edge-cli save-tx-metadata --txid <withheld>\n[exit 0]\n\n' +
        '$ edge-cli --no-spawn engine-stop\n[exit 0]\n\n'
    )
    assert.equal(logged.includes(txid.slice(0, 12)), false)
    assert.equal(logged.includes('theotherside'), false)
    assert.deepEqual(readdirSync(runDir), ['cli.log'])
    assert.equal(existsSync(home), false)
  })

  it('says a log it cannot keep, and keeps the rest', async () => {
    const b = bench()
    const cli = await buildEdgeCli(checkout(), b.deps)
    const runDir = tempDir('edge-cli-run-')
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const home = homeOf(b.tmp)
    const logs = join(home, '.edge-cli', 'logs')
    mkdirSync(logs, { recursive: true })
    // A directory where a log file should be, so reading it throws EISDIR:
    mkdirSync(join(logs, 'engine-bad.log'))
    writeFileSync(join(logs, 'engine-good.log'), 'fine\n')
    await session.close()
    assert.equal(
      readFileSync(join(runDir, 'cli-engine-logs', 'engine-good.log'), 'utf8'),
      'fine\n'
    )
    assert.ok(
      b.lines.some(line =>
        line.startsWith(
          'could not keep the CLI engine log engine-bad.log: EISDIR'
        )
      ),
      b.lines.join('\n')
    )
    assert.equal(existsSync(home), false)
  })

  it('says logs it cannot list, and still removes its home and copy', async () => {
    const dir = checkout()
    const b = bench()
    const cli = await buildEdgeCli(dir, b.deps)
    const runDir = tempDir('edge-cli-run-')
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const home = homeOf(b.tmp)
    const bin = binOf(dir)
    // The log directory is a file, so listing it throws ENOTDIR:
    mkdirSync(join(home, '.edge-cli'), { recursive: true })
    writeFileSync(join(home, '.edge-cli', 'logs'), '')
    await session.close()
    assert.equal(existsSync(home), false)
    assert.equal(existsSync(bin), false)
    assert.ok(
      b.lines.some(line =>
        line.startsWith("could not keep the CLI engine's logs: ENOTDIR")
      ),
      b.lines.join('\n')
    )
  })
})

describe('a CLI session running a real bundle', () => {
  it("runs the copy with node, resolving its requires from the checkout's node_modules, with only PATH and HOME, from its home", async () => {
    const dir = checkout()
    // The checkout's dependencies, as a real checkout has them:
    symlinkSync(join(process.cwd(), 'node_modules'), join(dir, 'node_modules'))
    writeFileSync(
      join(dir, 'lib', 'edgeCli.js'),
      [
        "const { asObject, asString } = require('cleaners')",
        'const answer = asObject({ cwd: asString })({ cwd: process.cwd() })',
        'answer.env = Object.keys(process.env).sort()',
        'answer.args = process.argv.slice(2)',
        'console.log(JSON.stringify(answer))'
      ].join('\n')
    )
    const b = bench()
    // The build is faked; every session call is the real execFile:
    b.deps.exec = async (file, args, options) =>
      file === 'npm'
        ? { code: 0, stdout: '', stderr: '' }
        : await execFile(file, args, options)
    const cli = await buildEdgeCli(dir, b.deps)
    const runDir = tempDir('edge-cli-run-')
    const session = cli.open({ stackName: 'p07', runDir, key: KEY })
    const home = homeOf(b.tmp)
    const answer = await session.run(['account-info'], {})
    assert.equal(answer.code, 0, answer.stderr)
    const json = asJSON(
      asObject({
        cwd: asString,
        env: asArray(asString),
        args: asArray(asString)
      })
    )(answer.stdout)
    assert.equal(realpathSync(json.cwd), realpathSync(home))
    for (const name of json.env)
      assert.ok(
        ['PATH', 'HOME'].includes(name) ||
          name.startsWith('EDGE_CLI_') ||
          // macOS gives every process this one, and Node passes c8's on to
          // every child, whatever env it is given:
          name === '__CF_USER_TEXT_ENCODING' ||
          name === 'NODE_V8_COVERAGE',
        `unexpected variable ${name}`
      )
    assert.deepEqual(json.args.slice(0, 2), ['--stack', 'p07'])
    assert.ok(json.args.includes(`--timeout=${CLI_TIMEOUT_SECONDS}`))
    assert.equal(json.args.at(-1), 'account-info')
    await session.close()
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
        '{"loginKey": "a", "recoveryKey":"b","otpKey":"c","otpResetToken":"d","dataKey":"e","syncKey":"f","pin2Key":"h","pin":"1234","bitcoinKey":"i","name":"g","pinEnabled":true,"keyName":"k","key":"seed words","keys":"l"}'
      ),
      '{"loginKey": "<hidden>", "recoveryKey":"<hidden>","otpKey":"<hidden>","otpResetToken":"<hidden>","dataKey":"<hidden>","syncKey":"<hidden>","pin2Key":"<hidden>","pin":"<hidden>","bitcoinKey":"<hidden>","name":"g","pinEnabled":true,"keyName":"k","key":"<hidden>","keys":"l"}'
    )
  })
})

describe('psCommandOf', () => {
  it("answers a live pid's command line, and undefined for one that is gone", () => {
    assert.match(psCommandOf(process.pid) ?? '', /node/)
    assert.equal(psCommandOf(2 ** 22 + 12345), undefined)
  })

  it('asks for the whole line, and drops COLUMNS, as procps-ng needs', () => {
    // A fake `ps` first on PATH that, like procps-ng into a pipe, cuts its
    // line to $COLUMNS unless it is given -ww:
    const bin = tempDir('edge-cli-ps-')
    const line = `node /${'x'.repeat(200)}/edgeEngine.js`
    writeFileSync(
      join(bin, 'ps'),
      [
        '#!/bin/sh',
        `line='${line}'`,
        'case " $* " in *" -ww "*) echo "$line"; exit 0;; esac',
        'if [ -n "$COLUMNS" ]; then echo "$line" | cut -c1-"$COLUMNS"; else echo "$line"; fi',
        ''
      ].join('\n'),
      { mode: 0o755 }
    )
    const { PATH, COLUMNS } = process.env
    process.env.PATH = `${bin}:${PATH ?? ''}`
    process.env.COLUMNS = '20'
    try {
      assert.equal(psCommandOf(4242), line)
    } finally {
      process.env.PATH = PATH
      if (COLUMNS == null) delete process.env.COLUMNS
      else process.env.COLUMNS = COLUMNS
    }
  })

  it('answers the whole line, whatever COLUMNS says', async () => {
    const long = `/${'x'.repeat(200)}/edgeEngine.js`
    const child = spawn(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 30000)', long],
      { stdio: 'ignore' }
    )
    const columns = process.env.COLUMNS
    process.env.COLUMNS = '20'
    try {
      await new Promise(resolve => child.once('spawn', resolve))
      assert.equal(psCommandOf(child.pid ?? 0)?.includes(long), true)
    } finally {
      if (columns == null) delete process.env.COLUMNS
      else process.env.COLUMNS = columns
      child.kill()
    }
  })
})

describe('enginePids', () => {
  it('reads each profile engine.json pid through the run file cleaner, skipping a bad one', () => {
    const home = tempDir('edge-cli-home-')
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
